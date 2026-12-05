/**
 * Board glue for the WAF tooling (DEV_PLAN.md A6): the WafContext from this
 * Worker's bindings and secrets. Tokens are Worker secrets: CF_WAF_TOKEN
 * (Zone WAF Edit, plus Zone Read) and CF_LISTS_TOKEN (Account Filter Lists
 * Edit). The zone's WAF database is the WAF binding (ujob-waf, shared by
 * the zone's boards), or the board's own DB for a single-board zone.
 */
import { env } from 'cloudflare:workers';
import { zoneId as lookupZoneId, zoneOf } from '@telecommut/traffic/ae.ts';
import { expire, refreshCloudBots, refreshZoneRules, type WafContext } from '@telecommut/traffic/waf/service.ts';
import { country } from '@/lib/site';

interface WafEnv {
  DB: D1Database;
  WAF?: D1Database;
  CF_WAF_TOKEN?: string;
  CF_LISTS_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  /** Optional override; normally looked up from the board's domain. */
  CF_ZONE_ID?: string;
  CF_LIST_NAME?: string;
}

export const wafEnv = () => env as unknown as WafEnv;

/** Why the WAF tools are off, or null when they can run. */
export function wafMissing(): string | null {
  const e = wafEnv();
  if (!e.CF_WAF_TOKEN) return 'CF_WAF_TOKEN is not set (Zone WAF Edit + Zone Read, as a Worker secret)';
  if (!e.CLOUDFLARE_ACCOUNT_ID) return 'CLOUDFLARE_ACCOUNT_ID is not set';
  return null;
}

export async function wafContext(actor: string): Promise<WafContext> {
  const e = wafEnv();
  const missing = wafMissing();
  if (missing) throw new Error(missing);
  const zone = zoneOf(country.domain);
  return {
    db: e.WAF ?? e.DB,
    zone,
    zoneId: e.CF_ZONE_ID || (await lookupZoneId(e.CF_WAF_TOKEN!, zone, e.DB)),
    accountId: e.CLOUDFLARE_ACCOUNT_ID!,
    wafToken: e.CF_WAF_TOKEN!,
    listsToken: e.CF_LISTS_TOKEN || undefined,
    listName: e.CF_LIST_NAME || 'cloud_bots',
    board: country.board,
    host: country.domain,
    actor,
  };
}

/**
 * The cron's WAF step: revert expired entries, and re-read the $cloud_bots copy
 * when it is over 5 hours old. Every board of the zone runs it; the first one
 * does the work.
 */
export async function expireWafEntries(): Promise<unknown> {
  if (wafMissing()) return 'skipped: WAF tokens not set';
  const ctx = await wafContext('cron');
  const expired = await expire(ctx);
  const list = await refreshCloudBots(ctx, 5 * 3_600_000).catch((err) => `error: ${String(err)}`);
  const rules = await refreshZoneRules(ctx, 5 * 3_600_000).catch((err) => `error: ${String(err)}`);
  return { ...expired, list, rules };
}
