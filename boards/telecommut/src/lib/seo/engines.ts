/**
 * Google's URL Inspection API behind /admin/seo, and links to both engines' inspection tools.
 *
 * Google: Search Console URL Inspection API with a service account
 * (GOOGLE_SERVICE_JSON, the key file's JSON, put into the Worker from the path in
 * .env, GOOGLE_KEY_PLAN.md; the account an owner of the board's URL-prefix
 * property https://<board>/). Quota: 2,000 inspections a
 * day and 600 a minute per property.
 * Bing: only the link to Bing Webmaster's URL inspection (its API throttles
 * hard); the last Bingbot crawl is stamped by the Worker (seo_pages.bing_crawled_at, lib/edge/crawl-stamps.ts).
 */

const enc = encodeURIComponent;

/** Bing's page takes `urlToInspect` encoded twice. */
export const bingInspectLink = (siteUrl: string, url: string) =>
  `https://www.bing.com/webmasters/urlinspection?siteUrl=${enc(siteUrl)}&urlToInspect=${enc(enc(url))}`;

// --- Google ---------------------------------------------------------------------------------

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
let token: { value: string; until: number; key: string } | null = null;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

/** An OAuth access token for the service account (signed JWT grant), cached per isolate. */
async function googleToken(serviceJson: string): Promise<string> {
  if (token && token.key === serviceJson && token.until > Date.now() + 60_000) return token.value;
  const sa = JSON.parse(serviceJson) as ServiceAccount;
  if (!sa.client_email || !sa.private_key) throw new Error('GOOGLE_SERVICE_JSON: no client_email or private_key');
  const aud = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64urlText(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud, iat: now, exp: now + 3600 }))}`;
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const res = await fetch(aud, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(sig)}` }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google token: HTTP ${res.status} ${body.error_description ?? body.error ?? ''}`.trim());
  token = { value: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000, key: serviceJson };
  return token.value;
}

export interface GoogleStatus {
  state: string;
  verdict: string;
  crawledAt: string | null;
  link: string | null;
}

/** Asks through the page's own host's URL-prefix property (`https://<host>/`). `link` opens the page in Search Console: its id is a code Google issues, so no link can be built from a URL. */
export async function googleInspect(serviceJson: string, url: string): Promise<GoogleStatus> {
  const res = await fetch('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
    method: 'POST',
    headers: { authorization: `Bearer ${await googleToken(serviceJson)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ inspectionUrl: url, siteUrl: `${new URL(url).origin}/` }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    inspectionResult?: { inspectionResultLink?: string; indexStatusResult?: { coverageState?: string; verdict?: string; lastCrawlTime?: string } };
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`Google: HTTP ${res.status} ${body.error?.message ?? ''}`.trim().slice(0, 300));
  const r = body.inspectionResult?.indexStatusResult ?? {};
  return {
    state: r.coverageState ?? '',
    verdict: r.verdict ?? '',
    crawledAt: r.lastCrawlTime ? r.lastCrawlTime.replace(/\.\d+Z$/, 'Z') : null,
    link: body.inspectionResult?.inspectionResultLink ?? null,
  };
}
