/**
 * Purges cached pages by tag after an import, expiry or edit. Pages are in the Cache API (lib/edge/cache.ts)
 * with `Cache-Tag: <board>:<tag>`; they are purged through the zone's purge-by-tag API (CF_PURGE_TOKEN with
 * Zone > Cache Purge + Zone > Read). The zone is looked up from the domain once and kept in traffic_state.
 */
import { zoneId, zoneOf } from "@telecommut/traffic/ae.ts";

import { bindings, readEnv } from "@/lib/env";
import { boardTag } from "@/lib/edge/cache";
import { clearCountCache } from "@/lib/count-cache";
import { BOARD, DOMAIN } from "@/lib/site";

const TAGS_PER_CALL = 100; // Cloudflare's limit per purge call (it was 30)

async function zonePurge(body: { tags: string[] }): Promise<{ ok: boolean; error?: string }> {
  const token = readEnv("CF_PURGE_TOKEN") ?? readEnv("CF_WAF_TOKEN");
  if (!token) return { ok: false, error: "purge not configured (CF_PURGE_TOKEN)" };
  let zone = readEnv("CF_ZONE_ID");
  if (!zone) {
    try {
      zone = await zoneId(token, zoneOf(DOMAIN), bindings().DB);
    } catch (err) {
      return { ok: false, error: `purge: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}/purge_cache`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.ok ? { ok: true } : { ok: false, error: `purge: HTTP ${res.status} ${(await res.text()).slice(0, 200)}` };
}

/** Purges cached pages of this board by tag (the tags in lib/cache-profile.ts, plus `all`). */
export async function purgeTags(tagList: string[]): Promise<{ purged: number; error?: string }> {
  if (tagList.length === 0) return { purged: 0 };
  // The job lists change: their counts too. Emptied before the pages are purged, so the next copies count afresh (lib/count-cache.ts).
  if (tagList.some((t) => t === "home" || t === "jobs" || t === "all")) await clearCountCache();
  const tags = [...new Set(tagList)].map((t) => boardTag(BOARD, t));
  const errors: string[] = [];
  for (let i = 0; i < tags.length; i += TAGS_PER_CALL) {
    const result = await zonePurge({ tags: tags.slice(i, i + TAGS_PER_CALL) }).catch((err) => ({ ok: false, error: String(err) }));
    if (!result.ok && result.error) errors.push(result.error);
  }
  return errors.length ? { purged: 0, error: [...new Set(errors)].join("; ") } : { purged: tags.length };
}

/** After jobs change (approved, edited, removed, renewed): the home page, the listings and those job pages. Never throws. */
export async function purgeJobPages(jobIds: number[] = []): Promise<void> {
  try {
    const result = await purgeTags(["home", "jobs", ...jobIds.map((id) => `job-${id}`)]);
    if (result.error) console.error(result.error);
  } catch (err) {
    console.error("purge failed", err);
  }
}
