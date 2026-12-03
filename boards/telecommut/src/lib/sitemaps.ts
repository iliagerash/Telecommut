/** The three sitemaps (same URLs as before: /sitemap.xml jobs, /sitemap_core.xml home, /categories.xml). */
import { and, desc, eq, gt, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { categories, jobs } from "@/db/schema";
import { toAbsoluteUrl } from "@/lib/seo";

const SITEMAP_LIMIT = 50000;
/** A category enters the sitemap above this many live jobs (Laravel-era JOBS_THRESHOLD). */
const CATEGORY_MIN_JOBS = 20;

const escapeXml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

type Row = { loc: string; lastmod?: string };

function urlset(rows: Row[]): string {
  const body = rows
    .map((row) => `<url>\n    <loc>${escapeXml(row.loc)}</loc>${row.lastmod ? `\n    <lastmod>${escapeXml(row.lastmod)}</lastmod>` : ""}\n</url>\n`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}</urlset>\n`;
}

const iso = (date: Date | null | undefined) => (date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined);

export async function jobsSitemap(): Promise<string> {
  const now = Date.now();
  const rows = await getDb()
    .select({ id: jobs.id, updatedAt: jobs.updatedAt })
    .from(jobs)
    .where(and(eq(jobs.status, 1), gt(jobs.updatedAt, new Date(now - 25 * 86_400_000)), gt(jobs.expires, new Date(now + 5 * 86_400_000))))
    .orderBy(desc(jobs.id))
    .limit(SITEMAP_LIMIT);
  return urlset(rows.map((row) => ({ loc: toAbsoluteUrl(`/jobs/${row.id}`), lastmod: iso(row.updatedAt) })));
}

export async function coreSitemap(): Promise<string> {
  const [row] = await getDb().select({ last: sql<number | null>`max(${jobs.createdAt})` }).from(jobs).where(eq(jobs.status, 1));
  return urlset([{ loc: toAbsoluteUrl("/"), lastmod: row?.last ? new Date(row.last * 1000).toISOString() : undefined }]);
}

export async function categoriesSitemap(): Promise<string> {
  const rows = await getDb()
    .select({
      slug: categories.slug,
      title: categories.title,
      lastMod: categories.lastMod,
      lastUpdate: sql<number | null>`max(${jobs.updatedAt})`,
      count: sql<number>`count(${jobs.id})`,
    })
    .from(categories)
    .innerJoin(jobs, and(eq(jobs.categoryId, categories.id), eq(jobs.status, 1)))
    .groupBy(categories.id)
    .having(sql`count(${jobs.id}) > ${CATEGORY_MIN_JOBS}`)
    .orderBy(desc(sql`max(${jobs.updatedAt})`));
  return urlset(
    rows.map((row) => {
      const slug = (row.slug ?? "").trim() || row.title.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      return {
        loc: toAbsoluteUrl(`/categories/${encodeURIComponent(slug)}`),
        lastmod: row.lastMod || (row.lastUpdate ? new Date(row.lastUpdate * 1000).toISOString() : undefined),
      };
    }),
  );
}
