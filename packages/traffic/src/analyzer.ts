/**
 * The traffic analyzer (JBP §8.2), over the Analytics Engine rows of one
 * board: "today so far" and "yesterday" (UTC).
 *   - suspects per IP: ≥ 20 page requests; no utm_source with a referer; no
 *     real-user requests (account and login pages, apply clicks, autocomplete);
 *     not mostly a named crawler; utm_source without a referer from the
 *     board's own country counts as a real user;
 *   - suspects per /24 and /64 (rotating IPs): unique IPs, UAs, countries, ASN;
 *   - one exact user agent across many IPs (residential proxies, JBP §7.1);
 *   - false-positive hints: home country, browser UA, blocked fewer than 20
 *     times, not covered by a WAF rule;
 *   - crawl stats for job pages per search crawler;
 *   - drill-downs: the rows of one IP, prefix, ASN or user agent.
 * Rows the board marked "good" or "allow-no-ads" (traffic_rules) and /admin
 * requests are left out.
 *
 * AE SQL is a ClickHouse subset; only sum/count/if/min/max are used, and
 * thresholds are applied here rather than in HAVING.
 */
import { aeQuery, type CfAccess } from './ae.ts';
import { BOT_UA, browserTag, ipInCidr } from './classify.ts';
import type { TrafficRule } from './gate.ts';
import { COL, sqlString } from './record.ts';

export const DATASET = 'telecommut_traffic';
export const REAL_USER_TYPES = ['account', 'auth', 'suggest', 'resumes', 'apply'];

export interface Window {
  label: string;
  from: string;
  to: string;
  /** Only this host (family D: berlin.ujob.uk, www.ujob.uk …); all hosts when unset. */
  host?: string;
}

const day = (offset: number) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
};
const ts = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19);

export type WindowName = 'today' | 'yesterday' | 'last6h' | 'last7d';

export function windows(host?: string): Record<WindowName, Window> {
  const now = Date.now();
  const out: Record<WindowName, Window> = {
    today: { label: 'today so far', from: ts(day(0)), to: ts(day(1)) },
    yesterday: { label: 'yesterday', from: ts(day(-1)), to: ts(day(0)) },
    last6h: { label: 'last 6 hours', from: ts(new Date(now - 6 * 3_600_000)), to: ts(new Date(now + 60_000)) },
    last7d: { label: 'last 7 days', from: ts(new Date(now - 7 * 86_400_000)), to: ts(new Date(now + 60_000)) },
  };
  if (host) for (const w of Object.values(out)) w.host = host;
  return out;
}

const where = (board: string, w: Window, extra = '') =>
  `${COL.board} = ${sqlString(board)} AND timestamp >= toDateTime(${sqlString(w.from)}) AND timestamp < toDateTime(${sqlString(w.to)}) AND ${COL.pageType} != 'admin'${w.host ? ` AND ${COL.host} = ${sqlString(w.host)}` : ''}${extra}`;

const inList = (values: string[]) => values.map(sqlString).join(', ');

export interface Suspect {
  key: string;
  ip?: string;
  prefix?: string;
  asn: string;
  org: string;
  country: string;
  requests: number;
  withAds: number;
  /** Requests sent the GA and ad guard. */
  sent?: number;
  /** Requests rendered by the Worker (cache miss or bypass). */
  uncached?: number;
  ips?: number;
  uas?: number;
  countries?: number;
  ua?: string;
  hints: string[];
}

export interface AnalyzerOptions {
  board: string;
  /** ISO code of the board's market (uppercase), for "home country". */
  homeCountry: string;
  rules: TrafficRule[];
  /** Firewall events per IP in the window, for the hints (empty since firewall_events was removed, D1_OPTIMIZATION_PLAN.md step 8). */
  blockedByIp?: Map<string, number>;
  minRequests?: number;
}

