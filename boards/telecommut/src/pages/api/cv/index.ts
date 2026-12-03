/** POST /api/cv: CV upload (multipart "file") → parse token. Signed-in candidates only. */
import type { APIRoute } from "astro";

import { getSession, sameOrigin } from "@/auth";
import { CvError } from "@/lib/cv/parse";
import { startCvParse } from "@/lib/cv/service";
import { json } from "@/lib/internal";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!sameOrigin(request)) return json(403, { error: "forbidden" });
  const session = await getSession(request);
  if (!session) return json(401, { error: "login" });
  const file = (await request.formData().catch(() => null))?.get("file");
  if (!(file instanceof File) || file.size === 0) return json(400, { error: "unsupported" });
  try {
    // `astro dev` runs no queue consumer, so it parses in the request.
    const token = await startCvParse({ userId: Number(session.user.id), file, inline: import.meta.env.DEV });
    return json(202, { token });
  } catch (err) {
    if (err instanceof CvError) return json(422, { error: err.code });
    console.error("cv upload failed", err);
    return json(500, { error: "failed" });
  }
};
