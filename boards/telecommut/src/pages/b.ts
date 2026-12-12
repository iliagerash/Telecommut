/**
 * POST /b: one apply event, sent by scripts/apply-clicks.ts when a visitor clicks a link in the apply box. No cookies and
 * no identifiers. Page views are counted by Google Analytics (the page-view beacon was retired 2026-12-12).
 *
 *   { k: "apply" | "wall", i: job id, r: document.referrer }   → telecommut_apply_clicks
 *       apply: the signed-in visitor clicked the way to apply; wall: an anonymous visitor clicked "login" at the apply box.
 */
import type { APIRoute } from "astro";

import { bindings } from "@/lib/env";
import { BOT_UA, classifyReferrer } from "@/lib/referrer";
import { country } from "@/lib/site";

export const prerender = false;

const empty = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

type ApplyEvent = { k?: unknown; i?: unknown; r?: unknown };

export const POST: APIRoute = async ({ request, url }) => {
  const env = bindings() as unknown as { APPLY_CLICKS?: AnalyticsEngineDataset };
  const ua = request.headers.get("user-agent") ?? "";
  // Only this site's own pages, and only people.
  const origin = request.headers.get("origin");
  if (BOT_UA.test(ua) || (origin && origin !== url.origin)) return empty();

  let body: ApplyEvent;
  try {
    body = JSON.parse((await request.text()).slice(0, 2000)) as ApplyEvent;
  } catch {
    return empty();
  }
  const id = Number(body.i);
  if ((body.k !== "apply" && body.k !== "wall") || !env.APPLY_CLICKS || !Number.isSafeInteger(id) || id <= 0) return empty();
  const referer = typeof body.r === "string" ? body.r.slice(0, 500) : "";
  const cf = (request as Request & { cf?: { asn?: number; asOrganization?: string } }).cf;
  // blob1 job id, blob2 category (not known here), blob3 city (none), blob4 source, blob5 kind, blob6/7 the visitor's network.
  env.APPLY_CLICKS.writeDataPoint({
    indexes: [country.code],
    blobs: [String(id), "", "", classifyReferrer(referer || null, url.hostname), body.k, cf?.asn ? String(cf.asn) : "", (cf?.asOrganization ?? "").slice(0, 80)],
    doubles: [1],
  });
  return empty();
};
