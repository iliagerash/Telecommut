/**
 * What the Worker's `scheduled` handler still needs from the traffic package. The 6-hourly rollups into D1 (page_crawls, crawler_daily,
 * firewall_events) were removed on 2026-12-16 (D1_OPTIMIZATION_PLAN.md step 8): they wrote about 3.8 million rows a day for the Traffic
 * page alone. The Crawlers tab now reads Analytics Engine, the SEO page's Bing visits and the jobs' first crawls are stamped by the
 * Worker, and the WAF's events stay in Cloudflare's Security Events.
 */

/** The current stable Chrome major (Chromium Dash), for the ad gate's browser check. */
export async function fetchChromeStable(): Promise<number | null> {
  const res = await fetch('https://chromiumdash.appspot.com/fetch_releases?channel=Stable&platform=Windows&num=1', { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const body = (await res.json()) as { version?: string }[];
  const major = Number(body[0]?.version?.split('.')[0]);
  return Number.isInteger(major) && major > 50 ? major : null;
}
