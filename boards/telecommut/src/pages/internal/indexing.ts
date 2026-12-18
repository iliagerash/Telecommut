/**
 * /internal/indexing (ops only, INTERNAL_API_TOKEN): the jobs for Google's Indexing API, for ops/google-indexing.mjs
 * (SEO_AIO_PLAN.md step 11, 2.8 item 3; the rules agreed by the owner 2026-12-18), on Telecommut's Laravel schema (epoch seconds,
 * the company on the job, no city: the spread is over companies, countries and categories).
 *
 *   GET  ?limit=200   the day's jobs: [{ id, url }]
 *   POST { ids }      stamps the jobs Google accepted (google_submitted_at), so none is sent twice
 */
import type { APIRoute } from "astro";

import { bindings, requiredEnv } from "@/lib/env";
import { authorize, json } from "@/lib/internal";

export const prerender = false;

const MIN_DAYS_LEFT = 14;
const CANDIDATES = 3000;
const PER_EMPLOYER = 3;
const SHARE_PER_COUNTRY = 0.2;
const SHARE_PER_CATEGORY = 0.3;
const FULL_DESCRIPTION = 1500;

interface Candidate { id: number; company: string; country_id: number; category_id: number; score: number }

export const GET: APIRoute = async ({ request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const limit = Math.min(Math.max(Number(new URL(request.url).searchParams.get("limit")) || 200, 1), 1000);
  const until = Math.floor(Date.now() / 1000) + MIN_DAYS_LEFT * 86_400;
  const { results } = await bindings()
    .DB.prepare(
      `SELECT id, lower(company_name) AS company, country_id, category_id,
              (CASE WHEN salary_min > 0 OR salary_max > 0 THEN 1 ELSE 0 END)
            + (CASE WHEN company_logo <> '' THEN 1 ELSE 0 END)
            + (CASE WHEN length(description) >= ? THEN 1 ELSE 0 END) AS score
         FROM jobs
        WHERE status = 1 AND google_crawled_at IS NULL AND google_submitted_at IS NULL AND (expires IS NULL OR expires > ?)
        ORDER BY published DESC, id DESC LIMIT ?`,
    )
    .bind(FULL_DESCRIPTION, until, CANDIDATES)
    .all<Candidate>();
  // Complete postings first; the query's order (newest first) breaks ties, as sort is stable.
  const ranked = [...results].sort((a, b) => b.score - a.score);
  const count = (m: Map<string | number, number>, k: string | number) => m.get(k) ?? 0;
  const perEmployer = new Map<string | number, number>();
  const perCountry = new Map<string | number, number>();
  const perCategory = new Map<string | number, number>();
  const countryCap = Math.max(1, Math.ceil(limit * SHARE_PER_COUNTRY));
  const categoryCap = Math.max(1, Math.ceil(limit * SHARE_PER_CATEGORY));
  const base = requiredEnv("PUBLIC_APP_URL").replace(/\/+$/, "");
  const jobs: { id: number; url: string }[] = [];
  for (const c of ranked) {
    if (jobs.length >= limit) break;
    if (count(perEmployer, c.company) >= PER_EMPLOYER || count(perCountry, c.country_id) >= countryCap || count(perCategory, c.category_id) >= categoryCap) continue;
    perEmployer.set(c.company, count(perEmployer, c.company) + 1);
    perCountry.set(c.country_id, count(perCountry, c.country_id) + 1);
    perCategory.set(c.category_id, count(perCategory, c.category_id) + 1);
    // The job page's address, as ops/import.mjs sends it to IndexNow.
    jobs.push({ id: c.id, url: `${base}/jobs/${c.id}` });
  }
  return json(200, { jobs, candidates: results.length });
};

export const POST: APIRoute = async ({ request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { ids?: unknown };
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!ids.length) return json(200, { stamped: 0 });
  const db = bindings().DB;
  const at = Math.floor(Date.now() / 1000);
  let stamped = 0;
  // D1 allows 100 bound parameters a statement.
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await db.prepare(`UPDATE jobs SET google_submitted_at = ? WHERE id IN (${part.map(() => "?").join(",")})`).bind(at, ...part).run();
    stamped += r.meta.changes ?? 0;
  }
  return json(200, { stamped });
};
