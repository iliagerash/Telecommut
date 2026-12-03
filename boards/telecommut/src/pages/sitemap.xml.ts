import type { APIRoute } from "astro";

import { jobsSitemap } from "@/lib/sitemaps";

export const prerender = false;

export const GET: APIRoute = async () =>
  new Response(await jobsSitemap(), { headers: { "content-type": "application/xml; charset=utf-8" } });
