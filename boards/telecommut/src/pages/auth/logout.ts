import type { APIRoute } from "astro";

import { endSession, sameOrigin } from "@/auth";

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
  if (!sameOrigin(request)) return new Response("Forbidden", { status: 403 });
  await endSession(cookies);
  return new Response(null, { status: 303, headers: { location: "/", "cache-control": "no-store" } });
};
