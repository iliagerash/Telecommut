import { drizzle } from "drizzle-orm/d1";

import { bindings } from "@/lib/env";
import * as schema from "@/db/schema";

/** The board's D1 database (binding DB). Cheap to create, so one per call. */
export function getDb() {
  return drizzle(bindings().DB, { schema });
}

export type Db = ReturnType<typeof getDb>;

/** Rows changed by an update/delete (D1 reports it in `meta.changes`). */
export function changedRows(result: unknown): number {
  return (result as { meta?: { changes?: number } }).meta?.changes ?? 0;
}
