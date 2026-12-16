#!/usr/bin/env node
/**
 * One-off backfill of the crawl stamps from Analytics Engine (D1_OPTIMIZATION_PLAN.md step 8 item 3). The Worker stamps them from
 * its deploy on (boards/telecommut/src/lib/edge/crawl-stamps.ts); this fills what happened before, from the Worker's own request rows (kept 3 months,
 * which reach back to each board's move to Workers):
 *   - seo_pages.bing_crawled_at: the latest verified Bingbot visit (HTTP 200) of each hub page, where it is newer than the stored one;
 *   - jobs.google_crawled / google_crawled_at, bing_crawled / bing_crawled_at (Laravel's columns, Unix seconds): the first verified
 *     Googlebot and Bingbot visit (200 or 304) of each live job page (/jobs/<id>), where the flag is still 0.
 * Safe to run again: it never overwrites a newer hub date or a job already marked crawled.
 *
 *   node ops/backfill-crawls.mjs [--board <name>] [--dry-run]     (all job boards without --board; --dry-run: counts only)
 *
 * Needs CLOUDFLARE_ACCOUNT_ID and CF_ANALYTICS_TOKEN in the root .env, and wrangler signed in (or CLOUDFLARE_API_TOKEN) for D1.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boardArg, fmtDuration, jobBoards, loadEnv, progress } from './lib/env.mjs';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const boards = argv.includes('--board') ? [boardArg(argv)] : jobBoards();
/** The board's TRAFFIC dataset, from its wrangler.jsonc (the Worker's one row per request). */
const dataset = (board) => {
  const m = /"binding": "TRAFFIC", "dataset": "([^"]+)"/.exec(readFileSync(path.join(board.path, 'wrangler.jsonc'), 'utf8'));
  if (!m) throw new Error(`${board.dir}/wrangler.jsonc: no TRAFFIC dataset`);
  return m[1];
};
const PER_FILE = 1000;
const tmp = mkdtempSync(path.join(tmpdir(), 'backfill-crawls-'));
const started = Date.now();

/** Analytics Engine SQL. */
async function ae(vars, sql) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${vars.CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql`, {
    method: 'POST', headers: { authorization: `Bearer ${vars.CF_ANALYTICS_TOKEN}` }, body: `${sql} FORMAT JSON`,
  });
  if (!res.ok) throw new Error(`Analytics Engine: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()).data ?? [];
}

