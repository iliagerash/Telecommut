/**
 * GET /admin/traffic/asn-prompt?asn=…&org=… (ADMIN_FIXES_PLAN.md §6.2): a prompt
 * to paste into an AI assistant, asking whether challenging the whole ASN is
 * safe, with up to 100 of its request rows from yesterday and from today.
 * Ported from Workus (AdminTrafficController::generateAsnPrompt), which read nginx logs.
 */
import type { APIRoute } from 'astro';
import { aeQuery } from '@telecommut/traffic/ae.ts';
import { DATASET, drillDown, windows } from '@telecommut/traffic/analyzer.ts';
import { COL, sqlString } from '@telecommut/traffic/record.ts';
import { adminJson } from '@/lib/admin/ajax';
import { cfAccess } from '@/lib/admin/analytics';
import { country } from '@/lib/site';

type Row = Record<string, string | number>;

const line = (r: Row) =>
  [String(r.timestamp).slice(0, 19), r.ip, r.country, `${r.method} ${r.path}`, r.status, r.referer ? `ref=${r.referer}` : '', r.utm ? `utm=${r.utm}` : '', `"${r.ua}"`]
    .filter((x) => x !== '')
    .join(' ');

export const GET: APIRoute = async ({ url }) => {
  const asn = (url.searchParams.get('asn') ?? '').replace(/^AS/i, '');
  const org = (url.searchParams.get('org') ?? '').slice(0, 120);
  if (!/^\d{1,10}$/.test(asn)) return adminJson({ ok: false, message: 'Invalid ASN.' }, 422);
  const access = cfAccess();
  if (!access) return adminJson({ ok: false, message: 'Analytics not configured (CF_ANALYTICS_TOKEN).' });
  const w = windows();
  const count = async (win: (typeof w)['today']) => {
    const rows = await aeQuery<Row>(access, `
      SELECT sum(_sample_interval) AS n FROM ${DATASET}
       WHERE ${COL.board} = ${sqlString(country.board)} AND ${COL.asn} = ${sqlString(asn)}
         AND timestamp >= toDateTime(${sqlString(win.from)}) AND timestamp < toDateTime(${sqlString(win.to)})`);
    return Number(rows[0]?.n ?? 0);
  };
  try {
    const [yRows, tRows, yCount, tCount] = await Promise.all([
      drillDown(access, country.board, 'asn', asn, w.yesterday, 100),
      drillDown(access, country.board, 'asn', asn, w.today, 100),
      count(w.yesterday),
      count(w.today),
    ]);
    const label = `${asn}${org ? ` (${org})` : ''}`;
    const prompt = `I have suspicious activity in my website's request logs from ASN ${label}.
My website is a job board (${country.domain}).
Is it safe to apply a Cloudflare Managed Challenge to this entire ASN?
Please analyze the log entries below and advise.

Consider:
- Is this a datacenter/hosting ASN or a residential/ISP ASN?
- Could challenging this ASN block legitimate job seekers?
- What percentage of traffic from this ASN looks automated vs human?

Each line: time (UTC), IP, country, request, status, referer, utm_source, user agent.

Yesterday log entries (${yCount} total, showing ${Math.min(100, yRows.length)}):
${yRows.map(line).join('\n') || '(none)'}

Today log entries (${tCount} total, showing ${Math.min(100, tRows.length)}):
${tRows.map(line).join('\n') || '(none)'}
`;
    return adminJson({ ok: true, prompt, asn, yesterday: yCount, today: tCount });
  } catch (err) {
    return adminJson({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
};
