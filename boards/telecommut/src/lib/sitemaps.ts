/**
 * The one sitemap, /sitemap.xml (as on the other boards): the home page, the job list, the category pages above the threshold,
 * the help page and every live job that is fresh and not about to expire. The old /sitemap_core.xml and /categories.xml redirect to it.
 */
import { and, desc, eq, gt, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { categories, jobs } from "@/db/schema";
import { toAbsoluteUrl } from "@/lib/seo";

const SITEMAP_LIMIT = 50000;
/** A category enters the sitemap above this many live jobs. */
const CATEGORY_MIN_JOBS = 20;

const escapeXml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

type Row = { loc: string; lastmod?: string };

function urlset(rows: Row[]): string {
  const body = rows
    .map((row) => `<url><loc>${escapeXml(row.loc)}</loc>${row.lastmod ? `<lastmod>${escapeXml(row.lastmod)}</lastmod>` : ""}</url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

const iso = (date: Date | number | null | undefined) => {
  const d = typeof date === "number" ? new Date(date * 1000) : date;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined;
};

export async function sitemapXml(): Promise<string> {
  const db = getDb();
  const now = Date.now();
  const [newest, cats, rows] = await Promise.all([
    db.select({ last: sql<number | null>`max(${jobs.createdAt})` }).from(jobs).where(eq(jobs.status, 1)),
    db
      .select({
        slug: categories.slug,
        title: categories.title,
        lastUpdate: sql<number | null>`max(${jobs.updatedAt})`,
        count: sql<number>`count(${jobs.id})`,
      })
      .from(categories)
      .innerJoin(jobs, and(eq(jobs.categoryId, categories.id), eq(jobs.status, 1)))
      .groupBy(categories.id)
      .having(sql`count(${jobs.id}) > ${CATEGORY_MIN_JOBS}`)
      .orderBy(desc(sql`max(${jobs.updatedAt})`)),
    db
      .select({ id: jobs.id, updatedAt: jobs.updatedAt })
      .from(jobs)
      .where(and(eq(jobs.status, 1), gt(jobs.updatedAt, new Date(now - 25 * 86_400_000)), gt(jobs.expires, new Date(now + 5 * 86_400_000))))
      .orderBy(desc(jobs.id))
      .limit(SITEMAP_LIMIT),
  ]);
  const last = iso(newest[0]?.last);
  const entries: Row[] = [
    { loc: toAbsoluteUrl("/"), lastmod: last },
    { loc: toAbsoluteUrl("/jobs"), lastmod: last },
    ...cats.map((c) => {
      const slug = (c.slug ?? "").trim() || c.title.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      return { loc: toAbsoluteUrl(`/categories/${encodeURIComponent(slug)}`), lastmod: iso(c.lastUpdate) };
    }),
    { loc: toAbsoluteUrl("/help") },
    ...rows.map((row) => ({ loc: toAbsoluteUrl(`/jobs/${row.id}`), lastmod: iso(row.updatedAt) })),
  ];
  return urlset(entries);
}