/** A read on the board's D1. */
function d1Read(board, sql) {
  const res = spawnSync('pnpm', ['exec', 'wrangler', 'd1', 'execute', 'DB', '--remote', '--json', '--command', sql], {
    cwd: board.path, encoding: 'utf8', env: { ...process.env, CI: '1' }, maxBuffer: 256 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`wrangler d1 execute failed:\n${(res.stderr || res.stdout).slice(-800)}`);
  return JSON.parse(res.stdout)[0]?.results ?? [];
}

/** Statements in files of PER_FILE, with a progress line. */
function d1Write(board, statements, label) {
  const t0 = Date.now();
  for (let i = 0; i < statements.length; i += PER_FILE) {
    const file = path.join(tmp, `${board.name}-${label}-${i}.sql`);
    writeFileSync(file, statements.slice(i, i + PER_FILE).join('\n'));
    const res = spawnSync('pnpm', ['exec', 'wrangler', 'd1', 'execute', 'DB', '--remote', '--file', file], {
      cwd: board.path, encoding: 'utf8', env: { ...process.env, CI: '1' }, maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status !== 0) throw new Error(`wrangler d1 execute --file failed:\n${(res.stderr || res.stdout).slice(-800)}`);
    process.stdout.write(`\r    ${label}: ${progress(Math.min(i + PER_FILE, statements.length), statements.length, t0)} statements   `);
  }
  if (statements.length) process.stdout.write('\n');
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
/** "2026-12-16 15:04:44" → "2026-12-16T15:04:44Z" */
const iso = (t) => `${String(t).replace(' ', 'T').slice(0, 19)}Z`;
const verified = (bot) => `blob13 = ${q(bot)} AND blob12 != ''`;

let n = 0;
for (const board of boards) {
  n++;
  console.log(`${progress(n - 1, boards.length, started)} ${board.name}`);
  const vars = loadEnv(board);
  if (!vars.CLOUDFLARE_ACCOUNT_ID || !vars.CF_ANALYTICS_TOKEN) {
    console.log('  skipped: CLOUDFLARE_ACCOUNT_ID or CF_ANALYTICS_TOKEN missing');
    continue;
  }
  const where = `index1 = ${q(board.name)}`;
  const DATASET = dataset(board);

  // Hub pages: the key is the path, or `//<host><path>` on a city or country host (lib/seo/hubs.ts).
  const stored = new Map(d1Read(board, 'SELECT path, bing_crawled_at FROM seo_pages').map((r) => [r.path, r.bing_crawled_at]));
  const multiHost = [...stored.keys()].some((k) => k.startsWith('//'));
  const paths = [...new Set([...stored.keys()].map((k) => (k.startsWith('//') ? k.replace(/^\/\/[^/]+/, '') : k)))];
  const hubDates = new Map();
  // Analytics Engine takes at most 10,000 characters of SQL: the paths go in batches of about 8,000.
  const batches = [[]];
  for (const p of paths) {
    const last = batches[batches.length - 1];
    if (last.length && last.join(', ').length + p.length > 8000) batches.push([p]);
    else last.push(p);
  }
  for (const batch of batches.filter((b) => b.length)) {
    const rows = await ae(vars, `SELECT blob18 AS host, blob7 AS path, max(timestamp) AS last FROM ${DATASET}
      WHERE ${where} AND ${verified('Bingbot')} AND double1 = 200 AND blob7 IN (${batch.map(q).join(', ')})
      GROUP BY host, path`);
    for (const r of rows) {
      const hostKey = `//${r.host}${r.path}`;
      const key = stored.has(hostKey) ? hostKey : (!multiHost || String(r.host).startsWith('www.')) && stored.has(r.path) ? r.path : null;
      if (!key) continue;
      const at = iso(r.last);
      if (!hubDates.has(key) || hubDates.get(key) < at) hubDates.set(key, at);
    }
  }
  const hubUpdates = [...hubDates].filter(([k, at]) => !stored.get(k) || stored.get(k) < at)
    .map(([k, at]) => `UPDATE seo_pages SET bing_crawled_at = ${q(at)} WHERE path = ${q(k)} AND (bing_crawled_at IS NULL OR bing_crawled_at < ${q(at)});`);
  console.log(`  hub pages: ${stored.size} tracked, ${hubDates.size} visited by Bingbot, ${hubUpdates.length} to update`);

  // Job pages (/jobs/<id>): the first verified visit per job. Only jobs whose flag is still 0 get a statement (one read of jobs).
  const empty = { google_crawled: new Set(), bing_crawled: new Set() };
  for (const r of d1Read(board, 'SELECT id, google_crawled = 0 AS g, bing_crawled = 0 AS b FROM jobs')) {
    if (r.g) empty.google_crawled.add(r.id);
    if (r.b) empty.bing_crawled.add(r.id);
  }
  const jobUpdates = [];
  for (const [bot, col] of [['Googlebot', 'google_crawled'], ['Bingbot', 'bing_crawled']]) {
    const rows = await ae(vars, `SELECT blob7 AS path, min(timestamp) AS first FROM ${DATASET}
      WHERE ${where} AND ${verified(bot)} AND blob8 = 'job' AND (double1 = 200 OR double1 = 304) GROUP BY path LIMIT 1000000`);
    const first = new Map();
    for (const r of rows) {
      const id = Number(/^\/jobs\/(\d+)\/?$/.exec(r.path)?.[1]);
      if (!id) continue;
      const at = iso(r.first);
      if (!first.has(id) || first.get(id) > at) first.set(id, at);
    }
    let todo = 0;
    for (const [id, at] of first) {
      if (!empty[col].has(id)) continue;
      todo++;
      jobUpdates.push(`UPDATE jobs SET ${col} = 1, ${col}_at = ${Math.floor(Date.parse(at) / 1000)} WHERE id = ${id} AND ${col} = 0;`);
    }
    console.log(`  ${bot}: ${first.size} job pages visited, ${todo} live jobs to date`);
  }

  if (dryRun) {
    console.log('  dry run: nothing written');
    continue;
  }
  d1Write(board, hubUpdates, 'hubs');
  d1Write(board, jobUpdates, 'jobs');
}
rmSync(tmp, { recursive: true, force: true });
console.log(`Done in ${fmtDuration(Date.now() - started)}${dryRun ? ' (dry run)' : ''}.`);
