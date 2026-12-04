/** The admin's list of accounts (job seekers and employers in one list) and one account's detail. */
import { boardDb } from "@/lib/admin/db";

export type UserType = "all" | "seekers" | "employers" | "banned";

export interface UserRow {
  id: number;
  email: string;
  name: string | null;
  role: string;
  company_name: string;
  created_at: number;
  last_login_at: number | null;
  banned_at: number | null;
  google_sub: string | null;
  jobs: number;
  resumes: number;
}

const TYPE_SQL: Record<UserType, string> = {
  all: "1 = 1",
  seekers: "u.role = 'candidate'",
  employers: "u.role = 'employer'",
  banned: "u.banned_at IS NOT NULL",
};

export async function listUsers(q: string, type: UserType, limit: number, offset: number): Promise<{ rows: UserRow[]; total: number }> {
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const where = `${TYPE_SQL[type]} AND (? = '' OR u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.company_name LIKE ? ESCAPE '\\')`;
  const db = boardDb();
  const [list, count] = await db.batch<UserRow & { n: number }>([
    db
      .prepare(
        `SELECT u.id, u.email, u.name, u.role, u.company_name, u.created_at, u.last_login_at, u.banned_at, u.google_sub,
                (SELECT COUNT(*) FROM jobs j WHERE j.user_id = u.id) AS jobs,
                (SELECT COUNT(*) FROM resumes r WHERE r.user_id = u.id) AS resumes
           FROM auth_users u WHERE ${where} ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(q, like, like, like, limit, offset),
    db.prepare(`SELECT COUNT(*) AS n FROM auth_users u WHERE ${where}`).bind(q, like, like, like),
  ]);
  return { rows: list.results as UserRow[], total: Number((count.results[0] as { n?: number } | undefined)?.n ?? 0) };
}

export interface UserDetail {
  user: Record<string, unknown>;
  resumes: Record<string, unknown>[];
  jobs: Record<string, unknown>[];
  sessions: number;
}

export async function findUser(email: string): Promise<UserDetail | null> {
  const db = boardDb();
  const user = await db
    .prepare(
      `SELECT id, email, name, role, email_verified, google_sub, candidate_name, candidate_phone, company_name, company_phone, company_contact,
              subscribe, subscribe_partners, created_at, last_login_at, onboarded_at, banned_at FROM auth_users WHERE email = ?`,
    )
    .bind(email.toLowerCase())
    .first<Record<string, unknown>>();
  if (!user) return null;
  const id = user.id as number;
  const [resumes, jobs, sessions] = await db.batch([
    db.prepare("SELECT id, position, status, created_at, updated_at FROM resumes WHERE user_id = ? ORDER BY id DESC LIMIT 50").bind(id),
    db.prepare("SELECT id, position, status, published, expires FROM jobs WHERE user_id = ? ORDER BY id DESC LIMIT 50").bind(id),
    db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?").bind(id, Math.floor(Date.now() / 1000)),
  ]);
  return { user, resumes: resumes.results as Record<string, unknown>[], jobs: jobs.results as Record<string, unknown>[], sessions: Number((sessions.results[0] as { n?: number } | undefined)?.n ?? 0) };
}
