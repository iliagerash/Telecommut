/** POST /auth/email: sends a magic sign-in link. A bot (honeypot, no browser origin) is answered as if it worked. */
import type { APIRoute } from "astro";

import { browserOrigin, createLoginToken, ipHash, LOGIN_TOKEN_MINUTES, normalizeEmail, safeNext } from "@/auth";
import { bindings, requiredEnv } from "@/lib/env";
import { loginTemplate, sendMail } from "@/services/mail";
import { isHoneypotTripped } from "@/services/security/spam";

export const prerender = false;

function back(params: Record<string, string>, next: string): Response {
  const query = new URLSearchParams(params);
  if (next && next !== "/") query.set("next", next);
  return new Response(null, { status: 303, headers: { location: `/auth/login?${query}`, "cache-control": "no-store" } });
}

export const POST: APIRoute = async ({ request }) => {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    form = new FormData();
  }
  const next = safeNext(form.get("next"), "/");

  const email = normalizeEmail(form.get("email"));
  if (!email) return back({ error: "email" }, next);
  if (!browserOrigin(request) || isHoneypotTripped(form.get("website"))) return back({ sent: "1" }, next);

  const limiter = (bindings() as unknown as { LOGIN_RATE?: { limit(o: { key: string }): Promise<{ success: boolean }> } }).LOGIN_RATE;
  const ip = request.headers.get("cf-connecting-ip");
  if (limiter && ip && !(await limiter.limit({ key: ip })).success) return back({ error: "rate" }, next);

  const created = await createLoginToken({ email, next, ipHash: await ipHash(request) });
  if ("error" in created) return back({ error: "rate" }, next);

  const link = `${requiredEnv("PUBLIC_APP_URL").replace(/\/+$/, "")}/auth/verify?token=${created.token}`;
  const mail = loginTemplate({ appName: "Telecommut", actionUrl: link, recipientEmail: email, minutes: LOGIN_TOKEN_MINUTES });
  try {
    await sendMail({ to: email, subject: mail.subject, text: mail.text, html: mail.html });
  } catch (error) {
    console.error("login email failed", error);
    return back({ error: "send" }, next);
  }
  return back({ sent: "1" }, next);
};
