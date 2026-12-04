import type { APIRoute } from "astro";

import { getSession } from "@/auth";
import { deleteAccount } from "@/lib/accounts";
import { purgeJobPages } from "@/lib/purge";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.session?.id || !session.user?.id) {
    return new Response(JSON.stringify({ message: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  await deleteAccount(Number(session.user.id));
  await purgeJobPages();

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