/** Whether a rule hides this traffic from the suspect lists ("good" and "allow-no-ads"). */
function hidden(rules: TrafficRule[], s: { ip?: string; prefix?: string; asn: string; ua?: string }): boolean {
  return rules.some((r) => {
    if (r.action === 'no-ads') return false;
    if (r.kind === 'asn') return r.value === s.asn;
    if (r.kind === 'ua') return Boolean(s.ua && s.ua.toLowerCase().includes(r.value.toLowerCase()));
    const ip = s.ip ?? s.prefix?.split('/')[0];
    return Boolean(ip && ipInCidr(ip, r.value));
  });
}

function hints(o: AnalyzerOptions, s: { country: string; ua?: string; ip?: string }): string[] {
  const out: string[] = [];
  if (s.country && s.country === o.homeCountry) out.push('home country');
  if (s.ua && browserTag(s.ua) !== 'other' && !BOT_UA.test(s.ua)) out.push('browser UA');
  const blocked = s.ip ? (o.blockedByIp?.get(s.ip) ?? 0) : 0;
  if (blocked > 0 && blocked < 20) out.push(`blocked ${blocked}×`);
  return out;
}

type Row = Record<string, string | number>;
const num = (v: unknown) => Number(v ?? 0);

export async function suspectsByIp(a: CfAccess, o: AnalyzerOptions, w: Window): Promise<Suspect[]> {
  const min = o.minRequests ?? 20;
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.ip} AS ip, ${COL.prefix} AS prefix, ${COL.asn} AS asn, ${COL.asOrg} AS org, ${COL.country} AS country,
           sum(_sample_interval) AS n,
           sum(if(${COL.utmSource} != '' AND ${COL.hasReferer} = '1', _sample_interval, 0)) AS utm_ref,
           sum(if(${COL.utmSource} != '' AND ${COL.hasReferer} = '0' AND ${COL.country} = ${sqlString(o.homeCountry)}, _sample_interval, 0)) AS utm_home,
           sum(if(${COL.pageType} IN (${inList(REAL_USER_TYPES)}), _sample_interval, 0)) AS real_user,
           sum(if(${COL.crawler} != '' AND ${COL.crawler} != 'Other bots', _sample_interval, 0)) AS named_bot,
           sum(if(${COL.ads} = 'ads', _sample_interval, 0)) AS with_ads,
           count(DISTINCT ${COL.ua}) AS uas
      FROM ${DATASET} WHERE ${where(o.board, w)}
     GROUP BY ip, prefix, asn, org, country ORDER BY n DESC LIMIT 400`);
  const candidates = rows.filter((r) => num(r.n) >= min && !num(r.utm_ref) && !num(r.utm_home) && !num(r.real_user) && num(r.named_bot) * 2 < num(r.n));
  const uas = await topOf(a, o.board, w, COL.ip, COL.ua, candidates.map((r) => String(r.ip)));
  return candidates
    .map((r): Suspect => {
      const ua = uas.get(String(r.ip)) ?? '';
      return {
        key: String(r.ip), ip: String(r.ip), prefix: String(r.prefix), asn: String(r.asn), org: String(r.org), country: String(r.country),
        requests: num(r.n), withAds: num(r.with_ads), uas: num(r.uas), ua,
        hints: hints(o, { country: String(r.country), ua, ip: String(r.ip) }),
      };
    })
    .filter((s) => !hidden(o.rules, s));
}

// --- The Bots tab's two lists (BOT_TRAFFIC_PLAN §6) ------------------------------------------------------------------
// 1. sources that got GA and ads (the guard went out with the page) and look automated: the gate's misses;
// 2. large offenders, whatever they got: a subnet or ASN above a daily request threshold.
// Both count only requests that are not named or verified crawlers. "Sent" is what the server sent, not what ran: the
// page's own checks and the wait for input come after, so it is an upper bound.

/** A subnet or ASN is a large offender from this many requests a day (scaled to the window). Starting value; settle it
 * in the WAF pilot (BOT_TRAFFIC_PLAN §5–6). */
export const OFFENDER_PER_DAY = 1000;
/** A subnet that got GA and ads is listed from this many such requests in the window. */
export const SENT_MIN_REQUESTS = 30;

const hoursOf = (w: Window) => (Date.parse(`${w.to.replace(' ', 'T')}Z`) - Date.parse(`${w.from.replace(' ', 'T')}Z`)) / 3_600_000;
/** The offender threshold for a window: OFFENDER_PER_DAY over 24 hours, in proportion for a shorter one. */
export const offenderMin = (w: Window) => Math.max(1, Math.round((OFFENDER_PER_DAY * Math.min(24, Math.max(0, hoursOf(w)))) / 24));

/** Requests that are not a named or verified crawler. */
const NOT_CRAWLER = ` AND ${COL.verifiedBotCategory} = '' AND (${COL.crawler} = '' OR ${COL.crawler} = 'Other bots')`;
/**
 * The page went out with the GA and ad guard (before the `ga` column, 2026-12-15: with ads) to a user agent that is no
 * bot of any kind: a self-declared bot ("Other bots", e.g. Jooblebot, curl) runs no script, so the guard never loads.
 */
const SENT = `((${COL.ga} = '1' OR ${COL.ads} = 'ads') AND ${COL.crawler} = '')`;
const UNCACHED = `${COL.cache} IN ('miss', 'bypass')`;

export type BotList = 'sent' | 'offender';

export async function suspectsByPrefix(a: CfAccess, o: AnalyzerOptions, w: Window, list: BotList = 'sent'): Promise<Suspect[]> {
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.prefix} AS prefix, ${COL.asn} AS asn, ${COL.asOrg} AS org,
           sum(_sample_interval) AS n,
           sum(if(${SENT}, _sample_interval, 0)) AS sent,
           sum(if(${UNCACHED}, _sample_interval, 0)) AS uncached,
           count(DISTINCT ${COL.ip}) AS ips, count(DISTINCT ${COL.ua}) AS uas, count(DISTINCT ${COL.country}) AS countries,
           sum(if(${COL.utmSource} != '' AND ${COL.hasReferer} = '1', _sample_interval, 0)) AS utm_ref,
           sum(if(${COL.pageType} IN (${inList(REAL_USER_TYPES)}), _sample_interval, 0)) AS real_user,
           sum(if(${COL.ads} = 'ads', _sample_interval, 0)) AS with_ads
      FROM ${DATASET} WHERE ${where(o.board, w, ` AND ${COL.prefix} != ''${NOT_CRAWLER}`)}
     GROUP BY prefix, asn, org ORDER BY ${list === 'sent' ? 'sent' : 'n'} DESC LIMIT 300`);
  const min = offenderMin(w);
  const candidates = rows.filter((r) =>
    list === 'offender'
      ? num(r.n) >= min
      // Looks automated: no tracked visit with a referer, and almost no real-user pages (account, login, apply ...).
      : num(r.sent) >= SENT_MIN_REQUESTS && !num(r.utm_ref) && num(r.real_user) * 20 < num(r.n),
  );
  const top = await topOf(a, o.board, w, COL.prefix, COL.country, candidates.map((r) => String(r.prefix)));
  return candidates
    .map((r) => ({ ...r, country: top.get(String(r.prefix)) ?? '' }))
    .map((r): Suspect => ({
      key: String(r.prefix), prefix: String(r.prefix), asn: String(r.asn), org: String(r.org), country: num(r.countries) > 1 ? `${r.country} +${num(r.countries) - 1}` : String(r.country),
      requests: num(r.n), withAds: num(r.with_ads), sent: num(r.sent), uncached: num(r.uncached), ips: num(r.ips), uas: num(r.uas), countries: num(r.countries),
      hints: hints(o, { country: String(r.country) }),
    }))
    .filter((s) => !hidden(o.rules, s));
}

