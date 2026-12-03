import type { APIRoute } from "astro";

import { categoriesSitemap } from "@/lib/sitemaps";

export const prerender = false;

export const GET: APIRoute = async () =>
  new Response(await categoriesSitemap(), { headers: { "content-type": "application/xml; charset=utf-8" } });
