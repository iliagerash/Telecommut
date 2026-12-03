#!/usr/bin/env node
/**
 * Applies packages/db/migrations to the board's D1 database (binding DB).
 *   node ops/db-migrate.mjs            local (boards/telecommut/.wrangler/state)
 *   node ops/db-migrate.mjs --remote   the real database
 */
import { spawnSync } from 'node:child_process';
import { boardArg, getBoard } from './lib/env.mjs';

const argv = process.argv.slice(2);
const remote = argv.includes('--remote');
const board = argv.includes('--board') ? boardArg(argv) : getBoard('telecommut');

console.log(`${board.dir}: migrating ${board.name} (${remote ? 'remote' : 'local'})`);
const result = spawnSync('pnpm', ['exec', 'wrangler', 'd1', 'migrations', 'apply', 'DB', remote ? '--remote' : '--local'], {
  cwd: board.path,
  stdio: 'inherit',
  env: { ...process.env, CI: '1' },
});
process.exit(result.status ?? 1);
