#!/usr/bin/env node
/**
 * Sends the board's home and hub pages that Bingbot hasn't visited, or not for --days days (default 7), to IndexNow
 * (SEO_AIO_PLAN.md, owner 2026-12-19). The hub pages are seo_pages' rows (home, categories, regions, cities and their
 * combinations: the sitemap's hub URLs, kept in sync nightly); the Worker stamps seo_pages.bing_crawled_at on each verified
 * Bingbot visit (lib/edge/crawl-stamps.ts). Job pages are left out: the importer pings those itself.
 *
 *   pnpm hubs:indexnow --board us [--days 7] [--dry-run]
 *   pnpm hubs:indexnow --all [--days 7] [--dry-run]          every launched job board
 *   pnpm hubs:indexnow --only us,gb
 *
 * Reads D1 with wrangler (--remote), so run it where wrangler is logged in (the Mac). A path of the form //<host>/ (a city's or
 * country's own home on a multi-host board) is that host's URL; any other path goes on the board's PUBLIC_APP_URL. --dry-run
 * prints the counts and a few URLs, sends nothing. Progress: boards done/total, elapsed, ETA.
 */
import { spawnSync } from 'node:child_process';
import { boardArg, jobBoards, loadEnv, onlyArg, progress } from './lib/env.mjs';
import { pingIndexNow } from './lib/indexnow.mjs';

const argv = process.argv.slice(2);
const option = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const dryRun = argv.includes('--dry-run');
const days = Number(option('days', 7));
if (!(days >= 0)) throw new Error('--days takes a number of days');
const boards = argv.includes('--all') ? jobBoards() : (onlyArg(argv) ?? [boardArg(argv)]);
const cutoff = `${new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19)}Z`;

/** A read on the board's D1 (wrangler, --remote). */
function d1Read(board, sql) {
  const res = spawnSync('pnpm', ['exec', 'wrangler', 'd1', 'execute', 'DB', '--remote', '--json', '--command', sql], {
    cwd: board.path, encoding: 'utf8', env: { ...process.env, CI: '1' }, maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`wrangler d1 execute failed:\n${(res.stderr || res.stdout).slice(-600)}`);
  return JSON.parse(res.stdout)[0]?.results ?? [];
}

const started = Date.now();
let total = 0;
let failed = 0;
for (const [i, board] of boards.entries()) {
  const label = `${progress(i, boards.length, started)} · ${board.name}`;
  try {
    const vars = loadEnv(board, { dev: false });
    const origin = new URL(vars.PUBLIC_APP_URL).origin;
    const rows = d1Read(board, `SELECT path, bing_crawled_at FROM seo_pages WHERE bing_crawled_at IS NULL OR bing_crawled_at < '${cutoff}' ORDER BY path`);
    const never = rows.filter((r) => !r.bing_crawled_at).length;
    const urls = rows.map((r) => (r.path.startsWith('//') ? `https:${r.path}` : `${origin}${r.path}`));
    const what = `${urls.length} hub pages (${never} never visited by Bingbot, ${urls.length - never} not in ${days} days)`;
    if (dryRun || !urls.length) {
      console.log(`${label}: ${what}${dryRun ? ' (dry run: nothing sent)' : ''}`);
      if (dryRun) for (const u of urls.slice(0, 5)) console.log(`    ${u}`);
      continue;
    }
    const result = await pingIndexNow(vars, urls);
    if (result.error || result.skipped) {
      failed++;
      console.log(`${label}: ${what}, sent ${result.sent}: ${result.error ?? result.skipped}`);
    } else {
      total += result.sent;
      console.log(`${label}: ${what}, sent ${result.sent}`);
    }
  } catch (err) {
    failed++;
    console.log(`${label}: FAILED (${err instanceof Error ? err.message.split('\n')[0] : err})`);
  }
}
console.log(`done ${progress(boards.length, boards.length, started)}: ${total} URLs sent${failed ? `, ${failed} board(s) failed` : ''}`);
if (failed) process.exit(1);
