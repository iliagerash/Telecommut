/**
 * The visit cookie (JBP §7.1): a short-lived first-party cookie that says a page of this site was served to this
 * browser in the last 30 minutes, renewed on each page view. Signed (HMAC-SHA256), so a scraper can't forge one. A
 * referer on the board's own host without it is not a browser that followed a link (gate.ts rule 3).
 *
 * It's set by the Worker after the cache read, so cached pages never carry Set-Cookie. It identifies nothing (a random
 * id plus a flag), for fraud prevention. The flag once held the landing decision ("e"/"n", removed 2026-12-15); both
 * still read as a valid cookie, and new ones carry "e".
 */

export const VISIT_COOKIE = '__Host-jd_v';
export const VISIT_SECONDS = 30 * 60;

const enc = new TextEncoder();
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const keys = new Map<string, Promise<CryptoKey>>();
function key(secret: string): Promise<CryptoKey> {
  let k = keys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey('raw', enc.encode(`visit|${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keys.set(secret, k);
  }
  return k;
}

async function sign(secret: string, payload: string): Promise<string> {
  return b64(await crypto.subtle.sign('HMAC', await key(secret), enc.encode(payload))).slice(0, 22);
}

/** Whether a Cookie header carries a valid visit cookie of ours. */
export async function readVisit(cookieHeader: string | null, secret: string): Promise<boolean> {
  const raw = new RegExp(`(?:^|;\\s*)${VISIT_COOKIE.replace(/[-]/g, '\\-')}=([^;]+)`).exec(cookieHeader ?? '')?.[1];
  if (!raw) return false;
  const [id, flag, mac] = raw.split('.');
  if (!id || (flag !== 'e' && flag !== 'n') || !mac) return false;
  return (await sign(secret, `${id}.${flag}`)) === mac;
}

/** A Set-Cookie value (a new random id each time is fine: nothing joins on it). */
export async function visitCookie(secret: string): Promise<string> {
  const id = b64(crypto.getRandomValues(new Uint8Array(9)));
  const flag = 'e';
  return `${VISIT_COOKIE}=${id}.${flag}.${await sign(secret, `${id}.${flag}`)}; Max-Age=${VISIT_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
