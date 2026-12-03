/**
 * Mail through Cloudflare Email Service (binding EMAIL, wrangler `send_email`).
 * In local dev the message is printed to the console as well, so the flows
 * (verification, reset, contact) work without a mail setup.
 */
import { bindings, readEnv } from "@/lib/env";
import { logInfo } from "@/services/observability/logger";

export type SendMailInput = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
};

/** "Telecommut <no-reply@telecommut.com>" -> { name, email }; a bare address stays a string. */
function parseAddress(value: string): string | { name: string; email: string } {
  const match = /^\s*(.+?)\s*<([^>]+)>\s*$/.exec(value);
  return match ? { name: match[1], email: match[2] } : value.trim();
}

function isDev(): boolean {
  return /(^|\.)localhost$/.test(new URL(readEnv("PUBLIC_APP_URL") ?? "http://localhost").hostname);
}

export async function sendMail(input: SendMailInput): Promise<void> {
  const dev = isDev();
  if (dev) console.log(`[dev] email to ${input.to}: ${input.subject}\n${input.text}`);

  const mailer = (bindings() as unknown as { EMAIL?: { send(message: Record<string, unknown>): Promise<unknown> } }).EMAIL;
  if (!mailer) {
    if (dev) return;
    throw new Error("EMAIL binding (send_email) is missing");
  }

  try {
    await mailer.send({
      from: parseAddress(readEnv("MAIL_FROM") ?? "Telecommut <no-reply@telecommut.com>"),
      to: input.to,
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    });
  } catch (error) {
    if (!dev) throw error;
    console.log(`[dev] email not sent (${error instanceof Error ? error.message : error})`);
    return;
  }

  logInfo("mail.sent", { provider: "cloudflare", to: input.to, subject: input.subject });
}
