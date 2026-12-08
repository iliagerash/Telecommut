#!/usr/bin/env node
/**
 * Builds and deploys every board in boards/ (here: telecommut), with progress; the same command as the other repos.
 *
 *   pnpm deploy:all                       deploy
 *   pnpm deploy:all --migrate             first apply D1 migrations (remote)
 *   pnpm deploy:all --purge               purge the cache afterwards (tag `all`, through the Worker)
 *   pnpm deploy:all --only telecommut     a subset (names, domains or unique parts)
 *   pnpm deploy:all --dry-run             build, and show what wrangler would upload
 *
 * Secrets are not touched (set them once with `wrangler secret put`). A failed deploy is retried once.
 */
import { spawnSync } from 'node:child_process';
import { fmtDuration, listBoards, onlyArg, progress, ROOT } from './lib/env.mjs';

const argv = process.argv.slice(2);
const only = onlyArg(argv);
const boards = listBoards().filter((b) => (only ? only.some((o) => o.name === b.name) : !b.pending));
for (const b of listBoards()) if (b.pending && !only) console.log(`${b.dir}: skipped, its databases aren't created yet (PENDING- id in wrangler.jsonc)`);
const dry = argv.includes('--dry-run');

const started = Date.now();
const run = (args) => spawnSync('node', args, { cwd: ROOT, stdio: 'inherit' }).status === 0;

// Telecommut's db-migrate.mjs and purge.mjs handle its one board (no --only).
if (argv.includes('--migrate') && !dry && boards.length) {
  console.log('\n=== D1 migrations (remote) ===');
  if (!run(['ops/db-migrate.mjs', '--remote'])) process.exit(1);
}

const failed = [];
boards.forEach((board, i) => {
  console.log(`\n=== ${progress(i, boards.length, started)} · ${board.dir} (${board.name}) ===`);
  const args = ['ops/run.mjs', 'deploy', '--board', board.name, ...(dry ? ['--dry-run'] : [])];
  if (run(args)) return;
  if (dry) return void failed.push(board.name);
  console.log(`\n${board.dir}: deploy failed, retrying once in 10 s…`);
  spawnSync('sleep', ['10']);
  if (!run(args)) failed.push(board.name);
});

if (argv.includes('--purge') && !dry && boards.length && !failed.length) {
  console.log('\n=== Cache purge ===');
  if (!run(['ops/purge.mjs'])) failed.push('purge');
}

console.log(`\n${failed.length ? `FAILED: ${failed.join(', ')}` : `${dry ? 'Dry-ran' : 'Deployed'} ${boards.length} board(s)`} in ${fmtDuration(Date.now() - started)}.`);
process.exit(failed.length ? 1 : 0);
