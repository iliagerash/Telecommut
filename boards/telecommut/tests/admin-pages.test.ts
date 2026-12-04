import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

describe("admin page scaffolds", () => {
  it("has the table routes (SEO and traffic return with the platform pieces)", () => {
    const expectedFiles = [
      "src/pages/admin/jobs.astro",
      "src/pages/admin/resumes.astro",
      "src/pages/admin/users.astro",
      "src/pages/admin/ai.astro",
    ];

    for (const file of expectedFiles) {
      expect(existsSync(path.resolve(file))).toBe(true);
    }
  });
});
