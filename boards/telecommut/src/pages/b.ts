/**
 * POST /b: one page view, or one apply event, sent by the inline script in PublicLayout.astro. Pages come from the edge
 * cache, so this uncached route is where views are counted. No cookies and no identifiers: daily unique visitors use a
 * hash of IP + user agent with a salt that changes every day, and the IP itself is never stored.
 *
 *   { p: page type, u: path, r: document.referrer, s: utm_source }                  a page view  → telecommut_pageviews
 *   { k: "apply" | "wall", i: job id, r: document.referrer }                         an apply event → telecommut_apply_clicks
 *       apply: the signed-in visitor clicked the way to apply; wall: an anonymous visitor clicked "login" at the apply box.
 */
import type { APIRoute } from "astro";

import { bindings, readEnv } from "@/lib/env";
import { BEACON_PAGE_TYPES } from "@/lib/beacon";
import { BOT_UA, classifyReferrer, referrerHost } from "@/lib/referrer";
import { country } from "@/lib/site";

export const prerender = false;

const empty = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Beacon = { p?: unknown; u?: unknown; r?: unknown; s?: unknown; k?: unknown; i?: unknown };

export const POST: APIRoute = async ({ request, url }) => {
  const env = bindings() as unknown as { PAGEVIEWS?: AnalyticsEngineDataset; APPLY_CLICKS?: AnalyticsEngineDataset };
  const ua = request.headers.get("user-agent") ?? "";
  // Only this site's own pages, and only people.
  const origin = request.headers.get("origin");
  if (BOT_UA.test(ua) || (origin && origin !== url.origin)) return empty();

  let body: Beacon;
  try {
    body = JSON.parse((await request.text()).slice(0, 2000)) as Beacon;
  } catch {
    return empty();
  }
  const referer = typeof body.r === "string" ? body.r.slice(0, 500) : "";
  const cf = (request as Request & { cf?: { country?: string; asn?: number; asOrganization?: string } }).cf;

  // An apply event.
  if (body.k === "apply" || body.k === "wall") {
    const id = Number(body.i);
    if (!env.APPLY_CLICKS || !Number.isSafeInteger(id) || id <= 0) return empty();
    const source = classifyReferrer(referer || null, url.hostname);
    // blob1 job id, blob2 category (not known here), blob3 city (none), blob4 source, blob5 kind, blob6/7 the visitor's network.
    env.APPLY_CLICKS.writeDataPoint({
      indexes: [country.code],
      blobs: [String(id), "", "", source, body.k, cf?.asn ? String(cf.asn) : "", (cf?.asOrganization ?? "").slice(0, 80)],
      doubles: [1],
    });
    return empty();
  }

  // A page view.
  if (!env.PAGEVIEWS) return empty();
  const pageType = typeof body.p === "string" && BEACON_PAGE_TYPES.has(body.p) ? body.p : "other";
  const path = typeof body.u === "string" && body.u.startsWith("/") ? body.u.slice(0, 200) : "/";
  const utm = typeof body.s === "string" ? body.s.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40) : "";
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  const salt = readEnv("INTERNAL_API_TOKEN") ?? "dev-local-token";
  const visitor = (await sha256Hex(`${day}|${url.host}|${ip}|${ua}|${salt}`)).slice(0, 16);

  env.PAGEVIEWS.writeDataPoint({
    indexes: [country.code],
    // The order is the schema the admin queries: blob1 … blob11.
    blobs: [
      pageType,
      path,
      classifyReferrer(referer || null, url.hostname),
      referrerHost(referer || null),
      utm,
      /mobile|android|iphone|ipad/i.test(ua) ? "mobile" : "desktop",
      cf?.country ?? "",
      visitor,
      // The visitor's network: data-center ASNs (AWS, Google Cloud, Hetzner ...) mean bots that run JavaScript.
      cf?.asn ? String(cf.asn) : "",
      (cf?.asOrganization ?? "").slice(0, 80),
      url.host.slice(0, 80),
    ],
    doubles: [1],
  });
  return empty();
};
