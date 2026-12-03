#!/usr/bin/env node
/**
 * Purges the board's cached pages through the Worker's internal API (the same purge the app runs after a job changes).
 *   node ops/purge.mjs                  the whole board (tag `all`)
 *   node ops/purge.mjs home jobs        only these tags (home, jobs, job-<id>, category-<slug>, static)
 *   node ops/purge.mjs --base https://telecommut.<account>.workers.dev   another base URL (the test Worker)
 * The Worker needs the secrets INTERNAL_API_TOKEN and CF_PURGE_TOKEN.
 */
import { getBoard, loadEnv } from './lib/env.mjs';

const argv = process.argv.slice(2);
const baseAt = argv.indexOf('--base');
const base = baseAt >= 0 ? argv[baseAt + 1] : null;
const tags = argv.filter((a, i) => !a.startsWith('--') && i !== baseAt + 1);
const vars = loadEnv(getBoard('telecommut'), { dev: false });
const url = (base ?? vars.PUBLIC_APP_URL).replace(/\/+$/, '');

const res = await fetch(`${url}/internal/purge`, {
  method: 'POST',
  headers: { authorization: `Bearer ${vars.INTERNAL_API_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify({ tags: tags.length ? tags : ['all'] }),
}).catch((err) => ({ ok: false, status: err.message, text: async () => '' }));
console.log(`${url}: ${res.ok ? 'purged' : `FAILED (${res.status})`} ${tags.length ? tags.join(', ') : 'all'}`);
if (res.ok) console.log(await res.text());
process.exit(res.ok ? 0 : 1);
