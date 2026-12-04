/**
 * Accounts: magic-link and Google login, cookie sessions (the platform's model, as in JobLocator).
 *
 * Tokens (sessions, login links) are random 256-bit values; only their SHA-256 hashes are stored.
 * Only the auth, account and API routes read or set cookies, and they are never cached.
 */
import type { AstroCookies } from "astro";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";

import { getDb } from "@/db";
import { authUsers, loginTokens, sessions } from "@/db/schema";
import { readEnv } from "@/lib/env";

const SESSION_DAYS = 90;
export const LOGIN_TOKEN_MINUTES = 15;
/** Login links per email address and per IP, per hour. */
const RATE_PER_EMAIL = 5;
const RATE_PER_IP = 20;

type UserRow = typeof authUsers.$inferSelect;

/** The shape the pages and routes use: `session.session.id`, `session.user.{id,email,role,...}`. */
export type AuthSession = {
  session: { id: string };
  user: Omit<UserRow, "id"> & { id: string };
};

// --- helpers -------------------------------------------------------------------

const isDev = () => /^http:\/\/localhost/.test(readEnv("PUBLIC_APP_URL") ?? "");

/** `__Host-` needs HTTPS; over http://localhost the plain name is used. */
export const sessionCookieName = () => (isDev() ? "tc_session" : "__Host-tc_session");
export const oauthCookieName = () => (isDev() ? "tc_oauth" : "__Host-tc_oauth");

function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: !isDev(), sameSite: "lax" as const, path: "/", maxAge };
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Base64url(text: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/** A same-site path to continue to after login; anything else becomes `fallback`. */
export function safeNext(raw: unknown, fallback = "/"): string {
  if (typeof raw !== "string" || raw.length > 500) return fallback;
  return raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("\\") ? raw : fallback;
}

/** Same-origin check for POSTs (on top of SameSite=Lax cookies). */
export function sameOrigin(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

/** Public forms (sign-in email): a browser always sends Origin or Sec-Fetch-Site; a bare script usually doesn't. */
export function browserOrigin(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  return request.headers.get("origin") === new URL(request.url).origin;
}

/** IP for rate limits only: hashed with a daily salt, never stored in clear. */
export async function ipHash(request: Request): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  return sha256Hex(`${ip}|${new Date().toISOString().slice(0, 10)}|${readEnv("INTERNAL_API_TOKEN") ?? ""}`);
}

function parseCookies(header: string | null): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) map.set(part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim()));
  }
  return map;
}

function isAdminEmail(email: string): boolean {
  const list = (readEnv("ADMIN_EMAILS") ?? "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  return list.includes("*") ? isDev() : list.includes(email.toLowerCase());
}

// --- sessions ------------------------------------------------------------------

async function sessionFromToken(token: string | undefined): Promise<AuthSession | null> {
  if (!token) return null;
  const idHash = await sha256Hex(token);
  const db = getDb();
  const [row] = await db
    .select({ user: authUsers, expiresAt: sessions.expiresAt })
    .from(sessions)
    .innerJoin(authUsers, eq(authUsers.id, sessions.userId))
    .where(and(eq(sessions.idHash, idHash), gt(sessions.expiresAt, new Date()), isNull(authUsers.deletedAt), isNull(authUsers.bannedAt)))
    .limit(1);
  if (!row) return null;
  // Admins are the logins listed in ADMIN_EMAILS (a secret; "*" = anyone signed in, local dev only), as on the other boards.
  const role = isAdminEmail(row.user.email) ? "admin" : row.user.role;
  return { session: { id: idHash }, user: { ...row.user, role, id: String(row.user.id) } };
}

/** The signed-in user from a request's `Cookie` header (null when signed out). */
export async function getSession(request: Request): Promise<AuthSession | null> {
  try {
    return await sessionFromToken(parseCookies(request.headers.get("cookie")).get(sessionCookieName()));
  } catch {
    return null;
  }
}

export async function getSessionFromCookies(cookies: AstroCookies): Promise<AuthSession | null> {
  return sessionFromToken(cookies.get(sessionCookieName())?.value);
}

export async function startSession(cookies: AstroCookies, userId: number): Promise<void> {
  const token = randomToken();
  const now = new Date();
  const db = getDb();
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.insert(sessions).values({
    idHash: await sha256Hex(token),
    userId,
    createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000),
  });
  await db.update(authUsers).set({ lastLoginAt: now }).where(eq(authUsers.id, userId));
  cookies.set(sessionCookieName(), token, cookieOptions(SESSION_DAYS * 86_400));
}

export async function endSession(cookies: AstroCookies): Promise<void> {
  const token = cookies.get(sessionCookieName())?.value;
  if (token) await getDb().delete(sessions).where(eq(sessions.idHash, await sha256Hex(token)));
  cookies.delete(sessionCookieName(), { path: "/", secure: !isDev(), httpOnly: true, sameSite: "lax" });
}

// --- users ---------------------------------------------------------------------

/**
 * The account for a verified login, created on first use. Google logins link to an existing
 * account with the same verified email. New accounts have `onboardedAt = null`: /auth/welcome
 * asks for the role (candidate or employer) before anything else.
 */
