/**
 * Analytics Engine for /admin (PLAN.md §13.2, §13.5), scoped to this board.
 * Datasets: telecommut_apply_clicks (index1 = market code; blob1 job id, blob2
 * category, blob3 city, blob4 referrer class, blob5 wall | apply | bot, blob6
 * ASN, blob7 AS org), and telecommut_traffic (index1 = board name; one row per
 * request, packages/traffic/src/record.ts).
 * Rows are sampled under load: always sum `_sample_interval`, never count rows.
 */
import { env } from 'cloudflare:workers';
import type { CfAccess } from '@telecommut/traffic/ae.ts';
import { country } from '@/lib/site';
import { boardHosts } from '@/lib/admin/hosts';

export { DATACENTER } from '@telecommut/traffic/classify.ts';

export function cfAccess(): CfAccess | null {
  const v = env as unknown as { CLOUDFLARE_ACCOUNT_ID?: string; CF_ANALYTICS_TOKEN?: string };
  return v.CLOUDFLARE_ACCOUNT_ID && v.CF_ANALYTICS_TOKEN ? { accountId: v.CLOUDFLARE_ACCOUNT_ID, token: v.CF_ANALYTICS_TOKEN } : null;
}

/** WHERE clause for the apply events (telecommut_apply_clicks) over a period. */
export function clickWhere(days: number): string {
  return `timestamp > NOW() - INTERVAL '${Math.max(1, Math.min(90, Math.floor(days)))}' DAY AND index1 = '${country.code}'`;
}

/** An apply event that wasn't a person. */
export const isBotClick = (kind: unknown, source: unknown) => kind === "bot" || source === "direct";

export async function crawlerStats(db: D1Database, days: number, host = '') {
  // `days` UTC days, today included: 1 = today so far, 2 = yesterday and today. crawler_daily rows are whole days.
  const since = new Date(Date.now() - (Math.max(1, days) - 1) * 86_400_000).toISOString().slice(0, 10);
  // Every host of the board (family D: a rollup row per host), or the one picked.
  const hosts = host ? [host] : boardHosts(country);
  const { results } = await db
    .prepare(`SELECT day, crawler, category, requests, blocked FROM crawler_daily WHERE day >= ? AND host IN (${hosts.map(() => '?').join(',')}) ORDER BY day`)
    .bind(since, ...hosts)
    .all<{ day: string; crawler: string; category: string; requests: number; blocked: number }>();
  return results;
}
