/**
 * The visit cookie (JBP §7.1): a short-lived first-party cookie holding the
 * landing decision ("eligible" / "ineligible") for 30 minutes, renewed on each
 * page view. Signed (HMAC-SHA256), so a scraper can't forge an eligible visit,
 * and an own-site referer without it counts as a landing (no ads).
 *
 * It's set by the Worker after the cache read, so cached pages never carry
 * Set-Cookie. It identifies nothing but the visit's ad state (a random id plus
 * the flag), for fraud prevention.
 */
import type { VisitState } from './gate.ts';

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

/** The state from a Cookie header, or null when missing or not ours. */
export async function readVisit(cookieHeader: string | null, secret: string): Promise<VisitState | null> {
  const raw = new RegExp(`(?:^|;\\s*)${VISIT_COOKIE.replace(/[-]/g, '\\-')}=([^;]+)`).exec(cookieHeader ?? '')?.[1];
  if (!raw) return null;
  const [id, flag, mac] = raw.split('.');
  if (!id || (flag !== 'e' && flag !== 'n') || !mac) return null;
  if ((await sign(secret, `${id}.${flag}`)) !== mac) return null;
  return flag === 'e' ? 'eligible' : 'ineligible';
}

/** A Set-Cookie value for the state (a new random id each time is fine: nothing joins on it). */
export async function visitCookie(state: VisitState, secret: string): Promise<string> {
  const id = b64(crypto.getRandomValues(new Uint8Array(9)));
  const flag = state === 'eligible' ? 'e' : 'n';
  return `${VISIT_COOKIE}=${id}.${flag}.${await sign(secret, `${id}.${flag}`)}; Max-Age=${VISIT_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
