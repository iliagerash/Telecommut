/**
 * Which pages the Worker may keep in its page cache, for how long, and under which purge tags
 * (JBP §4.4). Only anonymous GET pages that are identical for everyone; the Worker itself skips
 * visitors with a session cookie. Tags: `home`, `jobs` (every listing), `job-<id>`, `category-<slug>`,
 * `static`; the importer purges `home`, `jobs` and the touched `job-<id>` after a run.
 */
export interface CacheProfile {
  maxAge: number;
  swr: number;
  tags: string[];
}

const HOUR = 3600;

export function cacheProfile(pathname: string): CacheProfile | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { maxAge: HOUR, swr: 24 * HOUR, tags: ["home", "jobs"] };
  if (path === "/jobs") return { maxAge: HOUR, swr: 24 * HOUR, tags: ["jobs"] };
  let match = /^\/jobs\/(\d+)$/.exec(path);
  if (match) return { maxAge: 6 * HOUR, swr: 24 * HOUR, tags: [`job-${match[1]}`] };
  match = /^\/categories\/([^/]+)$/.exec(path);
  if (match) return { maxAge: HOUR, swr: 24 * HOUR, tags: [`category-${match[1]}`, "jobs"] };
  if (["/sitemap.xml", "/sitemap_core.xml", "/categories.xml"].includes(path)) return { maxAge: HOUR, swr: 24 * HOUR, tags: ["jobs"] };
  if (["/help", "/contact", "/privacy-policy", "/terms-and-conditions", "/employer-terms"].includes(path)) {
    return { maxAge: 24 * HOUR, swr: 7 * 24 * HOUR, tags: ["static"] };
  }
  return null;
}

/** Pages that may carry AdSense slots, so the Worker's ad gate runs for them. */
export function mayHaveAds(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === "/" || path === "/jobs" || /^\/(jobs|categories)\/[^/]+$/.test(path);
}
