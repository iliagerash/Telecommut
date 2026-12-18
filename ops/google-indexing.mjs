#!/usr/bin/env node
/**
 * Google's Indexing API, once a day per board (SEO_AIO_PLAN.md step 11, 2.8 item 3): the day's jobs from the board's
 * /internal/indexing (its rules: not fetched by Google yet, the most time left, complete postings first, spread over employers,
 * cities and categories) go to Google as URL_UPDATED with the board's own service account; the accepted ones are stamped so none
 * is sent twice. Never URL_DELETED (owner, 2026-12-18): Google drops expired jobs by 410, validThrough and unavailable_after.
 *
 *   node ops/google-indexing.mjs --board telecommut --remote [--limit 200] [--dry-run]
 *
 * Runs only with GOOGLE_INDEXING_ENABLED=true and the board's key in GOOGLE_SERVICE_JSON (GOOGLE_KEY_PLAN.md); otherwise it says
 * so and exits 0 (cron-safe). One account per board and 200 URLs a day: Google's quota per project. A 403 (the account isn't an
 * owner of the Search Console property) or 429 (quota) stops the run for the board; what was sent before it is still stamped.
 * --dry-run fetches the day's jobs and prints them, sends nothing. Progress: done/total, elapsed, ETA.
 */
import { boardArg, loadEnv } from './lib/env.mjs';
import { googleIndexingEnabled, googleKey, googleToken } from './lib/google-key.mjs';

const argv = process.argv.slice(2);
const option = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const dryRun = argv.includes('--dry-run');
const board = boardArg(argv);
const vars = loadEnv(board, { dev: !argv.includes('--remote') });
const limit = Number(option('limit', 200));
const log = (s) => console.log(process.stdout.isTTY ? s : `${new Date().toISOString()} [${board.name}] ${s}`);

if (!googleIndexingEnabled(vars)) {
  log('GOOGLE_INDEXING_ENABLED is not true: nothing to do');
  process.exit(0);
}
const key = googleKey(vars);
if (!key) {
  log('GOOGLE_SERVICE_JSON is not set: nothing to do');
  process.exit(0);
}
if (!vars.INTERNAL_API_TOKEN) throw new Error('INTERNAL_API_TOKEN is not set in .env');

const internal = async (method, body) => {
  const res = await fetch(new URL(`/internal/indexing${method === 'GET' ? `?limit=${limit}` : ''}`, vars.PUBLIC_APP_URL), {
    method, headers: { authorization: `Bearer ${vars.INTERNAL_API_TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} /internal/indexing: ${res.status} ${data.error ?? ''}`);
  return data;
};

const fmt = (ms) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
};
const started = Date.now();
const { jobs, candidates } = await internal('GET');
log(`${jobs.length} jobs chosen of ${candidates} candidates${dryRun ? ' (dry run: nothing sent)' : ''}`);
if (dryRun) {
  for (const j of jobs.slice(0, 20)) log(`  ${j.url}`);
  if (jobs.length > 20) log(`  … and ${jobs.length - 20} more`);
  process.exit(0);
}
if (!jobs.length) process.exit(0);

const token = await googleToken(key, 'https://www.googleapis.com/auth/indexing');
const sent = [];
let failed = 0;
let stopped = null;
const tty = process.stdout.isTTY;
for (const [i, job] of jobs.entries()) {
  const res = await fetch('https://indexing.googleapis.com/v3/urlNotifications:publish', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ url: job.url, type: 'URL_UPDATED' }),
  });
  if (res.ok) sent.push(job.id);
  else if (res.status === 403 || res.status === 429) {
    const body = await res.json().catch(() => ({}));
    stopped = `${res.status} ${body.error?.message ?? ''}`.slice(0, 200);
    break;
  } else failed++;
  if (tty) {
    const elapsed = Date.now() - started;
    const eta = (elapsed / (i + 1)) * (jobs.length - i - 1);
    process.stdout.write(`\r\x1b[2K${i + 1}/${jobs.length} · ${fmt(elapsed)} elapsed · ETA ${fmt(eta)}`);
  }
}
if (tty) process.stdout.write('\r\x1b[2K');
const { stamped } = sent.length ? await internal('POST', { ids: sent }) : { stamped: 0 };
log(`sent ${sent.length}, failed ${failed}${stopped ? `, stopped: ${stopped}` : ''}, stamped ${stamped} (${fmt(Date.now() - started)})`);
if (stopped) process.exit(1);