/** One exact UA from many IPs (residential proxy pools): ≥ 100 job pages from ≥ 20 IPs in the window. */
export async function suspectsByUa(a: CfAccess, o: AnalyzerOptions, w: Window): Promise<Suspect[]> {
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.ua} AS ua, sum(_sample_interval) AS n, count(DISTINCT ${COL.ip}) AS ips, count(DISTINCT ${COL.asn}) AS asns,
           count(DISTINCT ${COL.country}) AS countries,
           sum(if(${COL.pageType} IN (${inList(REAL_USER_TYPES)}), _sample_interval, 0)) AS real_user,
           sum(if(${COL.ads} = 'ads', _sample_interval, 0)) AS with_ads
      FROM ${DATASET} WHERE ${where(o.board, w, ` AND ${COL.pageType} IN ('job', 'expired') AND ${COL.crawler} = ''`)}
     GROUP BY ua ORDER BY n DESC LIMIT 200`);
  const candidates = rows.filter((r) => num(r.n) >= 100 && num(r.ips) >= 20 && num(r.real_user) * 10 < num(r.n));
  const top = await topOf(a, o.board, w, COL.ua, COL.country, candidates.map((r) => String(r.ua)));
  return candidates
    .map((r) => ({ ...r, country: top.get(String(r.ua)) ?? '' }))
    .map((r): Suspect => ({
      key: String(r.ua), ua: String(r.ua), asn: `${num(r.asns)} ASNs`, org: '', country: num(r.countries) > 1 ? `${r.country} +${num(r.countries) - 1}` : String(r.country),
      requests: num(r.n), withAds: num(r.with_ads), ips: num(r.ips), countries: num(r.countries),
      hints: hints(o, { country: String(r.country), ua: String(r.ua) }),
    }))
    .filter((s) => !hidden(o.rules, s));
}

/**
 * The most frequent value of column `val` (a UA, a country) per key among `keys`.
 * Analytics Engine SQL has no min()/any() on strings, hence a grouped query.
 */
async function topOf(a: CfAccess, board: string, w: Window, col: string, val: string, keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!keys.length) return out;
  const rows = await aeQuery<Row>(a, `
    SELECT ${col} AS k, ${val} AS v, sum(_sample_interval) AS n FROM ${DATASET}
     WHERE ${where(board, w, ` AND ${col} IN (${inList(keys.slice(0, 200))})`)} GROUP BY k, v ORDER BY n DESC LIMIT 2000`);
  for (const r of rows) if (!out.has(String(r.k))) out.set(String(r.k), String(r.v));
  return out;
}

/** Crawl stats of job pages per search crawler (JBP §8.2): status mix and the job ids seen (for age buckets). */
/** Rows jobCrawls asks for at most; a result this long may be cut short. */
export const JOB_CRAWL_LIMIT = 20000;

export async function jobCrawls(a: CfAccess, board: string, w: Window, bots = ['Googlebot', 'Bingbot']) {
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.crawler} AS bot, ${COL.path} AS path, ${COL.status} AS status, sum(_sample_interval) AS n FROM ${DATASET}
     WHERE ${where(board, w, ` AND ${COL.pageType} IN ('job', 'expired') AND ${COL.crawler} IN (${inList(bots)}) AND ${COL.verifiedBotCategory} != ''`)}
     GROUP BY bot, path, status LIMIT ${JOB_CRAWL_LIMIT}`);
  return rows.map((r) => ({ bot: String(r.bot), path: String(r.path), status: num(r.status), n: num(r.n) }));
}

