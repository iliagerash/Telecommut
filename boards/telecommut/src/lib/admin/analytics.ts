/**
 * Analytics Engine for /admin (PLAN.md §13.2, §13.5), scoped to this board.
 * Datasets: telecommut_apply_clicks (index1 = market code; blob1 job id, blob2
 * category, blob3 city, blob4 referrer class, blob5 wall | apply | bot, blob6
 * ASN, blob7 AS org), and telecommut_traffic (index1 = board name; one row per
 * request, packages/traffic/src/record.ts).
 * Rows are sampled under load: always sum `_sample_interval`, never count rows.
 */
import { env } from 'cloudflare:workers';
import { aeQuery, type CfAccess } from '@telecommut/traffic/ae.ts';
import { DATASET } from '@telecommut/traffic/analyzer.ts';
import { COL, sqlString } from '@telecommut/traffic/record.ts';
import { country } from '@/lib/site';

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

/**
 * Requests per crawler and UTC day, from the Worker's own request rows in Analytics Engine (cache hits included): `days` UTC days,
 * today included (1 = today so far). Read when the Crawlers tab loads, one query; it replaced the crawler_daily rollup into D1
 * (D1_OPTIMIZATION_PLAN.md step 8 item 3). Analytics Engine keeps 3 months.
 */
export async function crawlerStats(days: number, host?: string): Promise<{ day: string; crawler: string; category: string; requests: number }[]> {
  const access = cfAccess();
  if (!access) return [];
  const since = new Date(Date.now() - (Math.max(1, Math.min(90, days)) - 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = await aeQuery<Record<string, string | number>>(access, `
    SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, ${COL.crawler} AS crawler, ${COL.verifiedBotCategory} AS category,
           sum(_sample_interval) AS n
      FROM ${DATASET}
     WHERE ${COL.board} = ${sqlString(country.board)}${host ? ` AND ${COL.host} = ${sqlString(host)}` : ''}
       AND timestamp >= toDateTime('${since} 00:00:00') AND ${COL.crawler} != ''
     GROUP BY day, crawler, category`);
  return rows
    .map((r) => ({ day: String(r.day).slice(0, 10), crawler: String(r.crawler), category: String(r.category ?? ''), requests: Number(r.n ?? 0) }))
    .sort((a, b) => a.day.localeCompare(b.day));
}
