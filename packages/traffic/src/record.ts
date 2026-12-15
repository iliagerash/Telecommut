/**
 * One Analytics Engine row per page request (JBP §8.1). A generic request
 * record: nothing board-specific beyond the board name in index1, so the
 * analyzer and a later CloudBotWatch extraction (JBP §8.4) can read any board.
 *
 * AE keeps rows ~3 months. Rows are sampled under load: always sum
 * `_sample_interval`, never count rows.
 */

export interface TrafficRecord {
  board: string;
  ip: string;
  /** /24 or /64 */
  prefix: string;
  asn: number | null;
  asOrg: string;
  country: string;
  ua: string;
  path: string;
  /** home | listing | job | company | search | sitemap | robots | admin | account | other … */
  pageType: string;
  refererHost: string;
  hasReferer: boolean;
  utmSource: string;
  verifiedBotCategory: string;
  /** crawlerName(): "Bingbot", "Other bots", '' for people. */
  crawler: string;
  /** 'ads' | 'none' | '' when the page had no ad slots. */
  ads: string;
  /** The gate's reason ('ok' or why GA/ads were refused); '' for non-HTML. */
  adReason: string;
  /** The GA loader went out with the page: '1' | '0' | '' for non-HTML (BOT_TRAFFIC_PLAN §6). */
  ga: string;
  /** hit | stale | miss | bypass */
  cache: string;
  method: string;
  host: string;
  /** browserTag(): "chrome/131" … */
  browser: string;
  status: number;
  /** Time in the Worker, ms. */
  ms: number;
}

/** Column of each field in the dataset (the order of `blobs` below). */
export const COL = {
  ip: 'blob1',
  prefix: 'blob2',
  asn: 'blob3',
  asOrg: 'blob4',
  country: 'blob5',
  ua: 'blob6',
  path: 'blob7',
  pageType: 'blob8',
  refererHost: 'blob9',
  hasReferer: 'blob10',
  utmSource: 'blob11',
  verifiedBotCategory: 'blob12',
  crawler: 'blob13',
  ads: 'blob14',
  adReason: 'blob15',
  cache: 'blob16',
  method: 'blob17',
  host: 'blob18',
  browser: 'blob19',
  ga: 'blob20',
  status: 'double1',
  ms: 'double2',
  board: 'index1',
} as const;

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

export function toDataPoint(r: TrafficRecord): AnalyticsEngineDataPoint {
  return {
    indexes: [cut(r.board, 96)],
    blobs: [
      r.ip, r.prefix, r.asn ? String(r.asn) : '', cut(r.asOrg, 80), r.country, cut(r.ua, 300), cut(r.path, 200), r.pageType,
      cut(r.refererHost, 80), r.hasReferer ? '1' : '0', cut(r.utmSource, 40), r.verifiedBotCategory, r.crawler, r.ads, r.adReason,
      r.cache, r.method, cut(r.host, 80), r.browser, r.ga,
    ],
    doubles: [r.status, Math.round(r.ms)],
  };
}

/** Escapes a string for an AE SQL literal (single quotes). */
export const sqlString = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