/** Rows for a drill-down: one IP, prefix, ASN or exact UA, newest first. */
export async function drillDown(a: CfAccess, board: string, by: 'ip' | 'prefix' | 'asn' | 'ua', value: string, w: Window, limit = 200) {
  const col = { ip: COL.ip, prefix: COL.prefix, asn: COL.asn, ua: COL.ua }[by];
  return aeQuery<Row>(a, `
    SELECT timestamp, ${COL.ip} AS ip, ${COL.country} AS country, ${COL.method} AS method, ${COL.path} AS path, ${COL.status} AS status,
           ${COL.refererHost} AS referer, ${COL.utmSource} AS utm, ${COL.ua} AS ua, ${COL.crawler} AS crawler,
           ${COL.ads} AS ads, ${COL.adReason} AS reason, ${COL.cache} AS cache
      FROM ${DATASET} WHERE ${where(board, w, ` AND ${col} = ${sqlString(value)}`)}
     ORDER BY timestamp DESC LIMIT ${Math.min(500, Math.max(1, limit))}`);
}

/** Ad decisions by reason (JBP §7.1: every decision is logged with its reason). */
export async function adReasons(a: CfAccess, board: string, w: Window) {
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.ads} AS ads, ${COL.adReason} AS reason, sum(_sample_interval) AS n FROM ${DATASET}
     WHERE ${where(board, w, ` AND ${COL.ads} != ''`)} GROUP BY ads, reason ORDER BY n DESC LIMIT 50`);
  return rows.map((r) => ({ ads: String(r.ads), reason: String(r.reason), n: num(r.n) }));
}

/** Cache results and Worker time per page type (DEV_PLAN.md A5: hit ratio, CPU per request). */
export async function cacheStats(a: CfAccess, board: string, w: Window) {
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.pageType} AS type, ${COL.cache} AS cache, sum(_sample_interval) AS n, sum(_sample_interval * ${COL.ms}) AS ms FROM ${DATASET}
     WHERE ${where(board, w)} GROUP BY type, cache ORDER BY n DESC LIMIT 200`);
  return rows.map((r) => ({ type: String(r.type), cache: String(r.cache), n: num(r.n), avgMs: num(r.n) ? num(r.ms) / num(r.n) : 0 }));
}

