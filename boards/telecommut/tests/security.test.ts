import { describe, expect, it } from "vitest";

import { isHoneypotTripped, isLinkSpam, isPlausibleEmail, sanitizeFreeText } from "../src/services/security/spam";

describe("security helpers", () => {
  it("detects honeypot and validates payload text", () => {
    expect(isHoneypotTripped("")).toBe(false);
    expect(isHoneypotTripped("bot-value")).toBe(true);
    expect(isPlausibleEmail("user@example.com")).toBe(true);
    expect(isPlausibleEmail("bad-email")).toBe(false);
    expect(sanitizeFreeText("  hello  ", 100)).toBe("hello");
    expect(sanitizeFreeText("abcdef", 3)).toBe("abc");
  });

  it("drops messages with three or more links", () => {
    expect(isLinkSpam("see https://a.example and https://b.example")).toBe(false);
    expect(isLinkSpam("https://a.example http://b.example www.c.example")).toBe(true);
  });
});
