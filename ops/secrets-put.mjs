#!/usr/bin/env node
/**
 * Sets the board's Worker secrets from the root .env, through stdin (the values are never printed or put on a command line).
 *
 *   node ops/secrets-put.mjs --board telecommut              every secret that has a value in .env
 *   node ops/secrets-put.mjs --board telecommut --only CF_PURGE_TOKEN,ADMIN_EMAILS
 *   node ops/secrets-put.mjs --board telecommut --dry-run    names only: which would be set, which are empty
 *
 * The Worker must exist (deploy it once first: `node ops/run.mjs deploy --board telecommut --test`). GOOGLE_SERVICE_JSON in .env is the
 * path of the key file (GOOGLE_KEY_PLAN.md step 3): the Worker gets the file's JSON.
 */
import { spawnSync } from 'node:child_process';
import { boardArg, loadEnv } from './lib/env.mjs';
import { googleKey } from './lib/google-key.mjs';

const argv = process.argv.slice(2);
const board = boardArg(argv);
const dryRun = argv.includes('--dry-run');
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : null;
// HETZNER_INFERENCE_TOKEN: CV parsing on Hetzner (lib/cv/parse.ts).
const NAMES = ['INTERNAL_API_TOKEN', 'INDEXNOW_KEY', 'ADMIN_EMAILS', 'GOOGLE_CLIENT_SECRET', 'HETZNER_INFERENCE_TOKEN', 'CF_ANALYTICS_TOKEN', 'CF_PURGE_TOKEN', 'CF_WAF_TOKEN', 'CF_LISTS_TOKEN', 'GOOGLE_SERVICE_JSON'];
for (const n of only ?? []) if (!NAMES.includes(n)) throw new Error(`${n} is not one of: ${NAMES.join(', ')}`);

const vars = loadEnv(board);
const key = googleKey(vars);
if (key) {
  vars.GOOGLE_SERVICE_JSON = JSON.stringify(key);
  console.log(`GOOGLE_SERVICE_JSON: the key of ${key.client_email}`);
}
let failed = 0;
for (const name of only ?? NAMES) {
  if (!vars[name]) {
    console.log(`${name}: empty in .env, skipped`);
    continue;
  }
  if (dryRun) {
    console.log(`${name}: would be set`);
    continue;
  }
  const res = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'put', name], { cwd: board.path, input: vars[name], stdio: ['pipe', 'ignore', 'inherit'] });
  console.log(`${name}: ${res.status === 0 ? 'set' : 'FAILED'}`);
  if (res.status !== 0) failed++;
}
if (failed) process.exit(1);
