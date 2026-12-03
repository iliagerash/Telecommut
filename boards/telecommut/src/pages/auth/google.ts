import type { APIRoute } from "astro";

import { googleConfigured, googleStart, safeNext } from "@/auth";
import { requiredEnv } from "@/lib/env";

export const prerender = false;

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  if (!googleConfigured()) return redirect("/auth/login?error=google", 303);
  const redirectUri = `${requiredEnv("PUBLIC_APP_URL").replace(/\/+$/, "")}/auth/google-callback`;
  return redirect(await googleStart(cookies, redirectUri, safeNext(url.searchParams.get("next"), "/")), 303);
};