export async function findOrCreateUser(login: { email: string; googleSub?: string; name?: string | null }): Promise<UserRow> {
  const db = getDb();
  let user: UserRow | undefined;
  if (login.googleSub) {
    [user] = await db.select().from(authUsers).where(eq(authUsers.googleSub, login.googleSub)).limit(1);
  }
  if (!user) {
    [user] = await db.select().from(authUsers).where(eq(authUsers.email, login.email)).limit(1);
  }

  if (user) {
    const patch: Partial<typeof authUsers.$inferInsert> = { emailVerified: true, emailVerifiedAt: user.emailVerifiedAt ?? new Date() };
    if (login.googleSub && !user.googleSub) patch.googleSub = login.googleSub;
    await db.update(authUsers).set(patch).where(eq(authUsers.id, user.id));
    return { ...user, ...patch } as UserRow;
  }

  const now = new Date();
  const [created] = await db
    .insert(authUsers)
    .values({
      name: login.name ?? login.email.split("@")[0] ?? "",
      email: login.email,
      emailVerified: true,
      emailVerifiedAt: now,
      googleSub: login.googleSub ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!created) throw new Error("user insert returned nothing");
  return created;
}

// --- magic links ---------------------------------------------------------------

export async function createLoginToken(input: { email: string; next: string; ipHash: string }): Promise<{ token: string } | { error: "rate" }> {
  const db = getDb();
  const now = new Date();
  const hourAgo = new Date(now.getTime() - 3_600_000);
  // Expired links are kept a day (for the rate limits), then dropped.
  await db.delete(loginTokens).where(lt(loginTokens.expiresAt, new Date(now.getTime() - 86_400_000)));
  const [byEmail] = await db
    .select({ n: sql<number>`count(*)` })
    .from(loginTokens)
    .where(and(eq(loginTokens.email, input.email), gt(loginTokens.createdAt, hourAgo)));
  const [byIp] = await db
    .select({ n: sql<number>`count(*)` })
    .from(loginTokens)
    .where(and(eq(loginTokens.ipHash, input.ipHash), gt(loginTokens.createdAt, hourAgo)));
  if ((byEmail?.n ?? 0) >= RATE_PER_EMAIL || (byIp?.n ?? 0) >= RATE_PER_IP) return { error: "rate" };

  const token = randomToken();
  await db.insert(loginTokens).values({
    tokenHash: await sha256Hex(token),
    email: input.email,
    nextPath: input.next,
    ipHash: input.ipHash,
    createdAt: now,
    expiresAt: new Date(now.getTime() + LOGIN_TOKEN_MINUTES * 60_000),
  });
  return { token };
}

/** A still-valid link without using it up (for the confirm page). */
export async function peekLoginLink(token: string): Promise<{ email: string; next: string } | null> {
  const [row] = await getDb()
    .select({ email: loginTokens.email, nextPath: loginTokens.nextPath })
    .from(loginTokens)
    .where(and(eq(loginTokens.tokenHash, await sha256Hex(token)), isNull(loginTokens.usedAt), gt(loginTokens.expiresAt, new Date())))
    .limit(1);
  return row ? { email: row.email, next: safeNext(row.nextPath) } : null;
}

/** Uses up a link: its email and where to continue, or null if invalid, expired or used. */
export async function consumeLoginToken(token: string): Promise<{ email: string; next: string } | null> {
  const now = new Date();
  const [row] = await getDb()
    .update(loginTokens)
    .set({ usedAt: now })
    .where(and(eq(loginTokens.tokenHash, await sha256Hex(token)), isNull(loginTokens.usedAt), gt(loginTokens.expiresAt, now)))
    .returning({ email: loginTokens.email, nextPath: loginTokens.nextPath });
  return row ? { email: row.email, next: safeNext(row.nextPath) } : null;
}

// --- Google (OpenID Connect, authorization code + PKCE) ------------------------

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

export function googleConfigured(): boolean {
  return Boolean(readEnv("GOOGLE_CLIENT_ID") && readEnv("GOOGLE_CLIENT_SECRET"));
}

export async function googleStart(cookies: AstroCookies, redirectUri: string, next: string): Promise<string> {
  const state = randomToken(16);
  const verifier = randomToken(32);
  const challenge = await sha256Base64url(verifier);
  cookies.set(oauthCookieName(), base64url(new TextEncoder().encode(JSON.stringify({ state, verifier, next }))), cookieOptions(600));
  const params = new URLSearchParams({
    client_id: readEnv("GOOGLE_CLIENT_ID") ?? "",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${GOOGLE_AUTH}?${params}`;
}

function decodeJson<T>(b64url: string): T {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))) as T;
}

/**
 * Finishes a Google login: checks state, swaps the code for an ID token (straight from Google's
 * token endpoint over TLS, so its claims are trusted without a signature check, OpenID Connect
 * Core §3.1.3.7) and returns the verified identity.
 */
export async function googleFinish(
  cookies: AstroCookies,
  url: URL,
  redirectUri: string,
): Promise<{ sub: string; email: string; name: string | null; next: string } | null> {
  const raw = cookies.get(oauthCookieName())?.value;
  cookies.delete(oauthCookieName(), { path: "/", secure: !isDev(), httpOnly: true, sameSite: "lax" });
  if (!raw) return null;
  let saved: { state: string; verifier: string; next: string };
  try {
    saved = decodeJson(raw);
  } catch {
    return null;
  }
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.get("state") !== saved.state) return null;

  const clientId = readEnv("GOOGLE_CLIENT_ID") ?? "";
  const res = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: readEnv("GOOGLE_CLIENT_SECRET") ?? "",
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) return null;
  const { id_token: idToken } = (await res.json()) as { id_token?: string };
  if (!idToken) return null;
  const claims = decodeJson<{ iss: string; aud: string; exp: number; sub: string; email?: string; email_verified?: boolean; name?: string }>(
    idToken.split(".")[1] ?? "",
  );
  const email = normalizeEmail(claims.email);
  const issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!issuerOk || claims.aud !== clientId || claims.exp * 1000 < Date.now() || !claims.email_verified || !email) return null;
  return { sub: claims.sub, email, name: claims.name?.trim() || null, next: safeNext(saved.next) };
}
