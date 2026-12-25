import { beforeEach, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";

import { getDb } from "../src/db";
import { authUsers, sessions } from "../src/db/schema";

function setupEnv() {
  vi.stubEnv("PUBLIC_APP_URL", "http://localhost:4321");
  vi.stubEnv("INTERNAL_API_TOKEN", "test-secret-value");
}

class FakeCookies {
  jar = new Map<string, string>();
  get(name: string) {
    const value = this.jar.get(name);
    return value === undefined ? undefined : { value };
  }
  set(name: string, value: string) {
    this.jar.set(name, value);
  }
  delete(name: string) {
    this.jar.delete(name);
  }
}

describe("magic-link auth", () => {
  beforeEach(() => {
    vi.resetModules();
    setupEnv();
  });

  it("creates a link, shows it without using it, then uses it once", async () => {
    const auth = await import("../src/auth");
    const created = await auth.createLoginToken({ email: "a@example.com", next: "/app/jobs/list", ipHash: "ip1" });
    if ("error" in created) throw new Error("rate limited");

    expect(await auth.peekLoginLink(created.token)).toEqual({ email: "a@example.com", next: "/app/jobs/list" });
    expect(await auth.consumeLoginToken(created.token)).toEqual({ email: "a@example.com", next: "/app/jobs/list" });
    expect(await auth.consumeLoginToken(created.token)).toBeNull();
    expect(await auth.peekLoginLink(created.token)).toBeNull();
  });

  it("emails a link only to the page's script, not to a plain form post", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { POST } = await import("../src/pages/auth/email");
    const post = (headers: Record<string, string>) =>
      POST({
        request: new Request("http://localhost:4321/auth/email", {
          method: "POST",
          headers: { origin: "http://localhost:4321", ...headers },
          body: new URLSearchParams({ email: "form@example.com", next: "/app" }),
        }),
      } as never) as Promise<Response>;
    const mailed = () => log.mock.calls.filter(([line]) => String(line).includes("email to form@example.com")).length;

    const plain = await post({});
    expect(plain.status).toBe(303);
    expect(plain.headers.get("location")).toBe("/auth/login?error=script&next=%2Fapp");
    expect(mailed()).toBe(0);

    const script = await post({ accept: "application/json" });
    expect(await script.json()).toEqual({ location: "/auth/login?sent=1&next=%2Fapp" });
    expect(mailed()).toBe(1);
    log.mockRestore();
  });

  it("limits links per email address", async () => {
    const auth = await import("../src/auth");
    for (let i = 0; i < 5; i += 1) {
      expect("error" in (await auth.createLoginToken({ email: "b@example.com", next: "/", ipHash: `ip-${i}` }))).toBe(false);
    }
    expect(await auth.createLoginToken({ email: "b@example.com", next: "/", ipHash: "ip-x" })).toEqual({ error: "rate" });
  });

  it("creates the account once, starts a session and ends it", async () => {
    const auth = await import("../src/auth");
    const user = await auth.findOrCreateUser({ email: "c@example.com" });
    const again = await auth.findOrCreateUser({ email: "c@example.com" });
    expect(again.id).toBe(user.id);
    expect(user.onboardedAt).toBeNull();

    const cookies = new FakeCookies();
    await auth.startSession(cookies as never, user.id);
    const token = cookies.get(auth.sessionCookieName())?.value;
    expect(token).toBeTruthy();

    const request = new Request("http://localhost:4321/", { headers: { cookie: `${auth.sessionCookieName()}=${token}` } });
    const session = await auth.getSession(request);
    expect(session?.user.email).toBe("c@example.com");
    expect(session?.user.id).toBe(String(user.id));

    await auth.endSession(cookies as never);
    expect(await auth.getSession(request)).toBeNull();
    expect(await getDb().select().from(sessions)).toHaveLength(0);
  });

  it("links a Google login to the account with the same email", async () => {
    const auth = await import("../src/auth");
    const first = await auth.findOrCreateUser({ email: "d@example.com" });
    const linked = await auth.findOrCreateUser({ email: "d@example.com", googleSub: "g-123", name: "D" });
    expect(linked.id).toBe(first.id);
    const [row] = await getDb().select().from(authUsers).where(eq(authUsers.id, first.id));
    expect(row?.googleSub).toBe("g-123");
    // The next Google login finds it by the Google id alone.
    expect((await auth.findOrCreateUser({ email: "other@example.com", googleSub: "g-123" })).id).toBe(first.id);
  });

  it("makes the logins in ADMIN_EMAILS admins", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com, other@example.com");
    const auth = await import("../src/auth");
    const cookies = new FakeCookies();
    const boss = await auth.findOrCreateUser({ email: "boss@example.com" });
    await auth.startSession(cookies as never, boss.id);
    const request = new Request("http://localhost:4321/", { headers: { cookie: `${auth.sessionCookieName()}=${cookies.get(auth.sessionCookieName())?.value}` } });
    expect((await auth.getSession(request))?.user.role).toBe("admin");
    const plain = await auth.findOrCreateUser({ email: "plain@example.com" });
    const cookies2 = new FakeCookies();
    await auth.startSession(cookies2 as never, plain.id);
    const request2 = new Request("http://localhost:4321/", { headers: { cookie: `${auth.sessionCookieName()}=${cookies2.get(auth.sessionCookieName())?.value}` } });
    expect((await auth.getSession(request2))?.user.role).toBe("candidate");
  });

  it("keeps next paths on the site", async () => {
    const auth = await import("../src/auth");
    expect(auth.safeNext("/app/profile")).toBe("/app/profile");
    expect(auth.safeNext("//evil.example")).toBe("/");
    expect(auth.safeNext("https://evil.example")).toBe("/");
    expect(auth.normalizeEmail(" A@Example.COM ")).toBe("a@example.com");
    expect(auth.normalizeEmail("nope")).toBeNull();
  });
});
