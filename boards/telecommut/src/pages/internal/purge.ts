/** POST /internal/purge: purge cached pages by tag. Body {"tags":["home","jobs"]}; no body purges the whole board. Bearer INTERNAL_API_TOKEN. */
import type { APIRoute } from "astro";

import { authorize, json } from "@/lib/internal";
import { purgeTags } from "@/lib/purge";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const denied = authorize(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { tags?: unknown };
  const tags = Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === "string" && /^[a-z0-9:_-]{1,80}$/i.test(t)) : ["all"];
  return json(200, await purgeTags(tags.length ? tags : ["all"]));
};
