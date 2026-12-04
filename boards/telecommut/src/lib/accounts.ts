/** What an admin (or the person) does to an account: ban, unban, change the role, delete it with everything linked to it. */
import { eq } from "drizzle-orm";

import { getDb } from "@/db";
import { authUsers, jobs, loginTokens, resumes, sessions } from "@/db/schema";
import { deleteMedia, extractMediaKeyFromUrl } from "@/services/profile/images";

export interface ActionResult {
  ok: boolean;
  detail: string;
}

/**
 * Bans: sign-in is refused (the sessions are deleted), the resumes are hidden from employers (the search and the resume page check
 * `banned_at`), and the jobs the account posted go back to the approval queue (status 0, so they leave the public lists).
 */
export async function banUser(id: number): Promise<ActionResult> {
  const db = getDb();
  const [user] = await db.select().from(authUsers).where(eq(authUsers.id, id)).limit(1);
  if (!user) return { ok: false, detail: "no such user" };
  if (user.role === "admin") return { ok: false, detail: "an admin cannot be banned" };
  const now = new Date();
  await db.update(authUsers).set({ bannedAt: now, updatedAt: now }).where(eq(authUsers.id, id));
  await db.delete(sessions).where(eq(sessions.userId, id));
  await db.update(jobs).set({ status: 0, updatedAt: now }).where(eq(jobs.userId, id));
  return { ok: true, detail: "banned; their resumes are hidden and their jobs wait for approval" };
}

export async function unbanUser(id: number): Promise<ActionResult> {
  const db = getDb();
  const [user] = await db.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.id, id)).limit(1);
  if (!user) return { ok: false, detail: "no such user" };
  await db.update(authUsers).set({ bannedAt: null, updatedAt: new Date() }).where(eq(authUsers.id, id));
  return { ok: true, detail: "unbanned; they can sign in again (their jobs stay in the approval queue)" };
}

/** Job seeker <-> employer; refused while the account has content of its current role. */
export async function changeRole(id: number, role: "candidate" | "employer"): Promise<ActionResult> {
  const db = getDb();
  const [user] = await db.select().from(authUsers).where(eq(authUsers.id, id)).limit(1);
  if (!user) return { ok: false, detail: "no such user" };
  if (user.role === "admin") return { ok: false, detail: "an admin keeps their role" };
  if (user.role === role) return { ok: false, detail: `already a ${role === "candidate" ? "job seeker" : "employer"}` };
  const [hasResume] = await db.select({ id: resumes.id }).from(resumes).where(eq(resumes.userId, id)).limit(1);
  const [hasJob] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.userId, id)).limit(1);
  if (user.role === "candidate" && hasResume) return { ok: false, detail: "the user has resumes" };
  if (user.role === "employer" && hasJob) return { ok: false, detail: "the employer has jobs" };
  await db.update(authUsers).set({ role, updatedAt: new Date() }).where(eq(authUsers.id, id));
  return { ok: true, detail: `now a ${role === "candidate" ? "job seeker" : "employer"}` };
}

/** Deletes the account and everything linked to it (the person's own "delete my account", and the admin's Delete). */
export async function deleteAccount(id: number): Promise<{ resumes: number; jobs: number }> {
  const db = getDb();
  const [user] = await db.select().from(authUsers).where(eq(authUsers.id, id)).limit(1);
  if (!user) return { resumes: 0, jobs: 0 };
  for (const path of [user.image, user.candidatePhoto, user.companyLogo]) {
    const key = extractMediaKeyFromUrl(path);
    if (key) await deleteMedia(key);
  }
  const mine = await db.select({ id: resumes.id }).from(resumes).where(eq(resumes.userId, id));
  const posted = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.userId, id));
  await db.delete(resumes).where(eq(resumes.userId, id));
  await db.delete(jobs).where(eq(jobs.userId, id));
  await db.delete(sessions).where(eq(sessions.userId, id));
  if (user.email) await db.delete(loginTokens).where(eq(loginTokens.email, user.email.toLowerCase()));
  await db.delete(authUsers).where(eq(authUsers.id, id));
  return { resumes: mine.length, jobs: posted.length };
}
