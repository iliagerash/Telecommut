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

/**
 * List prices per million tokens (estimate, USD): Workers AI's Mistral Small, and Hetzner's Qwen4 (EUR 0.055 / 0.33, taken as
 * dollars at about 1.1).
 */
const PRICE_IN = 0.351;
const PRICE_OUT = 0.555;
const HETZNER_IN = 0.06;
const HETZNER_OUT = 0.36;
/** One provider's tokens at its list price (USD); null for a provider priced nowhere here. 'none' (a rejected file) costs nothing. */
export const providerCost = (provider: string, input: number, output: number): number | null =>
  provider === "hetzner" ? (input * HETZNER_IN + output * HETZNER_OUT) / 1e6
    : provider === "cloudflare" ? (input * PRICE_IN + output * PRICE_OUT) / 1e6
      : provider === "none" ? 0 : null;

/** /admin/ai (Workus's AdminAiController): calls by task, provider and day, and by task and provider, over `days`; calls today. */
export async function aiUsage(days: number) {
  const db = boardDb();
  const since = iso(new Date(Date.now() - days * 86_400_000));
  const [byDay, byTask, today] = await db.batch([
    db.prepare(
      `SELECT task, provider, substr(created_at, 1, 10) AS day, COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens, SUM(status = 'failed') AS failed, SUM(status = 'rate_limited') AS rate_limited
         FROM llm_calls WHERE created_at >= ? GROUP BY task, provider, day ORDER BY day DESC, task`,
    ).bind(since),
    db.prepare(
      `SELECT task, provider, COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
              CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms
         FROM llm_calls WHERE created_at >= ? GROUP BY task, provider ORDER BY calls DESC`,
    ).bind(since),
    db.prepare("SELECT COUNT(*) AS n FROM llm_calls WHERE substr(created_at, 1, 10) = ?").bind(new Date().toISOString().slice(0, 10)),
  ]);
  type Row = { task: string; provider: string; calls: number; input_tokens: number; output_tokens: number };
  return {
    byDay: byDay.results as (Row & { day: string; failed: number; rate_limited: number })[],
    byTask: byTask.results as (Row & { avg_latency_ms: number | null })[],
    today: Number((today.results[0] as { n: number })?.n ?? 0),
  };
}
