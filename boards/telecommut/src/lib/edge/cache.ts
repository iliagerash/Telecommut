/**
 * Worker-first page cache (DEV_PLAN.md A5, JBP §4.4 "Option 2"). The Worker
 * runs on every request; public pages come from the Cache API
 * (caches.default) when they can, and are rendered by Astro on a miss.
 * Generic: no board imports (it is copied to the other repos as is).
 *
 * The page side (lib/page.ts cachePublic) marks a response cacheable with
 * internal headers, which never reach the browser:
 *   x-jl-cache: <maxAge>,<swr>   seconds fresh, then seconds served stale while refreshing
 *   x-jl-tags:  a,b,c            purge tags (stored as Cache-Tag, prefixed with the board)
 * Stale-while-revalidate is done here: the Cache API has none. An entry is kept
 * maxAge + swr seconds; after maxAge it is served once more and re-rendered in
 * the background.
 *
 * Page routes never touch cookies, so one copy serves everyone; a response
 * that sets a cookie is never stored (and is logged as a bug).
 */

export const CACHE_HEADER = 'x-jl-cache';
export const TAGS_HEADER = 'x-jl-tags';
const STORED_HEADER = 'x-jl-stored';
const FRESH_HEADER = 'x-jl-fresh';
/** Headers only the Worker uses; removed before a response leaves it. */
export const INTERNAL_HEADERS = [CACHE_HEADER, TAGS_HEADER, STORED_HEADER, FRESH_HEADER, 'x-jl-ads', 'cache-tag'];

/** Query parameters that change a cached page; everything else (utm_*, gclid, fbclid, ref…) is dropped from the key and the render. */
// The job search (position, category, category_id) and the page.
export const KEY_PARAMS = new Set(['page', 'position', 'category', 'category_id']);

export type CacheState = 'hit' | 'stale' | 'miss' | 'bypass';

/** The Workers default cache (the DOM typings in scope don't know `caches.default`). */
export const edgeCache = (): Cache => (caches as unknown as { default: Cache }).default;

/** The URL a public page is cached and rendered under: allowlisted params only, sorted. */
export function normalizedUrl(url: URL): URL {
  const out = new URL(url.origin + url.pathname);
  const params = [...url.searchParams].filter(([k, v]) => KEY_PARAMS.has(k) && v !== '');
  params.sort(([a], [b]) => a.localeCompare(b));
  for (const [k, v] of params) out.searchParams.append(k, v);
  return out;
}

export interface CacheMeta {
  maxAge: number;
  swr: number;
  tags: string[];
}

/** The page's cache intent, or null when it must not be stored. */
export function cacheMeta(response: Response): CacheMeta | null {
  const raw = response.headers.get(CACHE_HEADER);
  if (!raw || ![200, 404, 410].includes(response.status)) return null;
  if (response.headers.has('set-cookie')) {
    console.error('cache: a cacheable page set a cookie; not stored', response.headers.get(CACHE_HEADER));
    return null;
  }
  const [maxAge, swr] = raw.split(',').map(Number);
  if (!Number.isFinite(maxAge) || maxAge <= 0) return null;
  const tags = (response.headers.get(TAGS_HEADER) ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  return { maxAge, swr: Number.isFinite(swr) && swr > 0 ? swr : 0, tags };
}

/** "telecommut:job-12" — every board in a zone shares the zone's purge namespace, so tags carry the board. */
export const boardTag = (board: string, tag: string) => `${board}:${tag}`;

/** Stores a rendered page. The caller passes a clone; the original goes to the visitor. */
export async function store(key: Request, response: Response, meta: CacheMeta, board: string): Promise<void> {
  const headers = new Headers(response.headers);
  headers.delete(CACHE_HEADER);
  headers.delete(TAGS_HEADER);
  headers.set('cache-control', `public, max-age=${meta.maxAge + meta.swr}`);
  headers.set('cache-tag', [boardTag(board, 'all'), ...meta.tags.map((t) => boardTag(board, t))].join(','));
  headers.set(STORED_HEADER, String(Date.now()));
  headers.set(FRESH_HEADER, String(meta.maxAge));
  await edgeCache().put(key, new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
}

/** A cached page and whether it is still fresh. */
export async function lookup(key: Request): Promise<{ response: Response; state: 'hit' | 'stale' } | null> {
  const response = await edgeCache().match(key);
  if (!response) return null;
  const stored = Number(response.headers.get(STORED_HEADER));
  const fresh = Number(response.headers.get(FRESH_HEADER));
  const age = (Date.now() - stored) / 1000;
  return { response, state: Number.isFinite(stored) && Number.isFinite(fresh) && age > fresh ? 'stale' : 'hit' };
}

/** Background refreshes in flight in this isolate, so one stale page is re-rendered once. */
const refreshing = new Set<string>();

export function refreshInBackground(key: Request, render: () => Promise<Response>, board: string, ctx: ExecutionContext): void {
  if (refreshing.has(key.url)) return;
  refreshing.add(key.url);
  ctx.waitUntil(
    (async () => {
      try {
        const fresh = await render();
        const meta = cacheMeta(fresh);
        if (meta) await store(key, fresh, meta, board);
      } catch (err) {
        console.error('cache refresh failed', key.url, err);
      } finally {
        refreshing.delete(key.url);
      }
    })(),
  );
}

/** The response the visitor gets: internal headers removed, short private browser caching for cached HTML. */
export function toClient(response: Response, state: CacheState): Response {
  const out = new Response(response.body, response);
  for (const h of INTERNAL_HEADERS) out.headers.delete(h);
  if (state !== 'bypass' && !out.headers.has('set-cookie')) {
    // The same URL can differ per visitor after the ad gate, so only the browser may keep it, briefly.
    out.headers.set('cache-control', 'private, max-age=60');
  }
  out.headers.set('x-cache', state);
  return out;
}
