import type { APIRoute } from "astro";

export const prerender = false;

// The old split sitemaps: one /sitemap.xml now.
export const GET: APIRoute = ({ redirect }) => redirect("/sitemap.xml", 301);
