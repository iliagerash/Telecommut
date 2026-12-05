/**
 * WAF actions from a board's admin (JBP §8.3, DEV_PLAN.md A6): destinations
 * per action, surgical one-rule edits with snapshots and rollback, the
 * account list $cloud_bots, entry metadata and expiry, and the coverage index
 * the Traffic page uses for its badges ("act once, seen everywhere").
 *
 * Safety rules:
 *   - the rule text is the source of truth; entries are only metadata;
 *   - only simple and guarded OR-lists are edited, one clause at a time, and
 *     every edit is re-parsed and compared (expr.ts);
 *   - one rule per write (PATCH that rule), re-fetched first; the write is
 *     refused if the rule changed since the admin saw the preview;
 *   - the 4,096-character limit, duplicates and already-covered values are checked first;
 *   - a snapshot (before/after) is stored before every write.
 */
import {
  addListItems, customRules, deleteListItems, findList, listItems, patchRuleExpression, searchListItems, waitForOperation, type CfRule, type CfRuleset, type ListItem,
} from './api.ts';
import { addToSet, analyze, appendClause, clauseText, MAX_EXPRESSION, removeClause, removeFromSet, type Analysis } from './expr.ts';
import { CidrSet } from './match.ts';

export const RULE_ACTIONS = ['challenge-ip', 'challenge-asn', 'challenge-ua', 'block-ip', 'block-asn', 'block-ua'] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
export type WafAction = RuleAction | 'cloud-bots';
export type EntryKind = 'ip' | 'cidr' | 'asn' | 'ua';

export const ACTION_LABEL: Record<WafAction, string> = {
  'challenge-ip': 'Challenge IP/subnet', 'challenge-asn': 'Challenge ASN', 'challenge-ua': 'Challenge UA',
  'block-ip': 'Block IP/subnet', 'block-asn': 'Block ASN', 'block-ua': 'Block UA', 'cloud-bots': 'Add to $cloud_bots',
};

export const familyOf = (a: WafAction): 'ip' | 'asn' | 'ua' => (a === 'cloud-bots' || a.endsWith('-ip') ? 'ip' : a.endsWith('-asn') ? 'asn' : 'ua');

export interface WafContext {
  /** The zone WAF database (ujob-waf), or the board's own for a single-board zone. */
  db: D1Database;
  zone: string;
  zoneId: string;
  accountId: string;
  /** Zone WAF Edit. */
  wafToken: string;
  /** Account Filter Lists Edit; without it, the $cloud_bots action is off. */
  listsToken?: string;
  listName: string;
  board: string;
  host: string;
  actor: string;
}

const iso = () => `${new Date().toISOString().slice(0, 19)}Z`;

// --- reading, with short per-isolate caches ------------------------------------------------

export interface ZoneRule extends CfRule {
  analysis: Analysis;
}

const ruleCache = new Map<string, { at: number; rulesetId: string | null; rules: ZoneRule[]; fetchedAt: string | null }>();
/** $cloud_bots: the D1 copy (waf_list_cache), held for a minute per isolate. */
const listCache = new Map<string, CloudBots & { at: number }>();

export interface CloudBots {
  listId: string | null;
  items: ListItem[];
  /** When the copy was read from the API; null when there is no list token. */
  fetchedAt: string | null;
}

/** The D1 copy of the zone's custom rules sits in waf_list_cache under this name (list_id holds the ruleset id). */
const rulesKey = (ctx: WafContext) => `zone-rules:${ctx.zone}`;

/**
 * The zone's custom rules. Always read from the D1 copy; only changes go to Cloudflare. The copy is refreshed
 * by the 6-hourly cron, by "Sync Rules" on the Bots tab (`fresh`: reads the API and replaces the copy) and by
 * every change the tool makes. A rule edited in the Cloudflare dashboard shows after the next sync.
 */
export async function zoneRules(ctx: WafContext, fresh = false): Promise<{ rulesetId: string | null; rules: ZoneRule[]; fetchedAt: string | null }> {
  const hit = ruleCache.get(ctx.zone);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit;
  if (!fresh) {
    const row = await ctx.db
      .prepare('SELECT list_id, items, fetched_at FROM waf_list_cache WHERE account_id = ? AND list_name = ?')
      .bind(ctx.accountId, rulesKey(ctx))
      .first<{ list_id: string | null; items: string; fetched_at: string }>()
      .catch(() => null);
    if (row) return rememberRules(ctx, row.list_id, JSON.parse(row.items) as CfRule[], row.fetched_at);
  }
  const rs = await customRules(ctx.wafToken, ctx.zoneId);
  return storeRules(ctx, rs?.id ?? null, rs?.rules ?? []);
}

function rememberRules(ctx: WafContext, rulesetId: string | null, rules: CfRule[], fetchedAt: string) {
  const value = { at: Date.now(), rulesetId, rules: rules.map((r) => ({ ...r, analysis: analyze(r.expression) })), fetchedAt };
  ruleCache.set(ctx.zone, value);
  return value;
}

/** Saves the rules copy (after a read from the API, or after a change the tool made: Cloudflare answers a rule change with the ruleset). */
async function storeRules(ctx: WafContext, rulesetId: string | null, rules: CfRule[]) {
  const fetchedAt = iso();
  await ctx.db
    .prepare(
      `INSERT INTO waf_list_cache (account_id, list_name, list_id, items, fetched_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account_id, list_name) DO UPDATE SET list_id = excluded.list_id, items = excluded.items, fetched_at = excluded.fetched_at`,
    )
    .bind(ctx.accountId, rulesKey(ctx), rulesetId, JSON.stringify(rules), fetchedAt)
    .run()
    .catch((err) => console.error('waf rules copy write failed', err));
  return rememberRules(ctx, rulesetId, rules, fetchedAt);
}

