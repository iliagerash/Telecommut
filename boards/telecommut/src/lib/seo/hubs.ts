/**
 * The pages /admin/seo watches: the home page, the job list, every category page above the sitemap threshold, and the newest
 * job pages. Their search status comes from Google's URL Inspection API (nightly), Bing's last crawl from our request log.
 */
import { and, desc, eq, gt, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { categories, jobs } from "@/db/schema";
import { DOMAIN } from "@/lib/site";

/** The Search Console property (a URL-prefix property; add the service account as a user of it). */
export const liveSite = () => `https://${DOMAIN}/`;
export const liveBingSite = () => `https://${DOMAIN}/`;
export const liveUrl = (path: string) => `https://${DOMAIN}${path}`;

export type HubKind = "home" | "listing" | "category" | "job";

export interface Hub {
  path: string;
  kind: HubKind;
  title: string;
  n?: number;
}

/** What /admin/seo tracks, in its order. */
export const SEO_KINDS: { kind: HubKind; label: string }[] = [
  { kind: "home", label: "Home" },
  { kind: "listing", label: "Job List" },
  { kind: "category", label: "Categories" },
  { kind: "job", label: "Newest Jobs" },
];

const CATEGORY_MIN_JOBS = 20;
const NEWEST_JOBS = 40;

export async function seoHubs(): Promise<Hub[]> {
  const db = getDb();
  const [cats, newest] = await Promise.all([
    db
      .select({ slug: categories.slug, title: categories.title, n: sql<number>`count(${jobs.id})` })
      .from(categories)
      .innerJoin(jobs, and(eq(jobs.categoryId, categories.id), eq(jobs.status, 1)))
      .groupBy(categories.id)
      .having(sql`count(${jobs.id}) > ${CATEGORY_MIN_JOBS}`)
      .orderBy(categories.title),
    db
      .select({ id: jobs.id, position: jobs.position, company: jobs.companyName })
      .from(jobs)
      .where(and(eq(jobs.status, 1), gt(jobs.expires, new Date())))
      .orderBy(desc(jobs.id))
      .limit(NEWEST_JOBS),
  ]);
  return [
    { path: "/", kind: "home", title: "Home" },
    { path: "/jobs", kind: "listing", title: "All jobs" },
    ...cats.filter((c) => c.slug).map((c) => ({ path: `/categories/${encodeURIComponent(c.slug!)}`, kind: "category" as const, title: c.title, n: c.n })),
    ...newest.map((j) => ({ path: `/jobs/${j.id}`, kind: "job" as const, title: `${j.position} · ${j.company}` })),
  ];
}
