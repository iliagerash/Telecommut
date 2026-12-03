/**
 * Employer logos for the importer (ops/import.mjs). Bearer INTERNAL_API_TOKEN.
 *   GET /internal/logos?companies=1,2,3         the logo path already stored for each parser company id: {"1":"/images/employers/…"}
 *   PUT /internal/logos?company=<id>            body: image bytes → R2 `images/employers/<name>.png`, remembered in job_logos
 */
import type { APIRoute } from "astro";
import { inArray } from "drizzle-orm";

import { getDb } from "@/db";
import { jobLogos } from "@/db/schema";
import { bindings } from "@/lib/env";
import { authorize, json } from "@/lib/internal";

export const prerender = false;

const MAX_BYTES = 2 * 1024 * 1024;

function sniff(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return "image/webp";
  return null;
}

export const GET: APIRoute = async ({ url, request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const ids = (url.searchParams.get("companies") ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200);
  if (ids.length === 0) return json(200, {});
  const rows = await getDb().select().from(jobLogos).where(inArray(jobLogos.externalCompanyId, ids));
  return json(200, Object.fromEntries(rows.map((r) => [r.externalCompanyId, r.companyLogo])));
};

export const PUT: APIRoute = async ({ url, request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const company = Number(url.searchParams.get("company"));
  if (!Number.isSafeInteger(company) || company <= 0) return json(400, { error: "company must be a parser company id" });
  const bytes = new Uint8Array(await request.arrayBuffer());
  const type = bytes.length > 0 && bytes.length <= MAX_BYTES ? sniff(bytes) : null;
  if (!type) return json(422, { error: "not a supported image (png, jpeg, gif, webp; max 2 MB)" });

  const ext = type === "image/jpeg" ? "jpg" : type.split("/")[1];
  const file = `${Date.now()}${Math.floor(100000 + Math.random() * 900000)}.${ext}`;
  await bindings().FILES.put(`images/employers/${file}`, bytes, { httpMetadata: { contentType: type } });
  const logo = `/images/employers/${file}`;
  const now = new Date();
  await getDb().insert(jobLogos).values({ externalCompanyId: company, companyLogo: logo, createdAt: now, updatedAt: now });
  return json(200, { logo });
};
