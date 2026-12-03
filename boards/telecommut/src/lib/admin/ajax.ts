/**
 * Admin POSTs answered as JSON for scripts/admin.ts (ADMIN_FIXES_PLAN.md §1.1).
 * A page handles its POST as before and, when the request asked for JSON,
 * returns `adminJson(...)` instead of rendering; a plain form post (no script)
 * still gets the rendered page with the message.
 */
import { ADMIN_HEADERS } from '@/lib/admin/auth';

export interface AdminResult {
  ok: boolean;
  message?: string;
  /** The script reloads the page instead of refreshing parts of it. */
  reload?: boolean;
  redirect?: string;
  [extra: string]: unknown;
}

export const wantsJson = (request: Request) => (request.headers.get('accept') ?? '').includes('application/json');

export function adminJson(result: AdminResult, status = 200): Response {
  return new Response(JSON.stringify(result), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_HEADERS },
  });
}
