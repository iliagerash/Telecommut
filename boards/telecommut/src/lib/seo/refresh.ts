/**
 * Refreshes seo_pages: keeps one row per tracked page (home, job list, categories,
 * newest jobs) and asks Google's URL Inspection API about the rows
 * checked longest ago (never-checked first). Run nightly by the "29 2 * * *"
 * cron trigger (worker.ts) and on demand by "Check now" on /admin/seo. Bing is not asked (its API throttles hard): its last crawl
 * is stamped by the Worker on verified Bingbot visits (seo_pages.bing_crawled_at, lib/edge/crawl-stamps.ts).
 */
import { bindings, readEnv } from '@/lib/env';
import { googleInspect, type GoogleStatus } from '@/lib/seo/engines';
import { liveUrl, seoHubs, type Hub } from '@/lib/seo/hubs';

export const seoEnv = () => ({ DB: bindings().DB, GOOGLE_SERVICE_JSON: readEnv('GOOGLE_SERVICE_JSON') });

/**
 * Per nightly run: enough for every tracked page of a board (a few hundred). Google
 * allows 2,000 inspections a day per property; 900 stays under a Worker
 * invocation's 1,000 subrequests (D1 writes go in batches).
 */
export const PER_RUN = { google: 900 };

export interface SeoRow {
  path: string;
  google_state: string | null;
  google_verdict: string | null;
  google_crawled_at: string | null;
  google_link: string | null;
  google_checked_at: string | null;
  google_error: string | null;
  /** Bing's last visit, stamped by the Worker (lib/edge/crawl-stamps.ts). */
  bing_crawled_at: string | null;
}

const iso = () => `${new Date().toISOString().slice(0, 19)}Z`;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** Adds rows for new hubs and drops rows of pages that are no longer hubs. */
async function syncRows(db: D1Database, hubs: Hub[]) {
  const want = new Set(hubs.map((h) => h.path));
  const { results } = await db.prepare('SELECT path FROM seo_pages').all<{ path: string }>();
  const have = new Set(results.map((r) => r.path));
  const stmts = [
    ...hubs.filter((h) => !have.has(h.path)).map((h) => db.prepare('INSERT OR IGNORE INTO seo_pages (path) VALUES (?)').bind(h.path)),
    ...[...have].filter((p) => !want.has(p)).map((p) => db.prepare('DELETE FROM seo_pages WHERE path = ?').bind(p)),
  ];
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

/** Runs `fn` over `items` with at most `n` at a time. */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/** A page's row after Google's answer, and after a failed check. */
const saveStatus = (db: D1Database, path: string, g: GoogleStatus) =>
  db.prepare('UPDATE seo_pages SET google_state = ?, google_verdict = ?, google_crawled_at = ?, google_link = ?, google_checked_at = ?, google_error = NULL WHERE path = ?')
    .bind(g.state, g.verdict, g.crawledAt, g.link, iso(), path);
const saveError = (db: D1Database, path: string, error: string) =>
  db.prepare('UPDATE seo_pages SET google_checked_at = ?, google_error = ? WHERE path = ?').bind(iso(), error, path);

/**
 * Checks one hub page now, saves the answer like the nightly run and returns Google's link to the page in Search Console:
 * the Google link of a page not checked yet on /admin/seo.
 */
export async function checkPage(path: string): Promise<string> {
  const e = seoEnv();
  if (!e.GOOGLE_SERVICE_JSON) throw new Error('GOOGLE_SERVICE_JSON not set');
  if (!(await seoHubs()).some((h) => h.path === path)) throw new Error('Not a hub page');
  await e.DB.prepare('INSERT OR IGNORE INTO seo_pages (path) VALUES (?)').bind(path).run();
  try {
    const g = await googleInspect(e.GOOGLE_SERVICE_JSON, liveUrl(path));
    await saveStatus(e.DB, path, g).run();
    if (!g.link) throw new Error('Google returned no link');
    return g.link;
  } catch (err) {
    await saveError(e.DB, path, msg(err)).run();
    throw err;
  }
}

export async function refreshSeo(limit = PER_RUN): Promise<Record<string, unknown>> {
  const e = seoEnv();
  if (!e.GOOGLE_SERVICE_JSON) return { skipped: 'GOOGLE_SERVICE_JSON not set' };
  const db = e.DB;
  const hubs = await seoHubs();
  await syncRows(db, hubs);
  const out: Record<string, unknown> = { hubs: hubs.length };

  const oldest = async (col: 'google_checked_at', n: number) =>
    (await db.prepare(`SELECT path FROM seo_pages ORDER BY ${col} IS NOT NULL, ${col} LIMIT ?`).bind(n).all<{ path: string }>()).results.map((r) => r.path);

  /**
   * Checks `paths` with `check`, which returns the row's UPDATE; `fail` gives the
   * UPDATE for an error. Writes go to D1 in batches of 50. Stops
   * after 3 failures in a row (a bad key or quota): the remaining rows keep their
   * place at the front of the queue.
   */
  async function run(paths: string[], concurrency: number, check: (path: string) => Promise<D1PreparedStatement>, fail: (path: string, error: string) => D1PreparedStatement) {
    const writes: D1PreparedStatement[] = [];
    const flush = async () => {
      if (writes.length) await db.batch(writes.splice(0));
    };
    let ok = 0;
    let failed = 0;
    let streak = 0;
    let lastError = '';
    let stopped = false;
    await pool(paths, concurrency, async (path) => {
      if (stopped) return;
      try {
        writes.push(await check(path));
        ok++;
        streak = 0;
      } catch (err) {
        lastError = msg(err);
        writes.push(fail(path, lastError));
        failed++;
        if (++streak >= 3) stopped = true;
      }
      if (writes.length >= 50) await flush();
    });
    await flush();
    return { ok, failed, ...(stopped ? { stopped: 'after 3 failures in a row' } : {}), ...(lastError ? { lastError } : {}) };
  }

  if (e.GOOGLE_SERVICE_JSON && limit.google > 0) {
    out.google = await run(
      await oldest('google_checked_at', limit.google),
      5,
      async (path) => {
        return saveStatus(db, path, await googleInspect(e.GOOGLE_SERVICE_JSON!, liveUrl(path)));
      },
      (path, error) => saveError(db, path, error),
    );
  }

  await db.prepare("INSERT INTO traffic_state (key, value, updated_at) VALUES ('seo_last_run', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(JSON.stringify(out), iso()).run();
  return out;
}
