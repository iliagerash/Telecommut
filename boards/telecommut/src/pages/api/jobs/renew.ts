import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";

import { getSession } from "@/auth";
import { changedRows } from "@/db";
import { getRequestDb } from "@/db/request";
import { jobs } from "@/db/schema";
import { purgeJobPages } from "@/lib/purge";
import { appendNotice, jobNow, resolveRelativeReturnTo } from "@/services/jobs/form";
import { resolveNormalizedUserRoleFromRecord } from "@/services/users/role-adapter";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const session = await getSession(request);
  if (!session?.session?.id || !session.user?.id) {
    return new Response(null, {
      status: 302,
      headers: { location: "/auth/login?next=/app/jobs/list" },
    });
  }

  if (resolveNormalizedUserRoleFromRecord(session.user) === "candidate") {
    return new Response(null, {
      status: 302,
      headers: { location: "/errors/403" },
    });
  }

  const formData = await request.formData();
  const jobId = Number.parseInt(String(formData.get("job_id") ?? ""), 10);
  const returnTo = resolveRelativeReturnTo(String(formData.get("return_to") ?? ""), "/app/jobs/list");

  if (!Number.isFinite(jobId) || jobId <= 0) {
    return new Response(null, {
      status: 303,
      headers: { location: appendNotice(returnTo, "error", "Invalid job.") },
    });
  }

  const db = getRequestDb(locals);
  const updated = await db
    .update(jobs)
    .set({ updatedAt: jobNow() })
    .where(and(eq(jobs.id, jobId), eq(jobs.userId, Number(session.user.id))));

  if (changedRows(updated) === 0) {
    return new Response(null, {
      status: 303,
      headers: { location: appendNotice(returnTo, "error", "Job not found.") },
    });
  }

  await purgeJobPages([jobId]);

  return new Response(null, {
    status: 303,
    headers: { location: appendNotice(returnTo, "success", "Job renewed successfully.") },
  });
};
