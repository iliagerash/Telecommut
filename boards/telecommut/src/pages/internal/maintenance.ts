/**
 * POST /internal/maintenance (ops/import.mjs --mode expire|dedupe|logos). Bearer INTERNAL_API_TOKEN.
 *   {"task":"expire"}                 jobs past their expiry → job_removals (410 pages), then deleted; purges the whole cache; returns the ids
 *   {"task":"dedupe"}                 jobs that repeat another live job (same category, position, company): all but the oldest expire now
 *   {"task":"logos","apply":false}    employer logo files in R2 that nothing refers to (apply:true deletes those older than a day)
 */
import type { APIRoute } from "astro";
import { sql } from "drizzle-orm";

import { getDb } from "@/db";
import { bindings } from "@/lib/env";
import { markRun } from "@/lib/admin/data";
import { authorize, json } from "@/lib/internal";
import { purgeTags } from "@/lib/purge";

export const prerender = false;

async function expire() {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);
  const { results } = await db.run(sql`SELECT id FROM jobs WHERE expires IS NOT NULL AND expires < ${now} ORDER BY id LIMIT 5000`);
  const ids = (results as Array<{ id: number }>).map((r) => r.id);
  if (ids.length === 0) return { expired: 0, ids };
  await db.run(sql`INSERT OR IGNORE INTO job_removals (id, category_id, position, expired_at, indexed) SELECT id, category_id, position, expires, 0 FROM jobs WHERE expires IS NOT NULL AND expires < ${now}`);
  await db.run(sql`DELETE FROM jobs WHERE expires IS NOT NULL AND expires < ${now}`);
  // The whole cache in one purge call, not each job's tag (Cloudflare Free: 5 purge calls a minute per account).
  const purge = await purgeTags(["all"]);
  return { expired: ids.length, ids, purge };
}

async function dedupe() {
  const db = getDb();
  const yesterday = Math.floor(Date.now() / 1000) - 86400;
  const where = sql`id IN (SELECT j.id FROM jobs j WHERE EXISTS (SELECT 1 FROM jobs x WHERE x.id < j.id AND x.position = j.position AND x.company_name = j.company_name AND x.category_id = j.category_id))`;
  const { results } = await db.run(sql`SELECT id FROM jobs WHERE ${where} ORDER BY id`);
  const ids = (results as Array<{ id: number }>).map((r) => r.id);
  if (ids.length) await db.run(sql`UPDATE jobs SET expires = ${yesterday} WHERE ${where}`);
  return { duplicates: ids.length, ids };
}

async function logos(apply: boolean) {
  const { FILES } = bindings();
  const db = getDb();
  const referenced = new Set<string>();
  for (const table of [
    sql`SELECT company_logo AS p FROM jobs WHERE company_logo != ''`,
    sql`SELECT company_logo AS p FROM job_logos`,
    sql`SELECT company_logo AS p FROM auth_users WHERE company_logo != ''`,
    sql`SELECT image AS p FROM auth_users WHERE image IS NOT NULL AND image != ''`,
  ]) {
    const { results } = await db.run(table);
    for (const row of results as Array<{ p: string }>) referenced.add(row.p.replace(/^\//, ""));
  }
  const cutoff = Date.now() - 86_400_000;
  const orphans: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await FILES.list({ prefix: "images/employers/", cursor, limit: 1000 });
    for (const object of page.objects) if (!referenced.has(object.key) && object.uploaded.getTime() < cutoff) orphans.push(object.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (apply && orphans.length) for (let i = 0; i < orphans.length; i += 1000) await FILES.delete(orphans.slice(i, i + 1000));
  return { orphans: orphans.length, deleted: apply ? orphans.length : 0 };
}

export const POST: APIRoute = async ({ request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { task?: string; apply?: boolean };
  switch (body.task) {
    case "expire": {
      const result = await expire();
      await markRun("expire", { expired: result.expired });
      return json(200, result);
    }
    case "dedupe":
      return json(200, await dedupe());
    case "logos":
      return json(200, await logos(body.apply === true));
    default:
      return json(400, { error: "task must be expire, dedupe or logos" });
  }
};
