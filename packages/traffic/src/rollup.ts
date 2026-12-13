/**
 * Cron rollups (DEV_PLAN.md A3, A5; JBP §8.1, §10), run by each board
 * Worker's `scheduled` handler every 6 hours:
 *   - page_crawls: per path and crawler, from the Worker's own request rows
 *     (it sees cache hits now), replacing the zone-analytics rollup;
 *   - crawler_daily: per day and crawler (served from the rows, blocked from
 *     firewall_events);
 *   - firewall_events: what the zone's WAF stopped for this host, raw
 *     (firewallEventsAdaptive; the Groups node is refused on Free zones).
 */
import { aeQuery, graphql, zoneId, zoneOf, type CfAccess } from './ae.ts';
import { crawlerName } from './classify.ts';
import { DATASET } from './analyzer.ts';
import { COL, sqlString } from './record.ts';

type Row = Record<string, string | number>;
const num = (v: unknown) => Number(v ?? 0);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** D1 allows 100 bound parameters per statement: rows per multi-row INSERT for `cols` columns. */
const perStatement = (cols: number) => Math.floor(100 / cols);

async function insertMany(db: D1Database, head: string, tail: string, cols: number, rows: unknown[][]) {
  const per = perStatement(cols);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map(() => `(${Array(cols).fill('?').join(', ')})`).join(', ');
    stmts.push(db.prepare(`${head} VALUES ${values} ${tail}`).bind(...chunk.flat()));
  }
  // A batch is one transaction; keep them moderate. Returns the rows written (OR IGNORE skips count as 0).
  let changes = 0;
  for (let i = 0; i < stmts.length; i += 50) {
    const results = await db.batch(stmts.slice(i, i + 50));
    for (const r of results) changes += r.meta?.changes ?? 0;
  }
  return changes;
}

/** Search crawlers whose hits count only when Cloudflare verified them; spoofed ones are dropped. */
export const VERIFIED_CRAWLERS = ['Bingbot', 'Googlebot'];

/** Rows that go into page_crawls: not a Bingbot/Googlebot user agent Cloudflare didn't verify. */
const counts = (r: Row) => !VERIFIED_CRAWLERS.includes(String(r.bot)) || String(r.cat ?? '') !== '';

/** page_crawls for the paths crawled since `sinceHours` ago (at most `maxRows`). */
export async function rollupPageCrawls(db: D1Database, a: CfAccess, board: string, sinceHours = 7, maxRows = 8000, qualifyHost = false) {
  const base = `${COL.board} = ${sqlString(board)} AND ${COL.crawler} != '' AND ${COL.crawler} != 'Other bots'`;
  const [recentAll, latestAll, countsAll] = await Promise.all([
    aeQuery<Row>(a, `
      SELECT ${COL.path} AS path, ${COL.host} AS host, ${COL.crawler} AS bot, ${COL.verifiedBotCategory} AS cat, max(timestamp) AS last_at FROM ${DATASET}
       WHERE ${base} AND timestamp > NOW() - INTERVAL '${sinceHours}' HOUR
       GROUP BY path, host, bot, cat ORDER BY last_at DESC LIMIT ${maxRows}`),
    // The status of each path's latest hit.
    aeQuery<Row>(a, `
      SELECT ${COL.path} AS path, ${COL.host} AS host, ${COL.crawler} AS bot, ${COL.verifiedBotCategory} AS cat, ${COL.status} AS status, timestamp FROM ${DATASET}
       WHERE ${base} AND timestamp > NOW() - INTERVAL '${sinceHours}' HOUR
       ORDER BY timestamp DESC LIMIT 20000`),
    aeQuery<Row>(a, `
      SELECT ${COL.path} AS path, ${COL.host} AS host, ${COL.crawler} AS bot, ${COL.verifiedBotCategory} AS cat,
             sum(if(timestamp > NOW() - INTERVAL '7' DAY, _sample_interval, 0)) AS d7, sum(_sample_interval) AS d30 FROM ${DATASET}
       WHERE ${base} AND timestamp > NOW() - INTERVAL '30' DAY
       GROUP BY path, host, bot, cat LIMIT 100000`),
  ]);
  const [recent, latest, hitRows] = [recentAll.filter(counts), latestAll.filter(counts), countsAll.filter(counts)];
  if (!recent.length) return { rows: 0 };
  // Family D: a path is only unique with its host (every city has a "/"), so it is stored as //<host>/<path>.
  const pathOf = (r: Row) => (qualifyHost ? `//${r.host}${r.path}` : String(r.path));
  const key = (r: Row) => `${r.bot}\u0000${pathOf(r)}`;
  const last = new Map<string, string>();
  for (const r of recent) {
    const k = key(r);
    if (!last.has(k) || String(r.last_at) > last.get(k)!) last.set(k, String(r.last_at));
  }
  const status = new Map<string, number>();
  for (const r of latest) if (!status.has(key(r))) status.set(key(r), num(r.status));
  const hits = new Map<string, { d7: number; d30: number }>();
  for (const r of hitRows) {
    const h = hits.get(key(r)) ?? { d7: 0, d30: 0 };
    hits.set(key(r), { d7: h.d7 + num(r.d7), d30: h.d30 + num(r.d30) });
  }
  const rows = [...last].map(([k, at]) => {
    const [bot, path] = k.split('\u0000');
    const h = hits.get(k) ?? { d7: 0, d30: 0 };
    return [path, bot, `${at.replace(' ', 'T').slice(0, 19)}Z`, status.get(k) ?? 0, h.d7, h.d30];
  });
  await insertMany(
    db,
    'INSERT INTO page_crawls (path, bot, last_at, last_status, hits_7d, hits_30d)',
    'ON CONFLICT (path, bot) DO UPDATE SET last_at = excluded.last_at, last_status = excluded.last_status, hits_7d = excluded.hits_7d, hits_30d = excluded.hits_30d',
    6,
    rows,
  );
  return { rows: rows.length };
}

