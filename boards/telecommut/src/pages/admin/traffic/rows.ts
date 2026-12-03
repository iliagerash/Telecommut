/** GET /admin/traffic/rows?by=ip|prefix|asn|ua&value=…&w=today|yesterday: a drill-down, as an HTML table fragment. */
import { readHost } from '@/lib/admin/hosts';
import type { APIRoute } from 'astro';
import { drillDown, windows } from '@telecommut/traffic/analyzer.ts';
import { cfAccess } from '@/lib/admin/analytics';
import { country } from '@/lib/site';

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const GET: APIRoute = async ({ url }) => {
  const access = cfAccess();
  const by = url.searchParams.get('by');
  const value = (url.searchParams.get('value') ?? '').slice(0, 300);
  if (!access || !value || !['ip', 'prefix', 'asn', 'ua'].includes(by ?? '')) return new Response('<small class="muted">not available</small>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const w = windows(readHost(url, country))[url.searchParams.get('w') === 'yesterday' ? 'yesterday' : 'today'];
  try {
    const rows = await drillDown(access, country.board, by as 'ip' | 'prefix' | 'asn' | 'ua', value, w, 200);
    const html = `<table><thead><tr><th>Time</th><th>IP</th><th>Country</th><th>Request</th><th class="num">Status</th><th>Referer · utm</th><th>Ads</th><th>Cache</th><th>UA</th></tr></thead><tbody>${rows
      .map((r) => `<tr><td>${esc(String(r.timestamp).slice(11, 19))}</td><td>${esc(r.ip)}</td><td>${esc(r.country)}</td><td class="wrap"><small>${esc(r.method)} ${esc(r.path)}</small></td><td class="num">${esc(r.status)}</td><td><small>${esc(r.referer)}${r.utm ? ` · ${esc(r.utm)}` : ''}</small></td><td><small>${esc(r.ads)} ${esc(r.reason)}</small></td><td><small>${esc(r.cache)}</small></td><td class="wrap"><small>${esc(String(r.ua).slice(0, 120))}${r.crawler ? ` · ${esc(r.crawler)}` : ''}</small></td></tr>`)
      .join('')}</tbody></table>${rows.length >= 200 ? '<p><small class="muted">first 200 rows</small></p>' : ''}`;
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  } catch (err) {
    return new Response(`<small class="bad">${esc(err instanceof Error ? err.message : err)}</small>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
};
