import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";

import { getSession } from "@/auth";
import { getRequestDb } from "@/db/request";
import { authUsers, jobs, loginTokens, resumes, sessions } from "@/db/schema";
import { deleteMedia, extractMediaKeyFromUrl } from "@/services/profile/images";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const session = await getSession(request);
  if (!session?.session?.id || !session.user?.id) {
    return new Response(JSON.stringify({ message: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const userId = Number(session.user.id);
  const email = String(session.user.email ?? "").trim().toLowerCase();
  const db = getRequestDb(locals);

  const [existingUser] = await db.select().from(authUsers).where(eq(authUsers.id, userId)).limit(1);
  const existingImageKey = extractMediaKeyFromUrl(existingUser?.image);
  if (existingImageKey) {
    await deleteMedia(existingImageKey);
  }

  await db.delete(resumes).where(eq(resumes.userId, userId));
  await db.delete(jobs).where(eq(jobs.userId, userId));
  await db.delete(sessions).where(eq(sessions.userId, userId));
  if (email.length > 0) {
    await db.delete(loginTokens).where(eq(loginTokens.email, email));
  }
  await db.delete(authUsers).where(eq(authUsers.id, userId));

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