interface FirewallEvent {
  datetime: string;
  rayName: string;
  ruleId: string;
  source: string;
  action: string;
  clientIP: string;
  clientAsn: string;
  clientCountryName: string;
  clientRequestHTTPHost: string;
  clientRequestPath: string;
  userAgent: string;
  edgeResponseStatus: number;
}

/**
 * firewall_events also holds non-mitigating events (an IP Access "allow", a "log"
 * rule); "blocked" counts take only the ones that stopped or challenged the request.
 */
export const FW_MITIGATED = "action NOT IN ('allow', 'log', 'skip', 'bypass')";

/** The GraphQL page size: the API's maximum for firewallEventsAdaptive. */
const FW_PAGE = 10_000;
const FW_MAX_PAGES = 20;
const FW_WATERMARK = 'fw_synced_to';
const isoSec = (d: Date) => d.toISOString().replace(/\.\d+Z$/, 'Z');

/**
 * firewall_events (ADMIN_FIXES_PLAN.md §0): the zone's WAF events for this host,
 * raw, since the last sync minus an hour of overlap (never more than 24 h back,
 * the API's limit). Free-plan zones refuse the aggregated node, so events are
 * read one by one and kept; the primary key makes overlapping windows harmless.
 * IP Access "allow" events are left out: they stop nothing, and a zone with allow rules writes thousands a day (jobde.org ~31k,
 * mycarriera.gr ~200k), which only filled the table and the sync's pages.
 */
