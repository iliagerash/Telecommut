import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "../src/db";
import { categories, jobs } from "../src/db/schema";
import { adsFor } from "../src/lib/ads";
import { cacheProfile } from "../src/lib/cache-profile";

describe("cache profile", () => {
  it("caches public pages with purge tags and leaves private ones out", () => {
    expect(cacheProfile("/")?.tags).toEqual(["home", "jobs"]);
    expect(cacheProfile("/jobs/123")?.tags).toEqual(["job-123"]);
    expect(cacheProfile("/categories/software/")?.tags).toContain("category-software");
    expect(cacheProfile("/sitemap.xml")?.tags).toEqual(["jobs"]);
    expect(cacheProfile("/categories.xml")).toBeNull();
    for (const path of ["/app/jobs/list", "/auth/login", "/admin/jobs", "/resumes", "/api/contact", "/jobs/abc"]) {
      expect(cacheProfile(path)).toBeNull();
    }
  });

  it("shows ad slots only on pages that opt in, and marks them for the ad gate", () => {
    vi.stubEnv("SHOW_ADS", "true");
    const page = () => ({ response: { headers: new Headers() }, locals: {} as App.Locals });

    const list = page();
    expect(adsFor(list, true)).toBe(true);
    expect(list.locals.adsOn).toBe(true);
    expect(list.response.headers.get("x-jl-ads")).toBe("1");

    // an empty list, an error, the sign-in page...: no ads and no mark
    const empty = page();
    expect(adsFor(empty, false)).toBe(false);
    expect(empty.locals.adsOn).toBe(false);
    expect(empty.response.headers.has("x-jl-ads")).toBe(false);

    // the site-wide switch wins
    vi.stubEnv("SHOW_ADS", "false");
    const off = page();
    expect(adsFor(off, true)).toBe(false);
    expect(off.response.headers.has("x-jl-ads")).toBe(false);
  });
});

describe("sitemaps", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("PUBLIC_APP_URL", "https://telecommut.example");
  });

  it("lists live jobs that are fresh and not about to expire", async () => {
    const db = getDb();
    const now = Date.now();
    const base = { userId: 1, categoryId: 1, countryId: 1, companyName: "Acme", description: "x", applyText: "y", createdAt: new Date(now), updatedAt: new Date(now), published: new Date(now) };
    await db.insert(jobs).values([
      { ...base, id: 1, position: "Fresh", status: 1, expires: new Date(now + 20 * 86_400_000) },
      { ...base, id: 2, position: "Expiring", status: 1, expires: new Date(now + 2 * 86_400_000) },
      { ...base, id: 3, position: "Pending", status: 0, expires: new Date(now + 20 * 86_400_000) },
      { ...base, id: 4, position: "Stale", status: 1, expires: new Date(now + 20 * 86_400_000), updatedAt: new Date(now - 40 * 86_400_000) },
    ]);
    const { sitemapXml } = await import("../src/lib/sitemaps");
    const xml = await sitemapXml();
    expect(xml).toContain("https://telecommut.example/jobs/1<");
    expect(xml).not.toMatch(/jobs\/[234]</);
    expect(xml).toContain("<loc>https://telecommut.example/</loc>");
    // the job list is the search page: not in the sitemap
    expect(xml).not.toContain("<loc>https://telecommut.example/jobs</loc>");
  });

  it("lists categories only above the job threshold", async () => {
    const db = getDb();
    const now = new Date();
    await db.insert(categories).values({ id: 7, title: "Big & Co", slug: "big-co", createdAt: now, updatedAt: now });
    const base = { userId: 1, categoryId: 7, countryId: 1, companyName: "A", description: "x", applyText: "y", createdAt: now, updatedAt: now, published: now, status: 1 };
    // D1 allows 100 bound variables per statement: a few rows at a time.
    for (let i = 0; i < 21; i += 1) await db.insert(jobs).values({ ...base, id: 100 + i, position: `J${i}` });
    const { sitemapXml } = await import("../src/lib/sitemaps");
    expect(await sitemapXml()).toContain("/categories/big-co<");
  });
});
