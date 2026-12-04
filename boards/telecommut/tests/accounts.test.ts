import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "../src/db";
import { authUsers, jobs, resumes } from "../src/db/schema";

const now = new Date();
const user = (id: number, role: string, email: string) => ({ id, email, name: email, role, createdAt: now, updatedAt: now });
const resume = (id: number, userId: number) => ({
  id, userId, categoryId: 1, countryId: 1, position: "Dev", description: "x", createdAt: now, updatedAt: now,
});
const job = (id: number, userId: number) => ({
  id, userId, categoryId: 1, countryId: 1, position: "Role", companyName: "Co", description: "x", applyText: "y", published: now, createdAt: now, updatedAt: now, status: 1,
});

describe("account actions", () => {
  beforeEach(async () => {
    vi.resetModules();
    const db = getDb();
    await db.delete(resumes);
    await db.delete(jobs);
    await db.delete(authUsers);
    await db.insert(authUsers).values([user(1, "admin", "admin@example.com"), user(2, "candidate", "c@example.com"), user(3, "employer", "e@example.com")]);
    await db.insert(resumes).values(resume(10, 2));
    await db.insert(jobs).values(job(20, 3));
  });

  it("bans a user: flagged, jobs back to the queue; never an admin; unban clears the flag", async () => {
    const { banUser, unbanUser } = await import("../src/lib/accounts");
    expect((await banUser(1)).ok).toBe(false);
    expect((await banUser(3)).ok).toBe(true);
    const db = getDb();
    const [banned] = await db.select().from(authUsers).where(eq(authUsers.id, 3));
    expect(banned?.bannedAt).toBeInstanceOf(Date);
    expect((await db.select().from(jobs).where(eq(jobs.id, 20)))[0]?.status).toBe(0);
    expect((await unbanUser(3)).ok).toBe(true);
    expect((await db.select().from(authUsers).where(eq(authUsers.id, 3)))[0]?.bannedAt).toBeNull();
  });

  it("changes the role only when the account has no content of its current role", async () => {
    const { changeRole } = await import("../src/lib/accounts");
    expect(await changeRole(2, "employer")).toMatchObject({ ok: false, detail: "the user has resumes" });
    expect(await changeRole(3, "candidate")).toMatchObject({ ok: false, detail: "the employer has jobs" });
    await getDb().delete(resumes).where(eq(resumes.id, 10));
    expect((await changeRole(2, "employer")).ok).toBe(true);
    expect((await getDb().select().from(authUsers).where(eq(authUsers.id, 2)))[0]?.role).toBe("employer");
  });

  it("deletes the account with its resumes and jobs", async () => {
    const { deleteAccount } = await import("../src/lib/accounts");
    expect(await deleteAccount(2)).toEqual({ resumes: 1, jobs: 0 });
    expect(await deleteAccount(3)).toEqual({ resumes: 0, jobs: 1 });
    const db = getDb();
    expect(await db.select().from(authUsers).where(eq(authUsers.id, 2))).toHaveLength(0);
    expect(await db.select().from(resumes)).toHaveLength(0);
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it("lists accounts by search and type", async () => {
    const { listUsers } = await import("../src/lib/admin/users");
    expect((await listUsers("", "all", 50, 0)).total).toBe(3);
    expect((await listUsers("", "employers", 50, 0)).rows.map((r) => r.email)).toEqual(["e@example.com"]);
    expect((await listUsers("c@", "all", 50, 0)).rows.map((r) => r.id)).toEqual([2]);
    expect((await listUsers("", "all", 50, 0)).rows.find((r) => r.id === 3)?.jobs).toBe(1);
  });
});