// --- Bots tab (ADMIN_FIXES_PLAN.md §6.2) ------------------------------------------------------

export interface Share {
  value: string;
  n: number;
}

/** One row of the Bots tab's subnet tables: a /24 or /64 with its mix of countries and UAs. */
export interface BotSubnet {
  key: string;
  asn: string;
  org: string;
  requests: number;
  ips: number;
  withAds: number;
  /** Requests sent the GA and ad guard. */
  sent: number;
  /** Requests rendered by the Worker (cache miss or bypass). */
  uncached: number;
  /** Most frequent first. */
  countries: Share[];
  /** Most frequent first, at most 20; `uaCount` is the number of distinct UAs. */
  uas: Share[];
  uaCount: number;
}

/** One of the two subnet lists (suspectsByPrefix), with the subnets' country and UA shares. */
export async function botSubnets(a: CfAccess, o: AnalyzerOptions, w: Window, list: BotList, limit = 50): Promise<BotSubnet[]> {
  const prefixes = (await suspectsByPrefix(a, o, w, list)).slice(0, limit);
  const keys = prefixes.map((p) => p.key);
  const [countries, uas] = await Promise.all([shares(a, o.board, w, COL.prefix, COL.country, keys), shares(a, o.board, w, COL.prefix, COL.ua, keys)]);
  return prefixes.map((p) => ({
    key: p.key, asn: p.asn, org: p.org, requests: p.requests, ips: p.ips ?? 0, withAds: p.withAds, sent: p.sent ?? 0, uncached: p.uncached ?? 0,
    countries: countries.get(p.key) ?? [], uas: (uas.get(p.key) ?? []).slice(0, 20), uaCount: p.uas ?? 0,
  }));
}

/** One network (ASN) of the Bots tab: a large offender, its requests without the named and verified crawlers. */
export interface AsnGroup {
  asn: string;
  /** The organisation name seen most often for the ASN (Cloudflare reports several for some). */
  org: string;
  requests: number;
  ips: number;
  /** Distinct user agents; `uas` lists the most frequent ones. */
  uaCount: number;
  /** Requests per country, most frequent first (the Country column and its popover). */
  countries: Share[];
  /** Requests with a bot user agent of no known crawler ("Other bots"). */
  unverified: number;
  withAds: number;
  /** Requests sent the GA and ad guard. */
  sent: number;
  /** Requests rendered by the Worker (cache miss or bypass). */
  uncached: number;
  uas: Share[];
}

/**
 * Networks above the offender threshold in a window, whatever they got. Requests of named and verified crawlers
 * (Googlebot, Bingbot, Applebot, the OpenAI bots ...) are left out, so a network is judged by the rest of its traffic.
 * One row per ASN, whatever names it is reported under.
 */
