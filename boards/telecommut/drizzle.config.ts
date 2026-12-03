import { defineConfig } from "drizzle-kit";

// Generates the SQL for D1 into packages/db/migrations (applied by wrangler / ops/db-migrate.mjs).
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "../../packages/db/migrations",
  dialect: "sqlite",
  strict: true,
  verbose: true,
});
