#!/usr/bin/env node
/**
 * Runs a board command with its merged .env settings (PLAN.md §2.1).
 *   pnpm dev --board telecommut        sync .dev.vars, start astro dev
 *   pnpm build --board telecommut      astro build
 *   pnpm preview --board telecommut    build, then run the built Worker locally (port + 100)
 *   pnpm deploy --board telecommut     build, then wrangler deploy with plain vars from .env
 *   pnpm deploy --board telecommut --dry-run   build and show what wrangler would upload
 *   pnpm deploy --board telecommut --test      deploy to <name>.<account>.workers.dev only: the built config loses its routes
 *                                      (the domain keeps serving the old site); wrangler.jsonc is not touched.
 *                                      `--url https://<name>.<account>.workers.dev` makes that the site's own URL (PUBLIC_APP_URL); ads are off
 * `--board` is optional here (one board in the repo).
 * Secrets are never passed here; set them once with `wrangler secret put`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boardArg, getBoard, loadEnv, SECRETS, workerVars } from './lib/env.mjs';
import { syncDevVars } from './env.mjs';

const argv = process.argv.slice(2);
const [command] = argv;
const board = argv.includes('--board') ? boardArg(argv) : getBoard('telecommut');

function run(bin, args) {
  const result = spawnSync(bin, args, { cwd: board.path, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

switch (command) {
  case 'dev':
    syncDevVars(board);
    console.log(`→ http://localhost:${board.port}`);
    run('pnpm', ['exec', 'astro', 'dev', '--port', String(board.port)]);
    break;
  case 'preview':
    // The built Worker under wrangler dev (the cache layer, queues and cron run only here).
    syncDevVars(board);
    run('pnpm', ['exec', 'astro', 'build']);
    run('pnpm', ['exec', 'wrangler', 'dev', '--port', String(board.port + 100)]);
    break;
  case 'build':
    syncDevVars(board);
    run('pnpm', ['exec', 'astro', 'build']);
    break;
  case 'deploy': {
    run('pnpm', ['exec', 'astro', 'build']);
    if (argv.includes('--test')) {
      const file = path.join(board.path, 'dist/server/wrangler.json');
      const conf = JSON.parse(readFileSync(file, 'utf8'));
      delete conf.routes;
      conf.workers_dev = true;
      writeFileSync(file, JSON.stringify(conf));
    }
    const all = workerVars(loadEnv(board));
    if (argv.includes('--test')) {
      // The test Worker is its own site: links, sitemaps and the Google redirect use its URL, and it never shows ads.
      const at = argv.indexOf('--url');
      if (at >= 0) all.PUBLIC_APP_URL = argv[at + 1].replace(/\/+$/, '');
      all.SHOW_ADS = 'false';
    }
    const vars = Object.entries(all).filter(([k]) => !SECRETS.has(k));
    const dry = argv.includes('--dry-run');
    const args = ['exec', 'wrangler', 'deploy', ...(dry ? ['--dry-run'] : []), ...vars.flatMap(([k, v]) => ['--var', `${k}:${v}`])];
    console.log(`${dry ? 'Dry run: ' : ''}deploying ${board.dir} (${board.name}) with ${vars.length} vars (secrets excluded)`);
    run('pnpm', args);
    break;
  }
  default:
    console.error('Usage: node ops/run.mjs <dev|preview|build|deploy> --board <name>');
    process.exit(1);
}