export async function asnGroups(a: CfAccess, o: AnalyzerOptions, w: Window, limit = 30): Promise<AsnGroup[]> {
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.asn} AS asn, sum(_sample_interval) AS n,
           count(DISTINCT ${COL.ip}) AS ips, count(DISTINCT ${COL.ua}) AS uas,
           sum(if(${COL.crawler} != '', _sample_interval, 0)) AS unverified,
           sum(if(${SENT}, _sample_interval, 0)) AS sent,
           sum(if(${UNCACHED}, _sample_interval, 0)) AS uncached,
           sum(if(${COL.ads} = 'ads', _sample_interval, 0)) AS with_ads
      FROM ${DATASET} WHERE ${where(o.board, w, ` AND ${COL.asn} != ''${NOT_CRAWLER}`)}
     GROUP BY asn ORDER BY n DESC LIMIT 300`);
  const min = offenderMin(w);
  const candidates = rows
    .filter((r) => num(r.n) >= min)
    .filter((r) => !hidden(o.rules, { asn: String(r.asn) }))
    .slice(0, limit);
  const keys = candidates.map((r) => String(r.asn));
  const [orgs, uas, countries] = await Promise.all([
    shares(a, o.board, w, COL.asn, COL.asOrg, keys, NOT_CRAWLER),
    shares(a, o.board, w, COL.asn, COL.ua, keys, NOT_CRAWLER),
    shares(a, o.board, w, COL.asn, COL.country, keys, NOT_CRAWLER),
  ]);
  return candidates.map((r) => ({
    asn: String(r.asn), org: orgs.get(String(r.asn))?.[0]?.value ?? '', requests: num(r.n), ips: num(r.ips), uaCount: num(r.uas), countries: countries.get(String(r.asn)) ?? [],
    unverified: num(r.unverified), withAds: num(r.with_ads), sent: num(r.sent), uncached: num(r.uncached), uas: (uas.get(String(r.asn)) ?? []).slice(0, 20),
  }));
}

/** Every value of `val` per key among `keys`, with its request count, most frequent first. */
async function shares(a: CfAccess, board: string, w: Window, col: string, val: string, keys: string[], extra = ''): Promise<Map<string, Share[]>> {
  const out = new Map<string, Share[]>();
  if (!keys.length) return out;
  const rows = await aeQuery<Row>(a, `
    SELECT ${col} AS k, ${val} AS v, sum(_sample_interval) AS n FROM ${DATASET}
     WHERE ${where(board, w, ` AND ${col} IN (${inList(keys.slice(0, 200))})${extra}`)} GROUP BY k, v ORDER BY n DESC LIMIT 10000`);
  for (const r of rows) {
    const list = out.get(String(r.k)) ?? [];
    list.push({ value: String(r.v), n: num(r.n) });
    out.set(String(r.k), list);
  }
  return out;
}

/** First and last request of each prefix since yesterday 00:00 UTC (the 6-hour cards: new today, recurring, active now). */
export async function seenTimes(a: CfAccess, board: string, keys: string[]): Promise<Map<string, { first: string; last: string }>> {
  const out = new Map<string, { first: string; last: string }>();
  if (!keys.length) return out;
  const w = { label: '', from: ts(day(-1)), to: ts(new Date(Date.now() + 60_000)) };
  const rows = await aeQuery<Row>(a, `
    SELECT ${COL.prefix} AS k, min(timestamp) AS first, max(timestamp) AS last FROM ${DATASET}
     WHERE ${where(board, w, ` AND ${COL.prefix} IN (${inList(keys.slice(0, 200))})`)} GROUP BY k LIMIT 500`);
  for (const r of rows) out.set(String(r.k), { first: String(r.first), last: String(r.last) });
  return out;
}

/** All requests the Worker recorded for the board in the window (the "Worker Requests" card). */
export async function totalRequests(a: CfAccess, board: string, w: Window): Promise<number> {
  const rows = await aeQuery<Row>(a, `SELECT sum(_sample_interval) AS n FROM ${DATASET} WHERE ${where(board, w)}`);
  return num(rows[0]?.n);
}
