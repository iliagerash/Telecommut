/**
 * POST /internal/import (ops/import.mjs): inserts parser jobs. Body {"jobs":[{…}]}, up to 100 a call; answers one result
 * per job: {"status":"inserted","id"} or {"status":"duplicate"} (same category, position and company already live).
 * Bearer INTERNAL_API_TOKEN. Category mapping and the parser's column handling are the script's.
 */
import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";

import { getDb } from "@/db";
import { jobs } from "@/db/schema";
import { markRun } from "@/lib/admin/data";
import { authorize, json } from "@/lib/internal";
import { purgeJobPages } from "@/lib/purge";
import { sanitizeHtml } from "@/lib/sanitize";

export const prerender = false;

interface ImportJob {
  url?: string;
  category_id: number;
  country_id: number;
  position: string;
  company_name: string;
  company_logo?: string;
  description: string;
  salary_min?: number;
  salary_max?: number;
  salary_period?: string;
  currency: string;
  contract_code?: string;
  expires?: string | null;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const POST: APIRoute = async ({ request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { jobs?: ImportJob[] } | null;
  if (!body || !Array.isArray(body.jobs) || body.jobs.length === 0 || body.jobs.length > 100) return json(400, { error: "jobs: 1 to 100 expected" });

  const db = getDb();
  const now = new Date();
  const results: Array<{ status: "inserted" | "duplicate" | "invalid"; id?: number }> = [];
  const inserted: number[] = [];
  for (const job of body.jobs) {
    const position = text(job.position, 255);
    const company = text(job.company_name, 255);
    const description = await sanitizeHtml(String(job.description ?? ""));
    if (!position || !company || !description || !job.category_id || !job.country_id) {
      results.push({ status: "invalid" });
      continue;
    }
    const [existing] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.categoryId, Number(job.category_id)), eq(jobs.position, position), eq(jobs.companyName, company)))
      .limit(1);
    if (existing) {
      results.push({ status: "duplicate", id: existing.id });
      continue;
    }
    const expires = job.expires ? new Date(job.expires) : null;
    const [row] = await db
      .insert(jobs)
      .values({
        userId: 1,
        url: text(job.url, 2000),
        categoryId: Number(job.category_id),
        countryId: Number(job.country_id),
        position,
        companyName: company,
        companyLogo: text(job.company_logo, 255),
        description,
        salaryMin: num(job.salary_min),
        salaryMax: num(job.salary_max),
        salaryPeriod: text(job.salary_period, 20),
        currency: text(job.currency, 3).toUpperCase() || "USD",
        contractCode: text(job.contract_code, 40) || "full_time",
        countryGroups: "0",
        applyText: "",
        skills: "",
        published: now,
        expires: expires && !Number.isNaN(expires.getTime()) ? expires : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: jobs.id });
    if (row) {
      inserted.push(row.id);
      results.push({ status: "inserted", id: row.id });
    }
  }
  if (inserted.length) await purgeJobPages(inserted);
  await markRun("import", { inserted: inserted.length, received: body.jobs.length });
  return json(200, { results });
};
