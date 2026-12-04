import type { APIRoute } from "astro";

import { findOrCreateUser, googleFinish, startSession } from "@/auth";
import { requiredEnv } from "@/lib/env";

export const prerender = false;

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  const redirectUri = `${requiredEnv("PUBLIC_APP_URL").replace(/\/+$/, "")}/auth/google-callback`;
  const identity = await googleFinish(cookies, url, redirectUri);
  if (!identity) return redirect("/auth/login?error=google", 303);
  const user = await findOrCreateUser({ email: identity.email, googleSub: identity.sub, name: identity.name });
  if (user.bannedAt) return redirect("/auth/login?error=banned", 303);
  await startSession(cookies, user.id);
  return redirect(user.onboardedAt ? identity.next : `/auth/welcome?next=${encodeURIComponent(identity.next)}`, 303);
};
