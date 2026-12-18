/**
 * The board's Google service-account key (GOOGLE_KEY_PLAN.md step 1): one key per board for every Google call, Search Console
 * (the Worker secret of the same name, put by ops/secrets-put.mjs) and the Indexing API (switched by GOOGLE_INDEXING_ENABLED).
 *
 * GOOGLE_SERVICE_JSON in .env is the path of the key file (`~` allowed); the root .env gives the default, a board's .env overrides
 * it. Empty means no Google work for the board. The key file stays on the host; only secrets-put sends its JSON to the Worker.
 */
import { createSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';

/** Names this variable replaced: a .env that still sets one is stopped with a message, never silently ignored. */
const OLD_NAMES = ['GOOGLE_ANALYTICS_KEY_FILE', 'GOOGLE_KEY_FILE', 'GOOGLE_INDEXING_JSON'];

/** The key file's path (with `~` expanded), or '' when GOOGLE_SERVICE_JSON is empty. Throws on an old name, JSON or a missing file. */
export function googleKeyFile(vars) {
  const old = OLD_NAMES.filter((n) => vars[n]);
  if (old.length) throw new Error(`${old.join(', ')}: replaced by GOOGLE_SERVICE_JSON (the key file's path); remove from .env (GOOGLE_KEY_PLAN.md)`);
  const value = (vars.GOOGLE_SERVICE_JSON ?? '').trim();
  if (!value) return '';
  if (value.startsWith('{')) throw new Error("GOOGLE_SERVICE_JSON holds JSON: set it to the key file's path instead");
  const file = value.replace(/^~(?=\/|$)/, os.homedir());
  if (!existsSync(file)) throw new Error(`GOOGLE_SERVICE_JSON: ${value} not found on this host`);
  return file;
}

/** The parsed key ({ client_email, private_key, … }), or null when GOOGLE_SERVICE_JSON is empty. */
export function googleKey(vars) {
  const file = googleKeyFile(vars);
  if (!file) return null;
  let key;
  try {
    key = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('GOOGLE_SERVICE_JSON: the key file is not JSON');
  }
  if (!key.client_email || !key.private_key) throw new Error('GOOGLE_SERVICE_JSON: no client_email or private_key in the key file');
  return key;
}

/**
 * The Indexing API is a separate choice (owner, 2026-12-18): a board with a key always gets Search Console, but sends
 * URLs to the Indexing API only with GOOGLE_INDEXING_ENABLED=true (default off).
 */
export function googleIndexingEnabled(vars) {
  return (vars.GOOGLE_INDEXING_ENABLED ?? '').trim() === 'true';
}

const b64 = (x) => Buffer.from(x).toString('base64url');

/** An access token for one Google API `scope` from a key (googleKey()): a service account's JWT exchanged at Google's token endpoint. */
export async function googleToken(key, scope) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64(JSON.stringify({ iss: key.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${sig}` }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(`Google token: ${res.status} ${data.error_description ?? data.error ?? ''}`);
  return data.access_token;
}
