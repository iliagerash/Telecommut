/**
 * Counts cached in D1's count_cache until the job pages are next purged (D1_OPTIMIZATION_PLAN.md steps 2 and 7 item 8): one row read
 * instead of every active job. lib/purge.ts empties the table whenever it purges the home page, the job lists or the whole board
 * (after an import, the expiry and any job change). A cache error (say, the table before its migration) runs the query live.
 */
import { bindings } from "@/lib/env";

/** A cached result larger than this isn't stored (D1 allows 2 MB a row): it runs live. */
const CACHE_MAX_BYTES = 1_000_000;

export async function cached<T>(key: string, run: () => Promise<T>): Promise<T> {
  const db = bindings().DB;
  try {
    const row = await db.prepare("SELECT value FROM count_cache WHERE key = ?").bind(key).first<{ value: string }>();
    if (row) return JSON.parse(row.value) as T;
  } catch (err) {
    console.error("count_cache read failed", err);
    return run();
  }
  const value = await run();
  const json = JSON.stringify(value ?? null);
  if (json.length <= CACHE_MAX_BYTES) {
    await db.prepare("INSERT OR REPLACE INTO count_cache (key, value) VALUES (?, ?)").bind(key, json).run().catch((err) => console.error("count_cache write failed", err));
  }
  return value;
}

/** Empties the cache. Never fails the caller: a missing table just means no cache. */
export async function clearCountCache(): Promise<void> {
  try {
    await bindings().DB.prepare("DELETE FROM count_cache").run();
  } catch (err) {
    console.error("count_cache clear failed", err);
  }
}