export async function syncFirewallEvents(db: D1Database, token: string, host: string, now = new Date()) {
  const zone = await zoneId(token, zoneOf(host), db);
  const saved = await db.prepare('SELECT value FROM traffic_state WHERE key = ?').bind(FW_WATERMARK).first<{ value: string }>().catch(() => null);
  const floor = now.getTime() - 24 * 3_600_000 + 60_000; // a minute inside the API's 24 h
  const fromMs = Math.max(floor, saved?.value ? Date.parse(saved.value) - 3_600_000 : floor);
  const to = isoSec(now);
  let from = isoSec(new Date(fromMs));
  let fetched = 0;
  let inserted = 0;
  let pages = 0;
  let truncated = false;
  while (pages < FW_MAX_PAGES) {
    pages++;
    const data = await graphql<{ viewer: { zones: { firewallEventsAdaptive: FirewallEvent[] }[] } }>(
      token,
      `query($zone: String!, $from: Time!, $to: Time!, $host: String!, $limit: Int!) {
         viewer { zones(filter: { zoneTag: $zone }) {
           firewallEventsAdaptive(limit: $limit, orderBy: [datetime_ASC], filter: { datetime_geq: $from, datetime_lt: $to, clientRequestHTTPHost: $host, action_neq: "allow" }) {
             datetime rayName ruleId source action clientIP clientAsn clientCountryName clientRequestHTTPHost clientRequestPath userAgent edgeResponseStatus
           } } } }`,
      { zone, from, to, host, limit: FW_PAGE },
    );
    const events = data.viewer.zones[0]?.firewallEventsAdaptive ?? [];
    fetched += events.length;
    if (events.length) {
      const rows = events.map((e) => [
        e.rayName, e.ruleId ?? '', e.source ?? '', e.datetime, e.clientIP, Number(e.clientAsn) || null, e.clientCountryName ?? '',
        e.clientRequestHTTPHost ?? host, (e.clientRequestPath ?? '').slice(0, 500), (e.userAgent ?? '').slice(0, 300), e.action ?? '', e.edgeResponseStatus ?? null,
      ]);
      inserted += await insertMany(db, 'INSERT OR IGNORE INTO firewall_events (ray, rule_id, source, at, ip, asn, country, host, path, ua, action, status)', '', 12, rows);
    }
    if (events.length < FW_PAGE) break;
    // A full page: continue from its last second (geq: the key absorbs the repeats).
    const last = events[events.length - 1].datetime;
    if (last === events[0].datetime) {
      truncated = true; // a whole page within one second: can't page further
      break;
    }
    from = last;
    if (pages === FW_MAX_PAGES) truncated = true;
  }
  await db
    .prepare('INSERT INTO traffic_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(FW_WATERMARK, to, to)
    .run();
  await db.prepare('DELETE FROM firewall_events WHERE at < ?').bind(isoSec(new Date(now.getTime() - 30 * 86_400_000))).run();
  return { from: isoSec(new Date(fromMs)), to, fetched, inserted, pages, ...(truncated ? { truncated: true } : {}) };
}

/** crawler_daily for one UTC day: served from the request rows, blocked from firewall_events. */
export async function rollupCrawlerDay(db: D1Database, a: CfAccess, board: string, host: string, dayStr: string) {
  const from = `${dayStr} 00:00:00`;
  const to = `${isoDay(new Date(Date.parse(`${dayStr}T00:00:00Z`) + 86_400_000))} 00:00:00`;
  const served = await aeQuery<Row>(a, `
    SELECT ${COL.crawler} AS crawler, ${COL.verifiedBotCategory} AS category, sum(_sample_interval) AS n FROM ${DATASET}
     WHERE ${COL.board} = ${sqlString(board)} AND timestamp >= toDateTime('${from}') AND timestamp < toDateTime('${to}') AND ${COL.crawler} != ''
     GROUP BY crawler, category`);
  const sums = new Map<string, { crawler: string; category: string; requests: number; blocked: number }>();
  for (const r of served) {
    const row = sums.get(String(r.crawler)) ?? { crawler: String(r.crawler), category: '', requests: 0, blocked: 0 };
    row.requests += num(r.n);
    if (!row.category && r.category) row.category = String(r.category);
    sums.set(row.crawler, row);
  }
  const { results: blocked } = await db
    .prepare(`SELECT ua, COUNT(*) AS n FROM firewall_events WHERE at >= ? AND at < ? AND ${FW_MITIGATED} GROUP BY ua`)
    .bind(`${dayStr}T00:00:00Z`, `${to.slice(0, 10)}T00:00:00Z`)
    .all<{ ua: string; n: number }>();
  for (const b of blocked) {
    const name = crawlerName(b.ua);
    if (!name) continue;
    const row = sums.get(name) ?? { crawler: name, category: '', requests: 0, blocked: 0 };
    row.blocked += b.n;
    sums.set(name, row);
  }
  await db.prepare('DELETE FROM crawler_daily WHERE day = ? AND host = ?').bind(dayStr, host).run();
  await insertMany(db, 'INSERT INTO crawler_daily (day, host, crawler, category, requests, blocked)', '', 6,
    [...sums.values()].map((r) => [dayStr, host, r.crawler, r.category, r.requests, r.blocked]));
  return { crawlers: sums.size };
}

/** The firewall events since the last sync, today's and yesterday's crawler_daily, and the recent page_crawls. */
export async function runRollups(db: D1Database, a: CfAccess, board: string, host: string, opts: { pageCrawls?: boolean; qualifyHost?: boolean } = {}) {
  const today = isoDay(new Date());
  const yesterday = isoDay(new Date(Date.now() - 86_400_000));
  const out: Record<string, unknown> = {};
  // First: crawler_daily's blocked counts read the events.
  out.firewall = await syncFirewallEvents(db, a.token, host).catch((err) => ({ error: String(err) }));
  for (const d of [yesterday, today]) out[`crawlers_${d}`] = await rollupCrawlerDay(db, a, board, host, d).catch((err) => ({ error: String(err) }));
  // page_crawls is board-wide: a family D board rolls it up once, not once per host (worker.ts).
  if (opts.pageCrawls !== false) out.page_crawls = await rollupPageCrawls(db, a, board, 7, 8000, opts.qualifyHost).catch((err) => ({ error: String(err) }));
  return out;
}

/** The current stable Chrome major (Chromium Dash), for the ad gate's browser check. */
export async function fetchChromeStable(): Promise<number | null> {
  const res = await fetch('https://chromiumdash.appspot.com/fetch_releases?channel=Stable&platform=Windows&num=1', { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const body = (await res.json()) as { version?: string }[];
  const major = Number(body[0]?.version?.split('.')[0]);
  return Number.isInteger(major) && major > 50 ? major : null;
}
