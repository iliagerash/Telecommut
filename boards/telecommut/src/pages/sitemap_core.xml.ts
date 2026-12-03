import type { APIRoute } from "astro";

import { coreSitemap } from "@/lib/sitemaps";

export const prerender = false;

export const GET: APIRoute = async () =>
  new Response(await coreSitemap(), { headers: { "content-type": "application/xml; charset=utf-8" } });
