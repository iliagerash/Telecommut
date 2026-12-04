/**
 * The pages /admin/seo watches, as on the other boards: the hub pages only, the home page and every category page above the sitemap
 * threshold (not the job list, which is the search page, and not single jobs: Search Console shows those). Their search status comes
 * from Google's URL Inspection API (nightly), Bing's last crawl from our request log.
 */
import { and, eq, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { categories, jobs } from "@/db/schema";
import { DOMAIN } from "@/lib/site";

/** The Search Console property (a URL-prefix property; add the service account as a user of it). */
export const liveSite = () => `https://${DOMAIN}/`;
export const liveBingSite = () => `https://${DOMAIN}/`;
export const liveUrl = (path: string) => `https://${DOMAIN}${path}`;

export type HubKind = "home" | "category";

export interface Hub {
  path: string;
  kind: HubKind;
  title: string;
  n?: number;
}

/** What /admin/seo tracks, in its order. */
export const SEO_KINDS: { kind: HubKind; label: string }[] = [
  { kind: "home", label: "Home" },
  { kind: "category", label: "Categories" },
];

const CATEGORY_MIN_JOBS = 20;

export async function seoHubs(): Promise<Hub[]> {
  const cats = await getDb()
    .select({ slug: categories.slug, title: categories.title, n: sql<number>`count(${jobs.id})` })
    .from(categories)
    .innerJoin(jobs, and(eq(jobs.categoryId, categories.id), eq(jobs.status, 1)))
    .groupBy(categories.id)
    .having(sql`count(${jobs.id}) > ${CATEGORY_MIN_JOBS}`)
    .orderBy(categories.title);
  return [
    { path: "/", kind: "home", title: "Home" },
    ...cats.filter((c) => c.slug).map((c) => ({ path: `/categories/${encodeURIComponent(c.slug!)}`, kind: "category" as const, title: c.title, n: c.n })),
  ];
}