/** After a rule change: the copy takes the ruleset the API answered with; without one, the next read goes to the API. */
async function afterRuleChange(ctx: WafContext, rs: CfRuleset | undefined) {
  if (rs && Array.isArray(rs.rules) && rs.id) await storeRules(ctx, rs.id, rs.rules);
  else {
    ruleCache.delete(ctx.zone);
    await ctx.db.prepare('DELETE FROM waf_list_cache WHERE account_id = ? AND list_name = ?').bind(ctx.accountId, rulesKey(ctx)).run().catch(() => null);
  }
}

/**
 * The account list $cloud_bots. Read from the D1 copy (waf_list_cache); `fresh`
 * reads the API (about 5 s for 2,000 items) and replaces the copy, as does a
 * first read with no copy yet.
 */
export async function cloudBots(ctx: WafContext, fresh = false): Promise<CloudBots> {
  if (!ctx.listsToken) return { listId: null, items: [], fetchedAt: null };
  const key = `${ctx.accountId}:${ctx.listName}`;
  if (!fresh) {
    const hit = listCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit;
    const row = await ctx.db
      .prepare('SELECT list_id, items, fetched_at FROM waf_list_cache WHERE account_id = ? AND list_name = ?')
      .bind(ctx.accountId, ctx.listName)
      .first<{ list_id: string | null; items: string; fetched_at: string }>()
      .catch(() => null);
    if (row) {
      const value = { at: Date.now(), listId: row.list_id, items: JSON.parse(row.items) as ListItem[], fetchedAt: row.fetched_at };
      listCache.set(key, value);
      return value;
    }
  }
  const list = await findList(ctx.listsToken, ctx.accountId, ctx.listName);
  const items = list ? (await listItems(ctx.listsToken, ctx.accountId, list.id)).map(({ id, ip, comment }) => ({ id, ip, comment })) : [];
  return storeCloudBots(ctx, list?.id ?? null, items);
}

/** Saves the list copy (after a read from the API, or a change the tool made). */
async function storeCloudBots(ctx: WafContext, listId: string | null, items: ListItem[]): Promise<CloudBots> {
  const value = { at: Date.now(), listId, items, fetchedAt: iso() };
  await ctx.db
    .prepare(
      `INSERT INTO waf_list_cache (account_id, list_name, list_id, items, fetched_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account_id, list_name) DO UPDATE SET list_id = excluded.list_id, items = excluded.items, fetched_at = excluded.fetched_at`,
    )
    .bind(ctx.accountId, ctx.listName, listId, JSON.stringify(items), value.fetchedAt)
    .run()
    .catch((err) => console.error('waf_list_cache write failed', err));
  listCache.set(`${ctx.accountId}:${ctx.listName}`, value);
  return value;
}

/** The cron's list step: re-reads $cloud_bots when the copy is older than `maxAgeMs`. */
export async function refreshCloudBots(ctx: WafContext, maxAgeMs: number): Promise<string> {
  if (!ctx.listsToken) return 'skipped: no list token';
  const now = await cloudBots(ctx);
  const age = now.fetchedAt ? Date.now() - Date.parse(now.fetchedAt) : Infinity;
  if (age < maxAgeMs) return `fresh (${Math.round(age / 60_000)} min old)`;
  const r = await cloudBots(ctx, true);
  return `re-read: ${r.items.length} items`;
}

/** The cron's rules step: re-reads the zone's rules when the copy is older than `maxAgeMs`. */
export async function refreshZoneRules(ctx: WafContext, maxAgeMs: number): Promise<string> {
  const now = await zoneRules(ctx);
  const age = now.fetchedAt ? Date.now() - Date.parse(now.fetchedAt) : Infinity;
  if (age < maxAgeMs) return `fresh (${Math.round(age / 60_000)} min old)`;
  const r = await zoneRules(ctx, true);
  return `re-read: ${r.rules.length} rules`;
}

/** "Sync Rules": the zone's rules re-read from the API into the copy. */
export async function syncRules(ctx: WafContext): Promise<{ rules: number }> {
  return { rules: (await zoneRules(ctx, true)).rules.length };
}

/** "Sync $cloud_bots": the list re-read from the API into the copy. */
export async function syncCloudBots(ctx: WafContext): Promise<{ items: number }> {
  return { items: (await cloudBots(ctx, true)).items.length };
}

export interface Destination {
  zone: string; action: RuleAction; ruleset_id: string; rule_id: string; rule_name: string; clause: number | null; updated_by: string; updated_at: string;
}

export async function destinations(ctx: WafContext): Promise<Destination[]> {
  const { results } = await ctx.db.prepare('SELECT * FROM waf_destinations WHERE zone = ? ORDER BY action').bind(ctx.zone).all<Destination>();
  return results;
}

/** The checks of a destination: the rule exists, the tool can edit it, and a clause is a zone-wide set of the action's kind. */
function checkDestination(rules: Awaited<ReturnType<typeof zoneRules>>['rules'], action: RuleAction, ruleId: string, clause: number | null) {
  const rule = rules.find((r) => r.id === ruleId);
  if (!rule) throw new Error('no such rule in the zone');
  if (rule.analysis.class === 'complex') throw new Error('that rule is not an OR-list the tool can edit');
  if (clause !== null) {
    const c = rule.analysis.clauses[clause];
    const want = familyOf(action) === 'ip' ? 'ip-set' : 'asn-set';
    if (!c || c.kind !== want || c.host) throw new Error(`clause ${clause + 1} is not a zone-wide ${want}`);
  }
  return rule;
}

