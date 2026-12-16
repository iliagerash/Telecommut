/**
 * Crawl stamps (D1_OPTIMIZATION_PLAN.md step 8 item 3), written by the Worker for verified Googlebot and Bingbot requests only:
 *   - a job page (/jobs/<id>): its first Google and first Bing visit, in Laravel's columns (jobs.google_crawled and google_crawled_at,
 *     bing_crawled and bing_crawled_at, Unix seconds); at most two writes per job in its life;
 *   - any other page: Bing's last visit to a hub page (seo_pages.bing_crawled_at; only the hub pages have a row), at most once a day.
 * They replace the page_crawls rollup the admin SEO page read. A stamp that would change nothing writes nothing.
 */

const isoSec = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

export async function stampCrawl(db: D1Database, bot: "Googlebot" | "Bingbot", path: string, now = Date.now()): Promise<void> {
  const job = /^\/jobs\/(\d+)\/?$/.exec(path);
  if (job) {
    const [flag, at] = bot === "Googlebot" ? ["google_crawled", "google_crawled_at"] : ["bing_crawled", "bing_crawled_at"];
    await db.prepare(`UPDATE jobs SET ${flag} = 1, ${at} = ? WHERE id = ? AND ${flag} = 0`).bind(Math.floor(now / 1000), Number(job[1])).run();
  } else if (bot === "Bingbot") {
    await db
      .prepare("UPDATE seo_pages SET bing_crawled_at = ? WHERE path = ? AND (bing_crawled_at IS NULL OR bing_crawled_at < ?)")
      .bind(isoSec(now), path, isoSec(now - 86_400_000))
      .run();
  }
}
