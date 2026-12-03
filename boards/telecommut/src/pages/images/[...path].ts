import type { APIRoute } from "astro";

import { bindings } from "@/lib/env";
import { resolveMediaKey } from "@/services/profile/images";

export const prerender = false;

const CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

export const GET: APIRoute = async ({ params }) => {
  const pathParam = String(params.path ?? "").trim();
  if (!pathParam) {
    return new Response("Not found", { status: 404 });
  }

  let key: string;
  try {
    key = resolveMediaKey(`images/${pathParam}`);
  } catch {
    return new Response("Not found", { status: 404 });
  }

  // Restrict serving to profile image folders only.
  if (!key.startsWith("images/candidates/") && !key.startsWith("images/employers/")) {
    return new Response("Not found", { status: 404 });
  }

  const object = await bindings().FILES.get(key);
  if (!object) {
    return new Response("Not found", { status: 404 });
  }

  const extension = key.split(".").pop()?.toLowerCase() ?? "";
  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": object.httpMetadata?.contentType ?? CONTENT_TYPES[extension] ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      etag: object.httpEtag,
    },
  });
};
