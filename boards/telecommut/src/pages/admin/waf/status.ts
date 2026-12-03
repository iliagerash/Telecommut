/** GET /admin/waf/status: a stamp that changes when the zone's WAF changed through the tool (the Traffic page polls it every 60 s). */
import type { APIRoute } from 'astro';
import { stamp } from '@telecommut/traffic/waf/service.ts';
import { wafContext, wafMissing } from '@/lib/admin/waf';

export const GET: APIRoute = async ({ locals }) => {
  const body = wafMissing() ? { stamp: 'off' } : { stamp: await stamp(await wafContext(locals.admin ?? '')).catch(() => 'error') };
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
};
