/**
 * Boards and their settings (PLAN.md §2.1, DEV_PLAN.md A1).
 *
 * Every folder in boards/ is a board. Its package.json carries
 * `"board": { "name": "telecommut", "port": 4321 }` (the apex adds
 * `"apex": true`): the board name (JBP §5.1, also its D1 database name) and
 * its local dev port. `"cron": false` keeps a board out of the VPS crontab
 * (ops/cron.sh) until its launch.
 *
 * A board whose wrangler.jsonc still has a `PENDING-…` database id is
 * "pending": its databases aren't created yet, so `--all` in the ops scripts
 * leaves it out (naming it with `--board` still works). Scripts take `--board <name>`; a unique prefix or
 * suffix works too (`--board se`, `--board tele`), and `--country se`
 * is kept as an alias.
 *
 * Settings: the root .env, then the board's .env. Empty values count as
 * unset, so an empty root value never hides a default.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const BOARDS_DIR = path.join(ROOT, 'boards');

/**
 * @typedef {object} Board
 * @property {string} name     board name, e.g. "telecommut" (JBP §5.1)
 * @property {string} domain   folder name and public host, e.g. "telecommut"
 * @property {string} dir      path relative to the repo root, e.g. "boards/telecommut"
 * @property {string} path     absolute path
 * @property {number} port     local dev port
 * @property {boolean} apex    a hub site without a jobs database
 * @property {string} devHost  local dev host, e.g. "telecommut.localhost"
 * @property {boolean} pending  its wrangler.jsonc still has a PENDING- database id
 * @property {boolean} cron     in the VPS crontab's default board list (package.json "cron": false until launch)
 */

let cache;

/** All boards, sorted: job boards by name, then hub sites. */
export function listBoards() {
  if (cache) return cache;
  const boards = [];
  for (const domain of existsSync(BOARDS_DIR) ? readdirSync(BOARDS_DIR) : []) {
    const pkgFile = path.join(BOARDS_DIR, domain, 'package.json');
    if (!existsSync(pkgFile)) continue;
    const meta = JSON.parse(readFileSync(pkgFile, 'utf8')).board;
    if (!meta?.name || !Number.isInteger(meta.port)) throw new Error(`${pkgFile}: missing "board": { "name", "port" }`);
    boards.push({
      name: meta.name,
      domain,
      dir: `boards/${domain}`,
      path: path.join(BOARDS_DIR, domain),
      port: meta.port,
      apex: meta.apex === true,
      // jobca.org → jobca.localhost
      devHost: `${domain.replace(/\.[^.]+$/, '')}.localhost`,
      pending: (() => {
        const wf = path.join(BOARDS_DIR, domain, 'wrangler.jsonc');
        return existsSync(wf) && readFileSync(wf, 'utf8').includes('"PENDING-');
      })(),
      cron: meta.cron !== false,
      // Family D (a host per city): the label of the www host, where the session and every personal page live (package.json board.www).
      www: typeof meta.www === 'string' ? meta.www : '',
    });
  }
  const names = new Set();
  const ports = new Set();
  for (const b of boards) {
    if (names.has(b.name)) throw new Error(`Two boards are named "${b.name}"`);
    if (ports.has(b.port)) throw new Error(`Two boards use dev port ${b.port}`);
    names.add(b.name);
    ports.add(b.port);
  }
  cache = boards.sort((a, b) => Number(a.apex) - Number(b.apex) || a.name.localeCompare(b.name));
  return cache;
}

/** Job boards (they have a DB, imports and caches) whose databases exist; hub sites like the apex and pending boards are left out. */
export const jobBoards = () => listBoards().filter((b) => !b.apex && !b.pending);

/** The boards ops/cron.sh runs by default: job boards that are launched (no `"cron": false`). */
export const cronBoards = () => jobBoards().filter((b) => b.cron);

/**
 * A board by name, domain, unique prefix or unique suffix ("tele" → telecommut),
 * or "apex" for the hub site.
 */
export function getBoard(query) {
  const boards = listBoards();
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) throw new Error(`Missing board. Known: ${boards.map((b) => b.name).join(', ')}`);
  if (q === 'apex') {
    const apex = boards.find((b) => b.apex);
    if (apex) return apex;
  }
  const exact = boards.find((b) => b.name === q || b.domain === q);
  if (exact) return exact;
  const matches = boards.filter((b) => b.name.startsWith(q) || b.name.endsWith(`-${q}`) || b.domain.startsWith(`${q}.`));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error(`"${query}" matches several boards: ${matches.map((b) => b.name).join(', ')}`);
  throw new Error(`Unknown board "${query}". Known: ${boards.map((b) => b.name).join(', ')}`);
}

