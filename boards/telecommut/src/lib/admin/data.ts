/** Small helpers shared by the admin pages: the action log and number and age formatting. */
import { boardDb } from "@/lib/admin/db";

export const iso = (date = new Date()) => `${date.toISOString().slice(0, 19)}Z`;

export async function logAction(admin: string, action: string, target: string, detail?: unknown) {
  await boardDb()
    .prepare("INSERT INTO admin_actions (admin_email, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(admin, action, target, detail === undefined ? null : JSON.stringify(detail).slice(0, 2000), iso())
    .run();
}

export function minutesSince(at: string | null | undefined): number | null {
  if (!at) return null;
  const t = Date.parse(at.endsWith("Z") ? at : `${at}Z`);
  return Number.isNaN(t) ? null : Math.round((Date.now() - t) / 60_000);
}

export function formatAge(minutes: number | null): string {
  if (minutes === null) return "never";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export const nf = new Intl.NumberFormat("en-US");
export const n = (v: unknown) => nf.format(Number(v ?? 0));

/** The importer's endpoints note when each task last ran (Overview shows the age and warns when it is long). */
export async function markRun(task: "import" | "expire", detail: unknown): Promise<void> {
  await boardDb()
    .prepare("INSERT INTO traffic_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(`run:${task}`, JSON.stringify(detail).slice(0, 500), iso())
    .run()
    .catch(() => undefined);
}

export async function lastRun(task: "import" | "expire"): Promise<{ at: string; detail: string } | null> {
  const row = await boardDb().prepare("SELECT value, updated_at FROM traffic_state WHERE key = ?").bind(`run:${task}`).first<{ value: string; updated_at: string }>().catch(() => null);
  return row ? { at: row.updated_at, detail: row.value } : null;
}

// --- AI -----------------------------------------------------------------------------------

/** Workers AI list prices for the CV model, USD per million tokens (estimate). */
const PRICE_IN = 0.351;
const PRICE_OUT = 0.555;
export const aiCost = (input: number, output: number) => (input * PRICE_IN + output * PRICE_OUT) / 1e6;

export async function aiByDay(days = 30) {
  const since = iso(new Date(Date.now() - days * 86_400_000));
  const { results } = await boardDb()
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, status, COUNT(*) AS calls,
              COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output, CAST(AVG(latency_ms) AS INTEGER) AS ms
         FROM ai_calls WHERE created_at > ? GROUP BY day, status ORDER BY day DESC, status`,
    )
    .bind(since)
    .all<{ day: string; status: string; calls: number; input: number; output: number; ms: number | null }>();
  return results;
}
