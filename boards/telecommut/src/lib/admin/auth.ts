/** Response headers of every /admin response, and the plain 404 for the admin's own endpoints. */
export const ADMIN_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  // same-origin, not no-referrer: no-referrer makes browsers send `Origin: null` on form posts, which the Origin check rejects.
  "referrer-policy": "same-origin",
};

export function adminNotFound(): Response {
  return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", ...ADMIN_HEADERS } });
}
