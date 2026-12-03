/** Shared helpers for /internal/* endpoints (the ops scripts only). */
import { readEnv } from "@/lib/env";

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
  });

function sameToken(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Checks `Authorization: Bearer <INTERNAL_API_TOKEN>`. Returns an error response, or null when allowed.
 * Without a configured token the endpoints don't exist (404).
 */
export function authorize(request: Request): Response | null {
  const token = readEnv("INTERNAL_API_TOKEN");
  if (!token) return json(404, { error: "not found" });
  return sameToken(request.headers.get("authorization") ?? "", `Bearer ${token}`) ? null : json(401, { error: "unauthorized" });
}