const SET_DESTINATION = `INSERT INTO waf_destinations (zone, action, ruleset_id, rule_id, rule_name, clause, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (zone, action) DO UPDATE SET ruleset_id = excluded.ruleset_id, rule_id = excluded.rule_id, rule_name = excluded.rule_name,
         clause = excluded.clause, updated_by = excluded.updated_by, updated_at = excluded.updated_at`;

export async function setDestination(ctx: WafContext, action: RuleAction, ruleId: string, clause: number | null): Promise<void> {
  const { rulesetId, rules } = await zoneRules(ctx);
  if (!rulesetId) throw new Error('no such rule in the zone');
  const rule = checkDestination(rules, action, ruleId, clause);
  await ctx.db.prepare(SET_DESTINATION).bind(ctx.zone, action, rulesetId, ruleId, rule.description ?? '', clause, ctx.actor, iso()).run();
}

/** One row of the Destinations form: `ruleId` null removes the action's destination. */
export interface DestinationChange {
  action: RuleAction;
  ruleId: string | null;
  clause: number | null;
}

/**
 * Saves several destinations at once (the Destinations form's single Save). Every change is checked against the zone's
 * rules first and nothing is written unless all pass; the writes are one batch. Only the tool's own table changes.
 */
export async function saveDestinations(ctx: WafContext, changes: DestinationChange[]): Promise<{ saved: number; removed: number }> {
  if (changes.length === 0) return { saved: 0, removed: 0 };
  const { rulesetId, rules } = changes.some((c) => c.ruleId) ? await zoneRules(ctx) : { rulesetId: null, rules: [] };
  const statements: D1PreparedStatement[] = [];
  let saved = 0;
  let removed = 0;
  for (const c of changes) {
    if (c.ruleId === null) {
      statements.push(ctx.db.prepare('DELETE FROM waf_destinations WHERE zone = ? AND action = ?').bind(ctx.zone, c.action));
      removed++;
      continue;
    }
    if (!rulesetId) throw new Error('no such rule in the zone');
    let rule;
    try {
      rule = checkDestination(rules, c.action, c.ruleId, c.clause);
    } catch (err) {
      throw new Error(`${c.action}: ${err instanceof Error ? err.message : String(err)}`);
    }
    statements.push(ctx.db.prepare(SET_DESTINATION).bind(ctx.zone, c.action, rulesetId, c.ruleId, rule.description ?? '', c.clause, ctx.actor, iso()));
    saved++;
  }
  await ctx.db.batch(statements);
  return { saved, removed };
}

export async function removeDestination(ctx: WafContext, action: RuleAction): Promise<void> {
  await ctx.db.prepare('DELETE FROM waf_destinations WHERE zone = ? AND action = ?').bind(ctx.zone, action).run();
}

export interface Entry {
  id: number; zone: string; value: string; kind: EntryKind; action: string; destination: string; ruleset_id: string | null; rule_id: string | null;
  list_id: string | null; list_item_id: string | null; actor: string; board: string; reason: string | null; expires_at: string | null;
  status: string; created_at: string; updated_at: string;
}

export async function entries(ctx: WafContext, limit = 200): Promise<Entry[]> {
  const { results } = await ctx.db.prepare('SELECT * FROM waf_entries WHERE zone = ? ORDER BY id DESC LIMIT ?').bind(ctx.zone, limit).all<Entry>();
  return results;
}

export interface Snapshot {
  id: number; target: 'rule' | 'list'; rule_id: string; rule_name: string; before: string; after: string; summary: string;
  actor: string; board: string; created_at: string; rolled_back_at: string | null;
}

export async function snapshots(ctx: WafContext, limit = 50): Promise<Snapshot[]> {
  const { results } = await ctx.db
    .prepare('SELECT id, target, rule_id, rule_name, before, after, summary, actor, board, created_at, rolled_back_at FROM waf_snapshots WHERE zone = ? ORDER BY id DESC LIMIT ?')
    .bind(ctx.zone, limit)
    .all<Snapshot>();
  return results;
}

/** A stamp that changes whenever the zone's WAF changed through the tool (for the 60 s status poll). */
export async function stamp(ctx: WafContext): Promise<string> {
  const r = await ctx.db.prepare('SELECT MAX(updated_at) AS e, (SELECT MAX(created_at) FROM waf_snapshots WHERE zone = ?1) AS s FROM waf_entries WHERE zone = ?1').bind(ctx.zone).first<{ e: string | null; s: string | null }>();
  return `${r?.e ?? ''}|${r?.s ?? ''}`;
}

// --- coverage ------------------------------------------------------------------------------

export interface Badge {
  /** "managed_challenge · Bad subnets", "$cloud_bots · Hetzner Online GmbH" */
  label: string;
  source: 'rule' | 'list';
  partly?: boolean;
  entry?: Pick<Entry, 'id' | 'actor' | 'board' | 'created_at' | 'expires_at' | 'action' | 'destination'>;
  /** No entry row: it was in the rules or the list before the tool. */
  legacy: boolean;
  /** What is covered, as written: the range, ASN or UA text of the rule, or the list item's address. */
  value: string;
  /** The rule's id, or the list item's id. */
  ref: string;
  fam: 'ip' | 'asn' | 'ua';
  /** The rule's Cloudflare action ("block", "managed_challenge"), for rule badges. */
  ruleAction?: string;
}

const CHALLENGES = new Set(['managed_challenge', 'challenge', 'js_challenge']);

/**
 * Whether this badge is the coverage the action's icon stands for, on exactly this value: a rule of the
 * action's kind naming the value, or (for $cloud_bots) the list item. Wider ranges and the subnets
 * inside a range don't count: only an exact entry can be taken out.
 */
