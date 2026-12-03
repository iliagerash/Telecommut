/**
 * Board glue for packages/traffic: the gate config plus the board's own rules in D1
 * (traffic_rules, traffic_state), cached in memory for about 60 s, so a rule added in /admin is
 * live within a minute (JBP §7.2).
 */
import { zoneOf } from "@telecommut/traffic/ae.ts";
import type { GateConfig, TrafficRule } from "@telecommut/traffic/gate.ts";

import { DOMAIN, MARKET } from "@/lib/site";

const TTL_MS = 60_000;
let cached: { at: number; value: { rules: TrafficRule[]; chromeStable: number | null } } | null = null;

export async function boardRules(db: D1Database): Promise<{ rules: TrafficRule[]; chromeStable: number | null }> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  const now = `${new Date().toISOString().slice(0, 19)}Z`;
  try {
    const [rules, state] = await db.batch([
      db.prepare("SELECT kind, value, action FROM traffic_rules WHERE expires_at IS NULL OR expires_at > ?").bind(now),
      db.prepare("SELECT value FROM traffic_state WHERE key = 'chrome_stable'"),
    ]);
    const chrome = Number((state.results[0] as { value?: string } | undefined)?.value);
    cached = {
      at: Date.now(),
      value: { rules: rules.results as unknown as TrafficRule[], chromeStable: Number.isInteger(chrome) && chrome > 0 ? chrome : null },
    };
  } catch (err) {
    // A migration not applied yet, or D1 trouble: run on the defaults (and keep the old rules if we had some).
    console.error("traffic rules unavailable", err);
    cached = { at: Date.now(), value: cached?.value ?? { rules: [], chromeStable: null } };
  }
  return cached.value;
}

/** Forget the cached rules (after an admin edit in this isolate). */
export const invalidateRules = () => void (cached = null);

export function gateConfig(rules: TrafficRule[], chromeStable: number | null, envChrome?: string): GateConfig {
  const override = Number(envChrome);
  return {
    boardCountry: MARKET,
    internalHosts: [zoneOf(DOMAIN)],
    denyUserAgents: [],
    denyAsns: [],
    allowAsns: [],
    targetCountries: [],
    chromeStable: Number.isInteger(override) && override > 0 ? override : chromeStable,
    rules,
  };
}
