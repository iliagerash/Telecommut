import type { APIRoute } from "astro";

import { readEnv } from "@/lib/env";

export const prerender = false;

export const GET: APIRoute = () => {
  const key = readEnv("INDEXNOW_KEY");
  return key
    ? new Response(key, { headers: { "content-type": "text/plain; charset=utf-8" } })
    : new Response("not found", { status: 404 });
};
