import type { APIRoute } from "astro";
import { beforeEach, describe, expect, it, vi } from "vitest";

function asApiContext(value: unknown): Parameters<APIRoute>[0] {
  return value as Parameters<APIRoute>[0];
}

async function loadContactRoute() {
  const sendMail = vi.fn().mockResolvedValue(undefined);
  vi.doMock("@/services/mail", () => ({
    sendMail,
    contactTemplate: ({ senderName, senderEmail, message }: { senderName: string; senderEmail: string; message: string }) => ({
      subject: `Contact from ${senderName}`,
      text: `${senderEmail}\n${message}`,
      html: `${senderEmail}<br/>${message}`,
    }),
  }));

  const module = await import("../src/pages/api/contact");
  return { post: module.POST, sendMail };
}

describe("api smoke routes", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const message = "I would like to know how to post a remote job.";
  const send = (body: Record<string, unknown>, headers: Record<string, string> = { origin: "http://127.0.0.1:4321" }) =>
    new Request("http://127.0.0.1:4321/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ name: "Test User", email: "test@example.com", message, website: "", ...body }),
    });

  it("accepts valid contact requests", async () => {
    vi.stubEnv("CONTACT_EMAIL", "support@example.com");
    const { post, sendMail } = await loadContactRoute();

    const response = await post(asApiContext({ request: send({}) }));

    expect(response.status).toBe(202);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("thanks bots without sending anything", async () => {
    vi.stubEnv("CONTACT_EMAIL", "support@example.com");
    const { post, sendMail } = await loadContactRoute();

    // honeypot filled, no browser origin, link spam: all answered as if sent
    for (const request of [
      send({ website: "http://spam.example" }),
      send({}, {}),
      send({ message: `${message} https://a.example https://b.example https://c.example` }),
    ]) {
      const response = await post(asApiContext({ request }));
      expect(response.status).toBe(202);
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("rejects too short messages", async () => {
    vi.stubEnv("CONTACT_EMAIL", "support@example.com");
    const { post, sendMail } = await loadContactRoute();

    const response = await post(asApiContext({ request: send({ message: "Need support" }) }));

    expect(response.status).toBe(400);
    expect(sendMail).not.toHaveBeenCalled();
  });
});
