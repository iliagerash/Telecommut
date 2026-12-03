import type { APIRoute } from "astro";

import { browserOrigin } from "@/auth";
import { readEnv, requiredEnv } from "@/lib/env";
import { contactTemplate, sendMail } from "@/services/mail";
import { isHoneypotTripped, isLinkSpam, isPlausibleEmail, MIN_MESSAGE_LENGTH, sanitizeFreeText } from "@/services/security/spam";

export const prerender = false;

function hasEnv(name: string): boolean {
  return readEnv(name) !== undefined;
}

/**
 * The contact form, protected as on the other boards: a honeypot field, the browser-origin check (a browser always sends
 * Origin or Sec-Fetch-Site with a form post; a bare script usually doesn't) and the link-spam filter. A request that trips
 * one of them is answered as if it had worked and nothing is sent, so a bot learns nothing. No rate limit.
 */
export const POST: APIRoute = async ({ request }) => {
  const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const thanks = () => new Response(JSON.stringify({ ok: true }), { status: 202, headers: { "content-type": "application/json" } });
  if (!browserOrigin(request) || isHoneypotTripped(payload.website)) return thanks();

  const senderName = sanitizeFreeText(payload.name, 120);
  const senderEmail = sanitizeFreeText(payload.email, 320);
  const message = sanitizeFreeText(payload.message, 4000);

  if (!senderName || !isPlausibleEmail(senderEmail) || message.length < MIN_MESSAGE_LENGTH) {
    return new Response(JSON.stringify({ error: "Invalid payload" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  if (isLinkSpam(message)) return thanks();

  const template = contactTemplate({
    senderName,
    senderEmail,
    message,
  });

  if (!hasEnv("CONTACT_EMAIL")) {
    return new Response(JSON.stringify({ error: "Contact mail service is not configured" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }

  try {
    await sendMail({
      to: requiredEnv("CONTACT_EMAIL"),
      subject: template.subject,
      text: template.text,
      html: template.html,
      replyTo: senderEmail,
    });
  } catch {
    return new Response(JSON.stringify({ error: "Failed to deliver message" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 202,
    headers: { "content-type": "application/json" },
  });
};
