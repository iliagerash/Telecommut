import type { APIRoute } from "astro";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { env } from "./stubs/cloudflare-workers";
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

describe("POST /b", () => {
  const clicks: { blobs: string[]; indexes: string[] }[] = [];

  beforeEach(() => {
    clicks.length = 0;
    Object.assign(env, {
      APPLY_CLICKS: { writeDataPoint: (p: { blobs: string[]; indexes: string[] }) => clicks.push(p) },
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

  it("counts apply and login-wall events by source", async () => {
    await post({ k: "apply", i: 42, r: "https://www.bing.com/" });
    await post({ k: "wall", i: 42, r: "" });
    expect(clicks.map((c) => c.blobs.slice(0, 5))).toEqual([
      ["42", "", "", "bing", "apply"],
      ["42", "", "", "direct", "wall"],
    ]);
    expect(clicks[0].indexes).toEqual(["us"]);
  });

  it("ignores page views (GA counts them now)", async () => {
    await post({ p: "job", u: "/jobs/42", r: "https://www.google.com/" });
    expect(clicks).toHaveLength(0);
  });

  it("drops bots, other origins, bad JSON and bad events", async () => {
    await post({ k: "apply", i: 42 }, { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" });
    await post({ k: "apply", i: 42 }, { origin: "https://evil.example" });
    await post("not json");
    await post({ k: "apply", i: "abc" });
    expect(clicks).toHaveLength(0);
  });
});
