/** GET /api/cv/<token>: parse status; when done, the fields for a new resume (handed out once). */
import type { APIRoute } from "astro";

import { getSession } from "@/auth";
import { bindings } from "@/lib/env";
import { getCvParse } from "@/lib/cv/service";
import { resumeFromCv } from "@/lib/cv/resume";
import { json } from "@/lib/internal";

export const prerender = false;

export const GET: APIRoute = async ({ params, request }) => {
  const session = await getSession(request);
  if (!session) return json(401, { error: "login" });
  const result = await getCvParse(params.token ?? "", Number(session.user.id));
  if (result.status !== "done" || !result.cv) return json(200, { status: result.status, error: result.error });

  const db = bindings().DB;
  const [cats, contracts] = await db.batch<{ id?: number; code?: string }>([db.prepare("SELECT id FROM categories"), db.prepare("SELECT code FROM contracts")]);
  const resume = resumeFromCv(
    result.cv,
    cats.results.map((r) => Number(r.id)),
    contracts.results.map((r) => String(r.code)),
  );
  return json(200, { status: "done", resume, name: result.cv.name });
};