/** Variables that must never be passed as plain Worker vars. */
export const SECRETS = new Set([
  'EXPORT_API_TOKEN', 'INDEXNOW_KEY', 'INTERNAL_API_TOKEN', 'GOOGLE_CLIENT_SECRET',
  'CF_ANALYTICS_TOKEN', 'ADMIN_EMAILS', 'CF_WAF_TOKEN', 'CF_LISTS_TOKEN', 'CF_PURGE_TOKEN', 'CF_OPS_TOKEN', 'GOOGLE_SERVICE_JSON',
  ]);

/**
 * The settings the Worker gets; everything else in .env (the parser
 * connection, the AGG_, IMPORT_ and BACKFILL_ import settings) is for ops/ scripts.
 * Secrets among them go through `wrangler secret put`, not plain vars.
 */
const WORKER_VARS = new Set([
  'PUBLIC_APP_URL', 'SHOW_ADS', 'GA_MEASUREMENT_ID', 'GA_ON_INTERACTION', 'ADS_ON_INTERACTION', 'INDEXNOW_KEY', 'INTERNAL_API_TOKEN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'MAIL_FROM', 'CV_DAILY_PARSES', 'IMPORT_ENABLED', 'CONTACT_EMAIL', 'PRIVACY_CONTROLLER', 'PRIVACY_ADDRESS',
  // /admin: admin logins, analytics, WAF
  'ADMIN_EMAILS', 'CLOUDFLARE_ACCOUNT_ID', 'CF_ANALYTICS_TOKEN', 'CF_WAF_TOKEN', 'CF_LISTS_TOKEN', 'CF_LIST_NAME',
  // page cache purges: a Cache Purge token; CF_ZONE_ID is an optional override (the Worker looks the zone up from its domain)
  'CF_ZONE_ID', 'CF_PURGE_TOKEN',
  // /admin/seo: Google URL Inspection (the key's JSON; .env holds the key file's path, GOOGLE_KEY_PLAN.md step 3)
  'GOOGLE_SERVICE_JSON',
  // ad gate: override for the current stable Chrome major (else the cron fetches it)
  'BROWSER_MAX_CHROME',
  'HETZNER_INFERENCE_TOKEN',
  // CV parsing (2026-12-17): Hetzner's Inference API (Qwen4) first, Workers AI's Mistral Small without it or as the fallback (secret)
  'HETZNER_INFERENCE_TOKEN',
]);

/** Token for /internal/* on local dev servers when .env sets none. */
export const DEV_INTERNAL_TOKEN = 'dev-local-token';

function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const parsed = dotenv.parse(readFileSync(file));
  return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v.trim() !== ''));
}

/**
 * Merged settings for a board. With `dev`, PUBLIC_APP_URL points at the local dev host: `<board>.localhost`, or
 * `DEV_HOST` from .env (`localhost`, for Google sign-in: Google accepts a redirect URI on `localhost` but not on `*.localhost`).
 */
export function loadEnv(query, { dev = false } = {}) {
  const board = typeof query === 'object' ? query : getBoard(query);
  const vars = { ...readEnvFile(path.join(ROOT, '.env')), ...readEnvFile(path.join(board.path, '.env')) };
  if (dev) {
    // Plain `localhost`: Google accepts it as a redirect URI, and the app's session cookie name depends on it.
    vars.PUBLIC_APP_URL = `http://${vars.DEV_HOST || 'localhost'}:${board.port}`;
    // Local D1 is not production: never mark parser rows as exported from dev
    // (ops/import.mjs reads this).
    vars.AGG_WRITE_BACK = 'false';
    vars.INTERNAL_API_TOKEN ??= DEV_INTERNAL_TOKEN;
    // Anyone logged in locally is an admin, unless .env names admins.
    vars.ADMIN_EMAILS ??= '*';
  }
  return vars;
}

/** The subset of settings the Worker receives. */
export function workerVars(vars) {
  return Object.fromEntries(Object.entries(vars).filter(([k]) => WORKER_VARS.has(k)));
}

/** `--board <name>` (or the older `--country <code>`) from argv. */
export function boardArg(argv = process.argv.slice(2)) {
  for (const flag of ['--board', '--country']) {
    const i = argv.indexOf(flag);
    if (i >= 0) return getBoard(argv[i + 1]);
  }
  // One board in the repo: no flag needed.
  if (listBoards().length === 1) return listBoards()[0];
  throw new Error(`Missing --board <name>. Known: ${listBoards().map((b) => b.name).join(', ')}`);
}

/** `--only a,b` → boards, or null. */
export function onlyArg(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--only');
  return i >= 0 ? argv[i + 1].split(',').map(getBoard) : null;
}

/** "1m05s" */
export function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s >= 3600) return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

/** "[3/5] 12s elapsed · ETA 8s" for loops over boards or rows. */
export function progress(done, total, startedAt) {
  const elapsed = Date.now() - startedAt;
  const eta = done > 0 && done < total ? ` · ETA ${fmtDuration((elapsed / done) * (total - done))}` : '';
  return `[${done}/${total}] ${fmtDuration(elapsed)} elapsed${eta}`;
}