export function coversAction(b: Badge, action: WafAction, value: string): boolean {
  if (b.partly || b.value.toLowerCase() !== value.toLowerCase()) return false;
  if (action === 'cloud-bots') return b.source === 'list';
  if (b.source !== 'rule' || b.fam !== familyOf(action)) return false;
  return action.startsWith('block') ? b.ruleAction === 'block' : CHALLENGES.has(b.ruleAction ?? '');
}

export interface Coverage {
  forIp(ip: string): Badge[];
  forPrefix(prefix: string): Badge[];
  forAsn(asn: string): Badge[];
  forUa(ua: string): Badge[];
  /** When the $cloud_bots copy was read from the API (null: no list token). */
  listFetchedAt: string | null;
  error?: string;
}

export async function coverage(ctx: WafContext): Promise<Coverage> {
  const ips = new CidrSet();
  const asns = new Map<string, string[]>();
  const uas: { value: string; lower: boolean; label: string }[] = [];
  const errors: string[] = [];
  const [zr, list, active] = await Promise.all([
    zoneRules(ctx).catch((err) => (errors.push(String(err)), { rulesetId: null, rules: [] as ZoneRule[] })),
    cloudBots(ctx).catch((err): CloudBots => (errors.push(String(err)), { listId: null, items: [] as ListItem[], fetchedAt: null })),
    ctx.db.prepare("SELECT * FROM waf_entries WHERE zone = ? AND status = 'active'").bind(ctx.zone).all<Entry>().then((r) => r.results).catch(() => [] as Entry[]),
  ]);
  const ruleLabels = new Map<string, string>();
  for (const rule of zr.rules) {
    if (rule.enabled === false) continue;
    const label = `${rule.action} · ${rule.description || rule.id.slice(0, 8)}`;
    ruleLabels.set(rule.id, label);
    for (const c of rule.analysis.clauses) {
      if (c.host && c.host !== ctx.host) continue;
      // Labels carry "source, id, text, value": the value is the range or entry as written in the rule,
      // so the entry metadata is found for the covering range, not for the queried IP.
      if (c.kind === 'ip-set' || c.kind === 'ip-eq') for (const v of c.values) ips.add(v, `rule\u0000${rule.id}\u0000${label}\u0000${v}`);
      if (c.kind === 'asn-set' || c.kind === 'asn-eq') for (const v of c.values) asns.set(v, [...(asns.get(v) ?? []), `rule\u0000${rule.id}\u0000${label}\u0000${v}`]);
      if (c.kind === 'ua-contains') uas.push({ value: c.values[0], lower: c.field.startsWith('lower('), label: `rule\u0000${rule.id}\u0000${label}\u0000${c.values[0]}` });
      // Other lists than $cloud_bots are not loaded; they show on the WAF page only.
    }
  }
  // A rule that references $cloud_bots: the list covers this host only through such a rule.
  const listUsed = zr.rules.some((r) => r.enabled !== false && r.analysis.clauses.some((c) => c.kind === 'list' && c.values[0] === `$${ctx.listName}`));
  for (const item of list.items) if (item.ip) ips.add(item.ip, `list\u0000${item.id}\u0000$${ctx.listName}${item.comment ? ` · ${item.comment}` : ''}${listUsed ? '' : ' (no rule uses it in this zone)'}\u0000${item.ip}`);

  const byValue = new Map(active.map((e) => [`${e.kind === 'cidr' ? 'ip' : e.kind}:${e.value.toLowerCase()}`, e]));
  const badge = (raw: string, fam: 'ip' | 'asn' | 'ua', partly = false): Badge => {
    const [source, ref, label, value] = raw.split('\u0000');
    const e = byValue.get(`${fam}:${(value ?? '').toLowerCase()}`);
    return {
      label, source: source as 'rule' | 'list', partly, value: value ?? '', ref: ref ?? '', fam,
      ruleAction: source === 'rule' ? label.split(' · ')[0] : undefined,
      entry: e ? { id: e.id, actor: e.actor, board: e.board, created_at: e.created_at, expires_at: e.expires_at, action: e.action, destination: e.destination } : undefined,
      legacy: !e,
    };
  };
  return {
    forIp: (ip) => ips.covering(ip).map((raw) => badge(raw, 'ip')),
    forPrefix: (prefix) => [...ips.covering(prefix).map((raw) => badge(raw, 'ip')), ...ips.inside(prefix).map((raw) => badge(raw, 'ip', true))],
    forAsn: (asn) => (asns.get(asn) ?? []).map((raw) => badge(raw, 'asn')),
    forUa: (ua) => uas.filter((u) => (u.lower ? ua.toLowerCase().includes(u.value.toLowerCase()) : ua.includes(u.value))).map((u) => badge(u.label, 'ua')),
    listFetchedAt: list.fetchedAt,
    error: errors.length ? errors.join('; ') : undefined,
  };
}

// --- acting ----------------------------------------------------------------------------------

export interface ActInput {
  action: WafAction;
  kind: EntryKind;
  value: string;
  reason?: string;
  expiresAt?: string | null;
  /** List comment for $cloud_bots: the AS organization (owner decision: only that). */
  comment?: string;
  /** $cloud_bots only: several IPs/CIDRs in one list operation (`value` is then ignored). */
  values?: string[];
  /** $cloud_bots batch: the ASN the subnets belong to, for the snapshot summary. */
  asn?: string;
  /** The rule's last_updated as shown in the preview; the write is refused if it changed. */
  expect?: string;
  /** false = preview only. */
  apply: boolean;
}

export interface ListPreviewItem {
  value: string;
  state: 'add' | 'covered' | 'duplicate' | 'invalid';
  /** What covers it, for 'covered'. */
  detail?: string;
}

