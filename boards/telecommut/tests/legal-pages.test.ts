import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const page = (name: string) => readFileSync(path.resolve("src/pages", name), "utf8");

describe("legal pages", () => {
  it("name the operator, the governing law and the support address", () => {
    const privacy = page("privacy-policy.astro");
    expect(privacy).toContain("Rekrut LTD");
    expect(privacy).toContain("support@telecommut.com");
    expect(privacy).toContain("Workers AI");
    const terms = page("terms-and-conditions.astro");
    expect(terms).toContain("England and Wales");
    expect(terms).toContain("/employer-terms");
    expect(existsSync(path.resolve("src/pages/employer-terms.astro"))).toBe(true);
  });

  it("leave out what the old Node app did and the new one does not", () => {
    const all = ["privacy-policy.astro", "terms-and-conditions.astro", "employer-terms.astro"].map(page).join("\n");
    expect(all).not.toMatch(/info@|Mailgun|Google Analytics|newsletter/i);
  });
});
