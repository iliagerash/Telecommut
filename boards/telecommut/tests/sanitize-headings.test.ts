import { describe, expect, it } from "vitest";

import { hasTopHeading, headingTag } from "../src/lib/sanitize";

describe("description headings", () => {
  it("sees an h1, with or without attributes", () => {
    expect(hasTopHeading("<h1>Role</h1><h2>Tasks</h2>")).toBe(true);
    expect(hasTopHeading('<H1 class="t">Role</H1>')).toBe(true);
    expect(hasTopHeading("<h2>Role</h2><h3>Tasks</h3><p>h1</p>")).toBe(false);
  });

  it("shifts every level down when the text has an h1", () => {
    expect(["h1", "h2", "h3", "h4", "h5", "h6"].map((tag) => headingTag(tag, true))).toEqual(["h2", "h3", "h4", "h4", "h4", "h4"]);
  });

  it("keeps h2 to h4 otherwise", () => {
    expect(["h2", "h3", "h4", "h5", "h6"].map((tag) => headingTag(tag, false))).toEqual(["h2", "h3", "h4", "h4", "h4"]);
    expect(headingTag("p", true)).toBe("p");
  });
});
