import { beforeEach, describe, expect, it, vi } from "vitest";

function setupAuthEnv() {
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-value");
  vi.stubEnv("BETTER_AUTH_URL", "http://127.0.0.1:4321");
  vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", "http://127.0.0.1:4321");
  vi.stubEnv("BETTER_AUTH_REQUIRE_EMAIL_VERIFICATION", "false");
  vi.stubEnv("BETTER_AUTH_VERIFY_TOKEN_TTL_SECONDS", "3600");
  vi.stubEnv("BETTER_AUTH_RESET_TOKEN_TTL_SECONDS", "3600");
}

async function createTestAuth() {
  const sendMail = vi.fn().mockResolvedValue(undefined);

  vi.doMock("@/services/mail", () => ({
    sendMail,
    verifyEmailTemplate: ({ appName, actionUrl }: { appName: string; actionUrl: string }) => ({
      subject: `${appName} verify`,
      text: actionUrl,
      html: actionUrl,
    }),
    resetPasswordTemplate: ({ appName, actionUrl }: { appName: string; actionUrl: string }) => ({
      subject: `${appName} reset`,
      text: actionUrl,
      html: actionUrl,
    }),
  }));

  const { createAuth } = await import("../src/auth/config");
  return { auth: createAuth(), sendMail };
}

function extractVerificationTokenFromMailMock(mockCall: unknown[]): string {
  const payload = mockCall[0] as { text?: string; html?: string };
  const source = payload.text ?? payload.html ?? "";
  const match = source.match(/token=([^&\s]+)/);
  if (!match?.[1]) {
    throw new Error("Verification token not found in mocked mail payload");
  }
  return decodeURIComponent(match[1]);
}

describe("auth routes", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setupAuthEnv();
  });

  it("allows signup with trusted callback URL", async () => {
    const { auth, sendMail } = await createTestAuth();
    const email = `user-${Date.now()}@example.com`;

    const response = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          name: "Test User",
          email,
          password: "StrongPass123!",
          callbackURL: "http://127.0.0.1:4321",
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("allows sign in after sign up", async () => {
    const { auth, sendMail } = await createTestAuth();
    const email = `signin-${Date.now()}@example.com`;

    const signUpResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          name: "Test User",
          email,
          password: "StrongPass123!",
          callbackURL: "http://127.0.0.1:4321",
        }),
      }),
    );
    expect(signUpResponse.status).toBe(200);

    const signInResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          email,
          password: "StrongPass123!",
        }),
      }),
    );

    const payload = (await signInResponse.json()) as { token?: string };
    expect(signInResponse.status).toBe(200);
    expect(typeof payload.token).toBe("string");
    expect(payload.token?.length).toBeGreaterThan(0);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("supports resend verification email endpoint", async () => {
    vi.stubEnv("BETTER_AUTH_REQUIRE_EMAIL_VERIFICATION", "true");
    const { auth, sendMail } = await createTestAuth();
    const email = `resend-${Date.now()}@example.com`;

    const signUpResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          name: "Resend User",
          email,
          password: "StrongPass123!",
          callbackURL: "http://127.0.0.1:4321/auth/verify-email?status=verified",
        }),
      }),
    );
    expect(signUpResponse.status).toBe(200);

    const resendResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/send-verification-email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          email,
          callbackURL: "http://127.0.0.1:4321/auth/verify-email?status=verified",
        }),
      }),
    );

    expect(resendResponse.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it("requires verification before sign in and allows sign in after verify callback", async () => {
    vi.stubEnv("BETTER_AUTH_REQUIRE_EMAIL_VERIFICATION", "true");
    const { auth, sendMail } = await createTestAuth();
    const email = `verify-${Date.now()}@example.com`;

    const signUpResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          name: "Verify User",
          email,
          password: "StrongPass123!",
          callbackURL: "http://127.0.0.1:4321/auth/verify-email?status=verified",
        }),
      }),
    );
    expect(signUpResponse.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);

    const deniedSignInResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          email,
          password: "StrongPass123!",
          callbackURL: "http://127.0.0.1:4321/auth/verify-email?status=verified",
        }),
      }),
    );
    expect(deniedSignInResponse.status).toBe(403);

    const firstMailCall = sendMail.mock.calls[0];
    const token = extractVerificationTokenFromMailMock(firstMailCall);
    const verifyResponse = await auth.handler(
      new Request(
        `http://127.0.0.1:4321/api/auth/verify-email?token=${encodeURIComponent(token)}&callbackURL=${encodeURIComponent("http://127.0.0.1:4321/auth/verify-email?status=verified")}`,
        {
          method: "GET",
          headers: {
            origin: "http://127.0.0.1:4321",
          },
        },
      ),
    );
    expect(verifyResponse.status).toBe(302);
    expect(verifyResponse.headers.get("location")).toContain("/auth/verify-email?status=verified");

    const signInResponse = await auth.handler(
      new Request("http://127.0.0.1:4321/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4321",
        },
        body: JSON.stringify({
          email,
          password: "StrongPass123!",
          callbackURL: "http://127.0.0.1:4321/app/profile",
        }),
      }),
    );
    const payload = (await signInResponse.json()) as { token?: string };
    expect(signInResponse.status).toBe(200);
    expect(typeof payload.token).toBe("string");
    expect(payload.token?.length).toBeGreaterThan(0);
  });
});
