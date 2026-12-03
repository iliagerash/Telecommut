import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";
import { afterAll, beforeAll } from "vitest";

import { env } from "./stubs/cloudflare-workers";

let mf: Miniflare | undefined;

// A fresh in-memory D1 and R2 for every test file, with the real migrations applied.
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    d1Databases: { DB: "test" },
    r2Buckets: ["FILES"],
  });
  const db = await mf.getD1Database("DB");
  const dir = fileURLToPath(new URL("../../../packages/db/migrations/", import.meta.url));
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
    const text = readFileSync(dir + file, "utf8");
    // Drizzle's files mark statements; the hand-written ones (traffic, admin) end each statement with ";" at a line end.
    const statements = (text.includes("--> statement-breakpoint")
      ? text.split("--> statement-breakpoint")
      : text.replace(/--.*$/gm, "").split(/;\s*\n/)
    )
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await db.prepare(statement).run();
  }
  env.DB = db;
  env.FILES = await mf.getR2Bucket("FILES");
});

afterAll(async () => {
  await mf?.dispose();
});
