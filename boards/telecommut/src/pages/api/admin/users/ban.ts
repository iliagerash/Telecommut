import type { APIRoute } from "astro";

import { banUser } from "@/lib/accounts";
import { logAction } from "@/lib/admin/data";
import { purgeJobPages } from "@/lib/purge";

export const prerender = false;

/** The Ban column of the Jobs and Resumes admin pages (the middleware has checked the admin). */
export const POST: APIRoute = async ({ request, locals }) => {
  const formData = await request.formData();
  const userId = Number.parseInt(String(formData.get("user_id") ?? "").trim(), 10);
  const returnTo = String(formData.get("return_to") ?? "/admin/users").trim() || "/admin/users";
  const back = (query: string) => new Response(null, { status: 303, headers: { location: `${returnTo.split("?")[0]}?${query}` } });
  if (!Number.isFinite(userId) || userId <= 0) return back("error=Invalid+user");

  const result = await banUser(userId);
  if (!result.ok) return back(`error=${encodeURIComponent(result.detail)}`);
  await logAction(locals.admin ?? "", "user_ban", `user:${userId}`, result);
  await purgeJobPages();
  return back(`success=${encodeURIComponent("User banned")}`);
};