export interface ActResult {
  ok: boolean;
  detail: string;
  preview?: {
    ruleName: string; before: string; after: string; summary: string; expect: string; length: number;
    /** $cloud_bots: each value's state, the list's size after the add and its limit. */
    items?: ListPreviewItem[]; listCount?: number; listLimit?: number; comment?: string;
  };
  entryId?: number;
}

/** A free account's list holds 10,000 items. */
export const LIST_LIMIT = 10_000;

const ruleStamp = (r: CfRule) => r.last_updated ?? r.version ?? '';

function validValue(kind: EntryKind, value: string): string | null {
  const v = value.trim();
  if (kind === 'asn') return /^\d{1,10}$/.test(v.replace(/^AS/i, '')) ? v.replace(/^AS/i, '') : null;
  if (kind === 'ua') return v.length >= 4 && v.length <= 200 && !/["\\\n]/.test(v) ? v : null;
  return /^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(v) ? v : null;
}

export async function act(ctx: WafContext, input: ActInput): Promise<ActResult> {
  const fam = familyOf(input.action);
  const kindFam = input.kind === 'cidr' ? 'ip' : input.kind;
  if (kindFam !== fam) return { ok: false, detail: `${ACTION_LABEL[input.action]} takes ${fam} values, not ${input.kind}` };
  const cov = await coverage(ctx);
  if (input.action === 'cloud-bots') return actOnList(ctx, input, cov);
  const value = validValue(input.kind, input.value);
  if (!value) return { ok: false, detail: `not a valid ${input.kind}: ${input.value}` };

  // Already covered anywhere (rule or list)? Then there's nothing to add.
  const covered = fam === 'ip' ? cov.forIp(value) : fam === 'asn' ? cov.forAsn(value) : cov.forUa(value);
  if (covered.length) return { ok: false, detail: `already covered: ${covered.map((b) => b.label).join('; ')}` };

  const dest = (await destinations(ctx)).find((d) => d.action === input.action);
  if (!dest) return { ok: false, detail: `${ACTION_LABEL[input.action]} has no destination yet: set one on /admin/waf` };
  const { rulesetId, rules } = await zoneRules(ctx);
  const rule = rules.find((r) => r.id === dest.rule_id);
  if (!rule || !rulesetId) return { ok: false, detail: `the destination rule ${dest.rule_name || dest.rule_id} no longer exists` };
  if (input.expect !== undefined && input.expect !== ruleStamp(rule)) return { ok: false, detail: 'the rule changed since the preview (edited elsewhere?): look again before applying' };

  let edit;
  try {
    const usesLower = rule.analysis.clauses.some((c) => c.kind === 'ua-contains' && c.field.startsWith('lower('));
    if (dest.clause !== null && fam !== 'ua') edit = addToSet(rule.expression, dest.clause, value);
    else edit = appendClause(rule.expression, clauseText(fam, value, { lowerUa: usesLower }));
  } catch (err) {
    return { ok: false, detail: `edit refused: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (edit.expression.length > MAX_EXPRESSION) {
    return { ok: false, detail: `the rule would be ${edit.expression.length} characters (limit ${MAX_EXPRESSION}): add a second rule with the same guard and make it the destination` };
  }
  const preview = { ruleName: rule.description || rule.id, before: rule.expression, after: edit.expression, summary: edit.summary, expect: ruleStamp(rule), length: edit.expression.length };
  if (!input.apply) return { ok: true, detail: 'preview', preview };

  const now = iso();
  const snap = await ctx.db
    .prepare("INSERT INTO waf_snapshots (zone, target, ruleset_id, rule_id, rule_name, before, after, summary, actor, board, created_at) VALUES (?, 'rule', ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(ctx.zone, rulesetId, rule.id, rule.description ?? '', rule.expression, edit.expression, `${input.action} ${value}: ${edit.summary}`, ctx.actor, ctx.board, now)
    .first<{ id: number }>();
  await afterRuleChange(ctx, await patchRuleExpression(ctx.wafToken, ctx.zoneId, rulesetId, rule, edit.expression));
  const entry = await ctx.db
    .prepare(
      `INSERT INTO waf_entries (zone, value, kind, action, destination, ruleset_id, rule_id, actor, board, reason, expires_at, status, created_at, updated_at, snapshot_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?) RETURNING id`,
    )
    .bind(ctx.zone, value, input.kind, input.action, rule.description || rule.id, rulesetId, rule.id, ctx.actor, ctx.board, input.reason || null, input.expiresAt || null, now, now, snap?.id ?? null)
    .first<{ id: number }>();
  if (snap && entry) await ctx.db.prepare('UPDATE waf_snapshots SET entry_id = ? WHERE id = ?').bind(entry.id, snap.id).run();
  return { ok: true, detail: `${edit.summary} in "${preview.ruleName}"`, preview, entryId: entry?.id };
}

/**
 * Adds one or several IPs/CIDRs to $cloud_bots (ADMIN_FIXES_PLAN.md §6.2.1): one
 * list operation, one snapshot (so the batch can be rolled back), one entry per value.
 */
async function actOnList(ctx: WafContext, input: ActInput, cov: Coverage): Promise<ActResult> {
  if (!ctx.listsToken) return { ok: false, detail: 'CF_LISTS_TOKEN is not set: the $cloud_bots action is off' };
  // The D1 copy (the cron re-reads it): a full read of the list takes about 5 s, and the add needs only its size and id.
  const list = await cloudBots(ctx);
  if (!list.listId) return { ok: false, detail: `the account has no list named ${ctx.listName}` };
  const listId = list.listId;
  const comment = (input.comment ?? '').replace(/[^\p{L}\p{N} .,&()'-]/gu, '').slice(0, 100);
  const raw = (input.values?.length ? input.values : [input.value]).map((v) => v.trim()).filter(Boolean).slice(0, 500);
  const seen = new Set<string>();
  const items: ListPreviewItem[] = raw.map((v) => {
    const value = validValue(input.kind === 'ip' ? 'ip' : 'cidr', v);
    if (!value) return { value: v, state: 'invalid' };
    if (seen.has(value)) return { value, state: 'duplicate' };
    seen.add(value);
    const covered = value.includes('/') ? cov.forPrefix(value).filter((b) => !b.partly) : cov.forIp(value);
    return covered.length ? { value, state: 'covered', detail: covered.map((b) => b.label).join('; ') } : { value, state: 'add' };
  });
  const toAdd = items.filter((i) => i.state === 'add').map((i) => i.value);
  const many = raw.length > 1;
  const summary = many
    ? `add ${toAdd.length} subnet${toAdd.length === 1 ? '' : 's'}${input.asn ? ` of AS${input.asn}` : ''}${comment ? ` (${comment})` : ''} to $${ctx.listName}`
    : `add ${toAdd[0] ?? raw[0]} to $${ctx.listName}`;
  const listCount = list.items.length + toAdd.length;
  const after = toAdd.map((v) => `${v}${comment ? `  # ${comment}` : ''}`).join('\n');
  const preview = { ruleName: `$${ctx.listName}`, before: '', after, summary, expect: '', length: 0, items, listCount, listLimit: LIST_LIMIT, comment };
  if (!toAdd.length) {
    const why = items.map((i) => `${i.value}: ${i.state}${i.detail ? ` (${i.detail})` : ''}`).join('; ');
    return { ok: false, detail: `nothing to add: ${why}`, preview };
  }
  if (listCount > LIST_LIMIT) return { ok: false, detail: `the list would hold ${listCount} items (limit ${LIST_LIMIT})`, preview };
  if (!input.apply) return { ok: true, detail: 'preview', preview };

  const op = await addListItems(ctx.listsToken, ctx.accountId, listId, toAdd.map((ip) => ({ ip, ...(comment ? { comment } : {}) })));
  const status = await waitForOperation(ctx.listsToken, ctx.accountId, op, 60_000);
  if (status !== 'completed') return { ok: false, detail: `the list operation ${status}` };
  // The new items' ids: a search per value (about 0.6 s, in parallel) for a few; a full read for a big batch.
  let idOf: Map<string, string>;
  if (toAdd.length <= 10) {
    const found = (await Promise.all(toAdd.map((v) => searchListItems(ctx.listsToken!, ctx.accountId, listId, v).catch(() => [])))).flat();
    idOf = new Map(found.map((i) => [i.ip, i.id]));
    if (toAdd.every((v) => idOf.has(v))) {
      const known = new Set(list.items.map((i) => i.id));
      await storeCloudBots(ctx, listId, [...list.items, ...found.filter((i, n) => !known.has(i.id) && found.findIndex((f) => f.id === i.id) === n).map(({ id, ip, comment }) => ({ id, ip, comment }))]);
    } else idOf = new Map((await cloudBots(ctx, true)).items.map((i) => [i.ip, i.id]));
  } else idOf = new Map((await cloudBots(ctx, true)).items.map((i) => [i.ip, i.id]));
  const now = iso();
  const snap = await ctx.db
    .prepare("INSERT INTO waf_snapshots (zone, target, ruleset_id, rule_id, rule_name, before, after, summary, actor, board, created_at) VALUES (?, 'list', '', ?, ?, '', ?, ?, ?, ?, ?) RETURNING id")
    .bind(ctx.zone, listId, `$${ctx.listName}`, after, summary, ctx.actor, ctx.board, now)
    .first<{ id: number }>();
  const ins = toAdd.map((value) =>
    ctx.db
      .prepare(
        `INSERT INTO waf_entries (zone, value, kind, action, destination, list_id, list_item_id, actor, board, reason, expires_at, status, created_at, updated_at, snapshot_id)
         VALUES (?, ?, ?, 'cloud-bots', ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .bind(ctx.zone, value, value.includes('/') ? 'cidr' : 'ip', `$${ctx.listName}`, listId, idOf.get(value) ?? null, ctx.actor, ctx.board, input.reason || null, input.expiresAt || null, now, now, snap?.id ?? null),
  );
  for (let i = 0; i < ins.length; i += 50) await ctx.db.batch(ins.slice(i, i + 50));
  return { ok: true, detail: summary.replace(/^add /, 'added '), preview };
}

/** Removes an entry the tool added: the value leaves its set (or its clause goes), or the list item is deleted. */
export async function revert(ctx: WafContext, entryId: number, status: 'reverted' | 'expired' = 'reverted'): Promise<ActResult> {
  const e = await ctx.db.prepare("SELECT * FROM waf_entries WHERE id = ? AND zone = ? AND status = 'active'").bind(entryId, ctx.zone).first<Entry>();
  if (!e) return { ok: false, detail: 'no such active entry' };
  const done = async (detail: string) => {
    await ctx.db.prepare('UPDATE waf_entries SET status = ?, updated_at = ? WHERE id = ?').bind(status, iso(), e.id).run();
    return { ok: true, detail };
  };
  if (e.action === 'cloud-bots') {
    if (!ctx.listsToken || !e.list_id) return { ok: false, detail: 'CF_LISTS_TOKEN or the list id is missing' };
    const list = e.list_item_id ? await cloudBots(ctx) : await cloudBots(ctx, true);
    const id = e.list_item_id ?? list.items.find((i) => i.ip === e.value)?.id;
    if (!id) return done(`${e.value} was no longer in $${ctx.listName}`);
    const op = await deleteListItems(ctx.listsToken, ctx.accountId, e.list_id, [id]);
    const st = await waitForOperation(ctx.listsToken, ctx.accountId, op, 30_000);
    if (st !== 'completed') return { ok: false, detail: `the list operation ${st}` };
    await storeCloudBots(ctx, list.listId, list.items.filter((i) => i.id !== id));
    return done(`removed ${e.value} from $${ctx.listName}`);
  }
  const { rulesetId, rules } = await zoneRules(ctx);
  const rule = rules.find((r) => r.id === e.rule_id);
  if (!rule || !rulesetId) return done('the rule no longer exists');
  const fam = e.kind === 'cidr' ? 'ip' : e.kind;
  const idx = rule.analysis.clauses.findIndex((c) => c.values.includes(e.value) && !c.host && (fam === 'ip' ? c.kind.startsWith('ip') : fam === 'asn' ? c.kind.startsWith('asn') : c.kind === 'ua-contains'));
  if (idx < 0) return done(`${e.value} was no longer in "${rule.description || rule.id}" (removed by hand?)`);
  const c = rule.analysis.clauses[idx];
  let edit;
  try {
    edit = (c.kind === 'ip-set' || c.kind === 'asn-set') && !c.host ? removeFromSet(rule.expression, idx, e.value) : removeClause(rule.expression, idx);
  } catch (err) {
    return { ok: false, detail: `revert refused: ${err instanceof Error ? err.message : String(err)}` };
  }
  await ctx.db
    .prepare('INSERT INTO waf_snapshots (zone, ruleset_id, rule_id, rule_name, before, after, summary, entry_id, actor, board, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ctx.zone, rulesetId, rule.id, rule.description ?? '', rule.expression, edit.expression, `${status} ${e.value}: ${edit.summary}`, e.id, ctx.actor, ctx.board, iso())
    .run();
  await afterRuleChange(ctx, await patchRuleExpression(ctx.wafToken, ctx.zoneId, rulesetId, rule, edit.expression));
  return done(`${edit.summary} in "${rule.description || rule.id}"`);
}

/**
 * Undoes a snapshot. A rule snapshot puts the rule back to its expression before
 * it, if nothing changed it since; a $cloud_bots snapshot deletes the items it
 * added (items already gone are skipped). Either way, the entries it wrote are
 * marked reverted, and the rollback is itself a snapshot.
 */
export async function rollback(ctx: WafContext, snapshotId: number): Promise<ActResult> {
  const s = await ctx.db.prepare('SELECT * FROM waf_snapshots WHERE id = ? AND zone = ? AND rolled_back_at IS NULL').bind(snapshotId, ctx.zone).first<Snapshot & { ruleset_id: string; entry_id: number | null }>();
  if (!s) return { ok: false, detail: 'no such snapshot (or already rolled back)' };
  const now = iso();
  const revertEntries = [
    ctx.db.prepare("UPDATE waf_entries SET status = 'reverted', updated_at = ? WHERE snapshot_id = ? AND status = 'active'").bind(now, s.id),
    ...(s.entry_id ? [ctx.db.prepare("UPDATE waf_entries SET status = 'reverted', updated_at = ? WHERE id = ? AND status = 'active'").bind(now, s.entry_id)] : []),
  ];
  if (s.target === 'list') {
    if (!ctx.listsToken) return { ok: false, detail: 'CF_LISTS_TOKEN is not set' };
    const { results: es } = await ctx.db.prepare("SELECT value, list_item_id FROM waf_entries WHERE snapshot_id = ? AND status = 'active'").bind(s.id).all<{ value: string; list_item_id: string | null }>();
    const list = await cloudBots(ctx, true);
    const present = new Map(list.items.map((i) => [i.ip, i.id]));
    const ids = es.map((e) => (e.list_item_id && list.items.some((i) => i.id === e.list_item_id) ? e.list_item_id : present.get(e.value))).filter((x): x is string => Boolean(x));
    if (ids.length) {
      const op = await deleteListItems(ctx.listsToken, ctx.accountId, s.rule_id, ids);
      const st = await waitForOperation(ctx.listsToken, ctx.accountId, op, 60_000);
      if (st !== 'completed') return { ok: false, detail: `the list operation ${st}` };
      await storeCloudBots(ctx, list.listId, list.items.filter((i) => !ids.includes(i.id)));
    }
    await ctx.db.batch([
      ctx.db.prepare('UPDATE waf_snapshots SET rolled_back_at = ? WHERE id = ?').bind(now, s.id),
      ctx.db.prepare("INSERT INTO waf_snapshots (zone, target, ruleset_id, rule_id, rule_name, before, after, summary, actor, board, created_at) VALUES (?, 'list', '', ?, ?, ?, '', ?, ?, ?, ?)")
        .bind(ctx.zone, s.rule_id, s.rule_name, s.after, `rollback of #${s.id}: removed ${ids.length} item${ids.length === 1 ? '' : 's'}`, ctx.actor, ctx.board, now),
      ...revertEntries,
    ]);
    return { ok: true, detail: `removed ${ids.length} item${ids.length === 1 ? '' : 's'} of #${s.id} from ${s.rule_name}${es.length > ids.length ? ` (${es.length - ids.length} were already gone)` : ''}` };
  }
  const { rulesetId, rules } = await zoneRules(ctx);
  const rule = rules.find((r) => r.id === s.rule_id);
  if (!rule || !rulesetId) return { ok: false, detail: 'the rule no longer exists' };
  if (rule.expression !== s.after) return { ok: false, detail: 'the rule changed after this snapshot: roll back the later changes first, or edit by hand' };
  const patched = await patchRuleExpression(ctx.wafToken, ctx.zoneId, rulesetId, rule, s.before);
  await ctx.db.batch([
    ctx.db.prepare('UPDATE waf_snapshots SET rolled_back_at = ? WHERE id = ?').bind(now, s.id),
    ctx.db.prepare("INSERT INTO waf_snapshots (zone, target, ruleset_id, rule_id, rule_name, before, after, summary, actor, board, created_at) VALUES (?, 'rule', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(ctx.zone, rulesetId, rule.id, rule.description ?? '', s.after, s.before, `rollback of #${s.id}`, ctx.actor, ctx.board, now),
    ...revertEntries,
  ]);
  await afterRuleChange(ctx, patched);
  return { ok: true, detail: `"${rule.description || rule.id}" is back to its expression before #${s.id}` };
}

export interface RemovalCandidate {
  ref: string;
  source: 'rule' | 'list';
  label: string;
  value: string;
  /** Added by this tool (an entry row exists); false: it was in the rule or list before. */
  tool: boolean;
}

/** What the action's icon covers on exactly this value: the rules and list items it can be taken out of. */
export async function removalCandidates(ctx: WafContext, action: WafAction, value: string): Promise<RemovalCandidate[]> {
  const cov = await coverage(ctx);
  const badges = familyOf(action) === 'asn' ? cov.forAsn(value) : value.includes('/') ? cov.forPrefix(value) : cov.forIp(value);
  return badges.filter((b) => coversAction(b, action, value)).map((b) => ({ ref: b.ref, source: b.source, label: b.label, value: b.value, tool: !b.legacy }));
}

/**
 * Takes the value out of the rules and list items chosen (`refs`; all when absent): the value leaves its
 * set in the rule (or its clause goes), or the list item is deleted. The tool's own entry rows are closed.
 */
export async function removeCoverage(ctx: WafContext, input: { action: WafAction; value: string; refs?: string[] }): Promise<{ ok: boolean; detail: string; removed: string[] }> {
  const all = await removalCandidates(ctx, input.action, input.value);
  const picked = all.filter((c) => !input.refs || input.refs.includes(c.ref));
  if (!picked.length) return { ok: false, detail: all.length ? 'nothing chosen' : `${input.value} is no longer covered by this action (synced?)`, removed: [] };
  const removed: string[] = [];
  const notes: string[] = [];
  for (const c of picked) {
    if (c.source === 'list') {
      if (!ctx.listsToken) return { ok: false, detail: 'CF_LISTS_TOKEN is not set', removed };
      const list = await cloudBots(ctx);
      if (!list.listId) return { ok: false, detail: `the account has no list named ${ctx.listName}`, removed };
      const op = await deleteListItems(ctx.listsToken, ctx.accountId, list.listId, [c.ref]);
      const st = await waitForOperation(ctx.listsToken, ctx.accountId, op, 30_000);
      if (st !== 'completed') return { ok: false, detail: `the list operation ${st}`, removed };
      await storeCloudBots(ctx, list.listId, list.items.filter((i) => i.id !== c.ref));
      notes.push(`took ${c.value} out of $${ctx.listName}`);
    } else {
      const { rulesetId, rules } = await zoneRules(ctx);
      const rule = rules.find((r) => r.id === c.ref);
      if (!rule || !rulesetId) {
        notes.push(`the rule of ${c.value} no longer exists`);
        continue;
      }
      const fam = familyOf(input.action);
      const idx = rule.analysis.clauses.findIndex((x) => x.values.includes(c.value) && !x.host && (fam === 'ip' ? x.kind.startsWith('ip') : x.kind.startsWith('asn')));
      if (idx < 0) {
        notes.push(`${c.value} was no longer in "${rule.description || rule.id}"`);
        continue;
      }
      const clause = rule.analysis.clauses[idx];
      let edit;
      try {
        edit = clause.kind === 'ip-set' || clause.kind === 'asn-set' ? removeFromSet(rule.expression, idx, c.value) : removeClause(rule.expression, idx);
      } catch (err) {
        return { ok: false, detail: `edit refused: ${err instanceof Error ? err.message : String(err)}`, removed };
      }
      await ctx.db
        .prepare('INSERT INTO waf_snapshots (zone, ruleset_id, rule_id, rule_name, before, after, summary, actor, board, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(ctx.zone, rulesetId, rule.id, rule.description ?? '', rule.expression, edit.expression, `reverted ${c.value}: ${edit.summary}`, ctx.actor, ctx.board, iso())
        .run();
      await afterRuleChange(ctx, await patchRuleExpression(ctx.wafToken, ctx.zoneId, rulesetId, rule, edit.expression));
      notes.push(`${edit.summary} in "${rule.description || rule.id}"`);
    }
    removed.push(c.ref);
  }
  await ctx.db
    .prepare("UPDATE waf_entries SET status = 'reverted', updated_at = ? WHERE zone = ? AND value = ? AND action = ? AND status = 'active'")
    .bind(iso(), ctx.zone, input.value, input.action)
    .run()
    .catch(() => null);
  return { ok: true, detail: notes.join('; '), removed };
}

/** Reverts entries past their expiry (the board cron), a few per run. */
export async function expire(ctx: WafContext, max = 20): Promise<{ expired: number; errors: string[] }> {
  const { results } = await ctx.db
    .prepare("SELECT id FROM waf_entries WHERE zone = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at < ? ORDER BY expires_at LIMIT ?")
    .bind(ctx.zone, iso(), max)
    .all<{ id: number }>();
  const errors: string[] = [];
  let expired = 0;
  for (const r of results) {
    const res = await revert(ctx, r.id, 'expired').catch((err) => ({ ok: false, detail: String(err) }));
    if (res.ok) expired++;
    else errors.push(`#${r.id}: ${res.detail}`);
  }
  return { expired, errors };
}
