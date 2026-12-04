import type { APIRoute } from "astro";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { env } from "./stubs/cloudflare-workers";
import { beaconPageType } from "../src/lib/beacon";
import { classifyReferrer } from "../src/lib/referrer";

describe("referrer classes", () => {
  const cls = (ref: string | null) => classifyReferrer(ref, "telecommut.com");

  it("Google is its own source, next to Bing", () => {
    for (const ref of ["https://www.google.com/", "https://google.de/", "https://www.google.co.uk/search?q=x"]) expect(cls(ref)).toBe("google");
    expect(cls("https://www.bing.com/")).toBe("bing");
  });

  it("Gemini stays an AI assistant, other engines stay search, look-alikes are other", () => {
    expect(cls("https://gemini.google.com/app")).toBe("ai");
    expect(cls("https://duckduckgo.com/")).toBe("search");
    expect(cls("https://notgoogle.com/")).toBe("other");
  });

  it("its own hosts are internal, no referrer is direct", () => {
    expect(cls("https://telecommut.com/jobs/1")).toBe("internal");
    expect(cls("https://www.telecommut.com/")).toBe("internal");
    expect(cls(null)).toBe("direct");
  });
});

describe("beacon page types", () => {
  it("uses the words of the Worker's request rows", () => {
    expect(beaconPageType("/", 200)).toBe("home");
    expect(beaconPageType("/jobs", 200)).toBe("listing");
    expect(beaconPageType("/jobs/123", 200)).toBe("job");
    expect(beaconPageType("/jobs/123", 410)).toBe("expired");
    expect(beaconPageType("/categories/design", 200)).toBe("listing");
    expect(beaconPageType("/privacy-policy", 200)).toBe("legal");
    expect(beaconPageType("/something-else", 200)).toBe("other");
  });
});

describe("POST /b", () => {
  const views: { blobs: string[]; indexes: string[] }[] = [];
  const clicks: { blobs: string[]; indexes: string[] }[] = [];

  beforeEach(() => {
    views.length = 0;
    clicks.length = 0;
    Object.assign(env, {
      PAGEVIEWS: { writeDataPoint: (p: { blobs: string[]; indexes: string[] }) => views.push(p) },
      APPLY_CLICKS: { writeDataPoint: (p: { blobs: string[]; indexes: string[] }) => clicks.push(p) },
      INTERNAL_API_TOKEN: "salt-1",
    });
  });

  async function post(body: unknown, headers: Record<string, string> = {}) {
    vi.resetModules();
    const { POST } = (await import("../src/pages/b")) as { POST: APIRoute };
    const url = new URL("https://telecommut.com/b");
    const request = new Request(url, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "user-agent": "Mozilla/5.0 (Macintosh) AppleWebKit Chrome/140", "cf-connecting-ip": "203.0.113.7", ...headers },
    });
    return POST({ request, url } as unknown as Parameters<APIRoute>[0]);
  }

  it("counts a page view without storing the IP", async () => {
    const res = await post({ p: "job", u: "/jobs/42", r: "https://www.google.com/", s: "Newsletter" });
    expect(res.status).toBe(204);
    expect(views).toHaveLength(1);
    const [pageType, path, source, refHost, utm, device, , visitor] = views[0].blobs;
    expect([pageType, path, source, refHost, utm, device]).toEqual(["job", "/jobs/42", "google", "google.com", "newsletter", "desktop"]);
    expect(visitor).toMatch(/^[0-9a-f]{16}$/);
    expect(views[0].blobs.join("|")).not.toContain("203.0.113.7");
    expect(views[0].indexes).toEqual(["us"]);
  });

  it("the same visitor on the same day gets the same code, another day's salt would not", async () => {
    await post({ p: "home", u: "/" });
    await post({ p: "home", u: "/" });
    expect(views[0].blobs[7]).toBe(views[1].blobs[7]);
  });

  it("counts apply and login-wall events by source", async () => {
    await post({ k: "apply", i: 42, r: "https://www.bing.com/" });
    await post({ k: "wall", i: 42, r: "" });
    expect(clicks.map((c) => c.blobs.slice(0, 5))).toEqual([
      ["42", "", "", "bing", "apply"],
      ["42", "", "", "direct", "wall"],
    ]);
    expect(views).toHaveLength(0);
  });

  it("drops bots, other origins, bad JSON and bad events", async () => {
    await post({ p: "home", u: "/" }, { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" });
    await post({ p: "home", u: "/" }, { origin: "https://evil.example" });
    await post("not json");
    await post({ k: "apply", i: "abc" });
    expect(views).toHaveLength(0);
    expect(clicks).toHaveLength(0);
  });

  it("an unknown page type is counted as other", async () => {
    await post({ p: "../etc", u: "https://x" });
    expect(views[0].blobs.slice(0, 2)).toEqual(["other", "/"]);
  });
});
