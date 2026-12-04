import type { APIRoute } from "astro";

import { sitemapXml } from "@/lib/sitemaps";

export const prerender = false;

export const GET: APIRoute = async () =>
  new Response(await sitemapXml(), { headers: { "content-type": "application/xml; charset=utf-8" } });
