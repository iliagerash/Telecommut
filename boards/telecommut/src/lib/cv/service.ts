/**
 * CV upload → parsed resume fields, around lib/cv/parse.ts: the daily cap, the pending `cv_parses` row the browser polls,
 * the CV_PARSE queue (production) or an in-request parse (`astro dev`, which runs no queue consumer), and the `llm_calls` log (as Workus's).
 */
import { boardDb } from "@/lib/admin/db";
import { randomToken, sha256Hex } from "@/auth";
import { bindings, readEnv } from "@/lib/env";
import { CV_MODEL, CvError, HETZNER_MODEL, cvFileToText, parseCvText, type CvCategory, type ParsedCv, type ParseUsage } from "@/lib/cv/parse";

const RESULT_MINUTES = 10;

export interface CvParseMessage {
  /** cv_parses.token_hash */
  id: string;
  userId: number;
  text: string;
  categories: CvCategory[];
  enqueuedAt: number;
}

const iso = (d = new Date()) => `${d.toISOString().slice(0, 19)}Z`;

/**
 * One llm_calls row. A parse names the provider and model that answered (Hetzner, or Workers AI as the fallback); a parse
 * that failed names Workers AI, which is always the last one tried. A file rejected before any model call (no text, wrong
 * type, too large) is provider 'none' with the rejection code as its model, and is not counted against the daily limit.
 */
async function logCall(row: { status: string; userId: number; rejected?: boolean } & Partial<ParseUsage>) {
  const provider = row.rejected ? "none" : (row.provider ?? "cloudflare");
  const model = row.rejected ? row.status : (row.model ?? (provider === "hetzner" ? HETZNER_MODEL : CV_MODEL));
  await boardDb()
    .prepare(
      `INSERT INTO llm_calls (task, provider, model, input_tokens, output_tokens, latency_ms, status, user_id, created_at)
       VALUES ('resume_parse', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(provider, model, row.inputTokens ?? null, row.outputTokens ?? null, row.ms ?? null, row.status === "ok" ? "success" : "failed", row.userId, iso())
    .run();
}

async function categories(): Promise<CvCategory[]> {
  const { results } = await boardDb().prepare("SELECT id, title FROM categories ORDER BY id").all<CvCategory>();
  return results;
}

/** Starts parsing an uploaded CV; returns the token the browser polls with. Throws CvError. */
export async function startCvParse(input: { userId: number; file: File; inline: boolean }): Promise<string> {
  const env = bindings() as unknown as { AI?: Ai; CV_PARSE?: Queue<CvParseMessage> };
  if (!env.AI) throw new Error("AI binding missing");
  const db = boardDb();
  const used = await db
    .prepare("SELECT COUNT(*) AS n FROM llm_calls WHERE user_id = ? AND task = 'resume_parse' AND status IN ('success', 'failed') AND provider <> 'none' AND created_at > ?")
    .bind(input.userId, iso(new Date(Date.now() - 86_400_000)))
    .first<{ n: number }>();
  // Parses per user per 24 hours: CV_DAILY_PARSES, 5 by default; rejected files don't count.
  const cap = Number(readEnv("CV_DAILY_PARSES") ?? 5) || 5;
  if ((used?.n ?? 0) >= cap) throw new CvError("rate", "daily parse limit reached");

  let text: string;
  try {
    ({ text } = await cvFileToText(input.file));
  } catch (err) {
    if (err instanceof CvError) await logCall({ status: err.code, userId: input.userId, rejected: true });
    throw err;
  }

  const token = randomToken(24);
  const id = await sha256Hex(token);
  const now = iso();
  await db.batch([
    db.prepare("DELETE FROM cv_parses WHERE expires_at < ? OR user_id = ?").bind(now, input.userId),
    db.prepare("INSERT INTO cv_parses (token_hash, user_id, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, input.userId, "pending", now, iso(new Date(Date.now() + RESULT_MINUTES * 60_000))),
  ]);
  const message: CvParseMessage = { id, userId: input.userId, text, categories: await categories(), enqueuedAt: Date.now() };
  if (input.inline || !env.CV_PARSE) await runCvParse(env.AI, message);
  else await env.CV_PARSE.send(message);
  return token;
}

/** Runs the model for one queued parse and stores the outcome (queue consumer, or inline in dev). */
export async function runCvParse(ai: Ai, msg: CvParseMessage): Promise<void> {
  const db = boardDb();
  try {
    // With the board's Hetzner token (a secret), Qwen4 on Hetzner first (lib/cv/parse.ts).
    const { cv, usage } = await parseCvText(ai, msg.text, msg.categories, { hetznerToken: readEnv("HETZNER_INFERENCE_TOKEN") });
    await db.prepare("UPDATE cv_parses SET status = 'done', result_json = ? WHERE token_hash = ?").bind(JSON.stringify(cv), msg.id).run();
    await logCall({ status: "ok", userId: msg.userId, ...usage });
  } catch (err) {
    const code = err instanceof CvError ? err.code : "failed";
    console.error("cv parse failed", code, err instanceof Error ? err.message : err);
    await db.prepare("UPDATE cv_parses SET status = 'failed', error = ? WHERE token_hash = ?").bind(code, msg.id).run();
    await logCall({ status: code === "truncated" ? "truncated" : "failed", userId: msg.userId });
  }
}

/** The state of a parse for its owner. A finished result is handed out once, then deleted. */
export async function getCvParse(token: string, userId: number): Promise<{ status: "pending" | "done" | "failed" | "gone"; cv?: ParsedCv; error?: string }> {
  const db = boardDb();
  const id = await sha256Hex(token);
  const row = await db
    .prepare("SELECT status, error, result_json FROM cv_parses WHERE token_hash = ? AND user_id = ? AND expires_at > ?")
    .bind(id, userId, iso())
    .first<{ status: "pending" | "done" | "failed"; error: string | null; result_json: string | null }>();
  if (!row) return { status: "gone" };
  if (row.status === "pending") return { status: "pending" };
  await db.prepare("DELETE FROM cv_parses WHERE token_hash = ?").bind(id).run();
  return row.status === "done" ? { status: "done", cv: JSON.parse(row.result_json ?? "{}") as ParsedCv } : { status: "failed", error: row.error ?? "failed" };
}

/** CV_PARSE queue consumer: one parse per message, never retried (a retry only spends the budget again). */
export async function consumeCvParses(batch: MessageBatch<CvParseMessage>, env: { AI: Ai }): Promise<void> {
  for (const msg of batch.messages) {
    await runCvParse(env.AI, msg.body);
    msg.ack();
  }
}
