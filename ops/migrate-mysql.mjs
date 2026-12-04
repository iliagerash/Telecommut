#!/usr/bin/env node
/**
 * Migrates the old Node/MariaDB Telecommut into the D1 database (DEV_PLAN Stage 3). Read-only on MariaDB.
 *
 *   node ops/migrate-mysql.mjs [--remote] [--dry-run] [--since '2026-12-02 14:00:00'] [--phases a,b] [--limit N]
 *                              (--ssh <user@host> --app-dir <path> | LEGACY_DATABASE_URL in .env)
 *                              [--images <old public/images dir> --rclone]
 *
 * Phases (default: all):
 *   reference  categories, countries, country_groups, contracts
 *   jobs       live jobs with their ids
 *   logos      job_logos (the parser company id → employer logo path)
 *   removals   job_removals (the 410 pages)
 *   users      accounts by email (no passwords, no sessions: everybody signs in by email link or Google), ids kept. Users that are not
 *              worth keeping are left out (the owner's rules, 2026-12-02, as in the other repos), unless --keep-inactive:
 *                1. registered more than 24 hours ago and never verified their email;
 *                2. last updated more than a year ago and never added a resume or a job.
 *              A user with a resume or a job is never left out, an admin neither. Their photos are not copied.
 *   prune      (not in the default run) applies the same rules to a database that is already migrated: deletes those users from D1
 *              (except users who signed in on the new site since) and the photos nobody refers to from R2; --dry-run only counts
 *   resumes    resumes, copied as they are (the first edit sanitizes the text)
 *   files      candidate photos and employer logos from --images into the R2 bucket FILES with rclone (needs --remote)
 *   report     row counts MariaDB vs D1 and sample URLs
 *
 * Without --remote the target is the local D1 (boards/telecommut/.wrangler/state), for the test migration.
 * --since: a delta run for the cutover: only jobs, users and resumes changed since then (reference and removals are always whole).
 * --ssh/--app-dir: the old host and the app folder holding its .env; DATABASE_URL is read from there over SSH and an SSH tunnel
 * is opened to the database (nothing is stored). Everything written to D1 is INSERT OR REPLACE, so a run can be repeated.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { fmtDuration, getBoard, loadEnv } from './lib/env.mjs';
import { convertRow, convertUsers, insertStatements, schemaFromMigrations } from './lib/migrate-transform.mjs';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const option = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const board = getBoard('telecommut');
const remote = flag('remote');
const dryRun = flag('dry-run');
const since = option('since');
if (since && !/^\d{4}-\d\d-\d\d( \d\d:\d\d:\d\d)?$/.test(since)) throw new Error("--since must look like '2026-12-02' or '2026-12-02 14:00:00'");
const limit = option('limit') ? Number(option('limit')) : Infinity;
const ALL = ['reference', 'jobs', 'logos', 'removals', 'users', 'resumes', 'files', 'report'];
const phases = option('phases') ? option('phases').split(',') : ALL;
const keepInactive = flag('keep-inactive');
for (const p of phases) if (![...ALL, 'prune'].includes(p)) throw new Error(`unknown phase "${p}" (${ALL.join(', ')}, prune)`);
const imagesDir = option('images') ? path.resolve(option('images')) : null;
const useRclone = flag('rclone');
if (useRclone && !remote) throw new Error('--rclone copies to R2: use it with --remote');
const vars = loadEnv(board, { dev: !remote });
const schema = schemaFromMigrations();
const now = Math.floor(Date.now() / 1000);
const started = Date.now();
const log = (line) => console.log(`[${fmtDuration(Date.now() - started)}] ${line}`);
const cut = [];
const onCut = (table, row) => cut.push(`${table} #${row.id}`);

// --- the old database ---------------------------------------------------------------------------------------

let tunnel;
const closeTunnel = () => tunnel?.kill();
process.on('exit', closeTunnel);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));

async function openLegacy() {
  let url = vars.LEGACY_DATABASE_URL;
  const sshHost = option('ssh') ?? vars.LEGACY_SSH;
  if (!url) {
    const appDir = option('app-dir') ?? vars.LEGACY_APP_DIR;
    if (!sshHost || !appDir) throw new Error('Give LEGACY_DATABASE_URL in .env, or --ssh <user@host> and --app-dir <path of the old app>');
    url = execFileSync('ssh', ['-o', 'BatchMode=yes', sshHost, `grep -E '^DATABASE_URL=' ${appDir}/.env | head -1 | cut -d= -f2-`], { encoding: 'utf8' })
      .trim().replace(/^["']|["']$/g, '');
    if (!url) throw new Error('DATABASE_URL not found in the old app\'s .env');
  }
  const parsed = new URL(url);
  let host = parsed.hostname;
  let port = Number(parsed.port || 3306);
  if (sshHost) {
    const local = await new Promise((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });
    tunnel = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes', '-L', `${local}:${host}:${port}`, sshHost], { stdio: 'ignore' });
    for (let i = 0; ; i++) {
      const up = await new Promise((r) => net.connect(local, '127.0.0.1').once('connect', function () { this.end(); r(true); }).once('error', () => r(false)));
      if (up) break;
      if (i > 40) throw new Error('the SSH tunnel did not come up');
      await new Promise((r) => setTimeout(r, 250));
    }
    host = '127.0.0.1';
    port = local;
  }
  const conn = await mysql.createConnection({
    host, port, user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password), database: parsed.pathname.slice(1), dateStrings: true,
  });
  // DATETIMEs are read as UTC.
  await conn.query("SET time_zone = '+00:00'");
  return conn;
}

// --- D1: SQL files through wrangler ---------------------------------------------------------------------------

const tmp = mkdtempSync(path.join(os.tmpdir(), 'migrate-mysql-'));
let fileNo = 0;

function wrangler(args, { json = false } = {}) {
  const res = spawnSync('pnpm', ['exec', 'wrangler', ...args, remote ? '--remote' : '--local', ...(json ? ['--json'] : [])], {
    cwd: board.path, encoding: 'utf8', env: { ...process.env, CI: '1' }, maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(' ')} failed:\n${(res.stderr || res.stdout).slice(-1500)}`);
  return res.stdout;
}

function wranglerAsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'wrangler', ...args, remote ? '--remote' : '--local'], { cwd: board.path, env: { ...process.env, CI: '1' } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`wrangler ${args.slice(0, 3).join(' ')} failed:\n${out.slice(-1500)}`))));
  });
}

async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/** Statements as SQL files packed by size, `concurrency` at a time. Progress is a line per 10 s. */
// Remote D1 runs one import at a time per database (a second one fails with "long-running import"): one file at a time there.
async function d1Write(label, statements, { concurrency = 1 } = {}) {
  if (!statements.length || dryRun) return;
  // Each wrangler call has a fixed cost of a few seconds (upload and D1's import queue), so files are packed by size: up to ~2 MB or 200 statements.
  const files = [];
  let batch = [];
  let bytes = 0;
  const flush = () => {
    if (!batch.length) return;
    const file = path.join(tmp, `${String(++fileNo).padStart(4, '0')}.sql`);
    writeFileSync(file, `${batch.join(';\n')};\n`);
    files.push(file);
    batch = [];
    bytes = 0;
  };
  for (const statement of statements) {
    if (batch.length && (batch.length >= 200 || bytes + statement.length > 2_000_000)) flush();
    batch.push(statement);
    bytes += statement.length;
  }
  flush();
  let done = 0;
  let last = Date.now();
  await pool(files, concurrency, async (file) => {
    for (let attempt = 1; ; attempt++) {
      try {
        await wranglerAsync(['d1', 'execute', 'DB', '--file', file]);
        break;
      } catch (err) {
        // The previous import may still be finishing on D1's side: wait and try again.
        if (attempt >= 6 || !/long-running import|try again|timed out|fetch failed/i.test(String(err))) throw err;
        await new Promise((r) => setTimeout(r, 5000 * attempt));
      }
    }
    done++;
    if (Date.now() - last > 10_000 || done === files.length) {
      last = Date.now();
      const eta = done < files.length ? ` · ETA ${fmtDuration(((Date.now() - started) / done) * (files.length - done))}` : '';
      log(`  ${label}: ${done}/${files.length} files${eta}`);
    }
  });
}

const d1Rows = (sql) => JSON.parse(wrangler(['d1', 'execute', 'DB', '--command', sql], { json: true }))[0]?.results ?? [];

// --- phases -------------------------------------------------------------------------------------------------

const header = (name) => log(`== ${name}${dryRun ? ' (dry run)' : ''} · ${remote ? 'remote' : 'local'} D1`);
const sinceWhere = (...cols) => (since ? ` WHERE ${cols.map((c) => `${c} >= '${since}'`).join(' OR ')}` : '');

/** Reads a table in pages, converts each row and writes it. */
async function copyTable(conn, table, { where = '', convert, label = table, orderBy = 'id', per = 25 } = {}) {
  const columns = schema[table];
  const [[{ n }]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${table}\`${where}`);
  const total = Math.min(Number(n), limit);
  log(`  ${label}: ${total} rows`);
  let offset = 0;
  let written = 0;
  while (offset < total) {
    const [rows] = await conn.query(`SELECT * FROM \`${table}\`${where} ORDER BY \`${orderBy}\` LIMIT ? OFFSET ?`, [Math.min(2000, total - offset), offset]);
    if (!rows.length) break;
    const converted = convert ? convert(rows) : rows.map((r) => convertRow(table, columns, r, now));
    await d1Write(label, insertStatements(table, converted, per, onCut));
    written += converted.length;
    offset += rows.length;
  }
  return written;
}

const conn = await openLegacy();
log(`connected to the old database${since ? ` · changes since ${since}` : ''}`);
const results = {};

if (phases.includes('reference')) {
  header('reference');
  for (const table of ['categories', 'countries', 'country_groups', 'contracts']) results[table] = await copyTable(conn, table);
}
if (phases.includes('jobs')) {
  header('jobs');
  results.jobs = await copyTable(conn, 'jobs', { where: sinceWhere('updated_at', 'created_at'), per: 8 });
}
if (phases.includes('logos')) {
  header('logos');
  results.job_logos = await copyTable(conn, 'job_logos');
}
if (phases.includes('removals')) {
  header('removals');
  results.job_removals = await copyTable(conn, 'job_removals', { per: 100 });
}
/** Users not worth keeping (MariaDB): never verified, or untouched for a year; never with a resume or a job, and never an admin. */
const pruneSql = `(role != 'admin' AND NOT EXISTS (SELECT 1 FROM resumes r WHERE r.user_id = auth_users.id) AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.user_id = auth_users.id)
  AND ((email_verified = 0 AND created_at < NOW() - INTERVAL 24 HOUR) OR COALESCE(updated_at, created_at) < NOW() - INTERVAL 1 YEAR))`;

if (phases.includes('users')) {
  header('users');
  const columns = schema.auth_users;
  const keep = keepInactive ? '' : ` AND NOT ${pruneSql}`;
  const [rows] = await conn.query(`SELECT * FROM auth_users WHERE 1 = 1${since ? ` AND (updated_at >= '${since}' OR created_at >= '${since}')` : ''}${keep} ORDER BY id`);
  const [[{ left }]] = keepInactive ? [[{ left: 0 }]] : await conn.query(`SELECT COUNT(*) AS \`left\` FROM auth_users WHERE deleted_at IS NULL AND ${pruneSql}`);
  const { rows: users, deleted, duplicates } = convertUsers(columns, rows.slice(0, limit), now);
  log(`  auth_users: ${users.length} of ${rows.length} (${deleted} deleted accounts and ${duplicates} duplicate emails left out${left ? `; ${left} left out as not worth keeping: unverified for 24 hours, or untouched for a year without a resume or a job` : ''})`);
  for (let i = 0; i < users.length; i += 2000) await d1Write('auth_users', insertStatements('auth_users', users.slice(i, i + 2000), 50, onCut), {});
  results.auth_users = users.length;
}
if (phases.includes('resumes')) {
  header('resumes');
  results.resumes = await copyTable(conn, 'resumes', { where: sinceWhere('updated_at', 'created_at'), per: 8 });
}

// --- files: photos and logos into R2 with rclone --------------------------------------------------------------

function bucketName() {
  const text = readFileSync(path.join(board.path, 'wrangler.jsonc'), 'utf8');
  const entry = /\{[^{}]*"binding":\s*"FILES"[^{}]*\}/.exec(text)?.[0];
  const bucket = /"bucket_name":\s*"([^"]+)"/.exec(entry ?? '')?.[1];
  if (!bucket) throw new Error('no FILES bucket in wrangler.jsonc');
  return bucket;
}

/** rclone with the `r2:` remote from environment variables only; returns stdout. */
function rcloneEnv() {
  const key = vars.R2_ACCESS_KEY_ID;
  const secret = vars.R2_SECRET_ACCESS_KEY;
  const account = vars.CLOUDFLARE_ACCOUNT_ID;
  if (!key || !secret || !account) throw new Error('--rclone needs R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID in the root .env');
  return {
    ...process.env,
    RCLONE_CONFIG_R2_TYPE: 's3', RCLONE_CONFIG_R2_PROVIDER: 'Cloudflare', RCLONE_CONFIG_R2_ACCESS_KEY_ID: key, RCLONE_CONFIG_R2_SECRET_ACCESS_KEY: secret,
    RCLONE_CONFIG_R2_ENDPOINT: `https://${account}.r2.cloudflarestorage.com`, RCLONE_CONFIG_R2_NO_CHECK_BUCKET: 'true',
  };
}

function rcloneOut(args) {
  const res = spawnSync('rclone', args, { env: rcloneEnv(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (res.error) throw new Error(res.error.code === 'ENOENT' ? 'rclone is not installed (brew install rclone)' : String(res.error));
  if (res.status !== 0) throw new Error(`rclone ${args[0]} failed:\n${(res.stderr || '').slice(-1500)}`);
  return res.stdout;
}

function rcloneCopy(srcDir, prefix) {
  const key = vars.R2_ACCESS_KEY_ID;
  const secret = vars.R2_SECRET_ACCESS_KEY;
  const account = vars.CLOUDFLARE_ACCOUNT_ID;
  if (!key || !secret || !account) throw new Error('--rclone needs R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID in the root .env');
  const env = {
    ...process.env,
    RCLONE_CONFIG_R2_TYPE: 's3', RCLONE_CONFIG_R2_PROVIDER: 'Cloudflare', RCLONE_CONFIG_R2_ACCESS_KEY_ID: key, RCLONE_CONFIG_R2_SECRET_ACCESS_KEY: secret,
    RCLONE_CONFIG_R2_ENDPOINT: `https://${account}.r2.cloudflarestorage.com`, RCLONE_CONFIG_R2_NO_CHECK_BUCKET: 'true',
  };
  const args = ['copy', '-L', srcDir, `r2:${bucketName()}/${prefix}`, '--ignore-existing', '--transfers', '64', '--checkers', '64', '--retries', '3',
    '--stats', '10s', '--stats-one-line', '--stats-log-level', 'NOTICE', '--log-level', 'NOTICE'];
  return new Promise((resolve, reject) => {
    const child = spawn('rclone', args, { env });
    let tail = '';
    child.on('error', (err) => reject(new Error(err.code === 'ENOENT' ? 'rclone is not installed (brew install rclone)' : String(err))));
    child.stderr.on('data', (d) => {
      tail = (tail + d).slice(-2000);
      for (const line of String(d).split('\n')) if (line.trim()) log(`  [${prefix}] ${line.trim()}`);
    });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`rclone copy to ${prefix} failed (${code}):\n${tail}`))));
  });
}

/** Every image path some row of the migrated D1 refers to (kept users, jobs, job logos). */
function wantedImages() {
  const wanted = new Set();
  for (const sql of [
    "SELECT image AS p FROM auth_users WHERE image LIKE '/images/%' UNION SELECT candidate_photo FROM auth_users WHERE candidate_photo LIKE '/images/%' UNION SELECT company_logo FROM auth_users WHERE company_logo LIKE '/images/%'",
    "SELECT company_logo AS p FROM jobs WHERE company_logo LIKE '/images/%' UNION SELECT company_logo FROM job_logos WHERE company_logo LIKE '/images/%'",
  ]) for (const row of d1Rows(sql)) wanted.add(String(row.p).replace(/^\//, ''));
  return wanted;
}

if (phases.includes('files')) {
  header('files');
  if (!imagesDir) log('  skipped: give --images <the old public/images folder> (with candidates/ and employers/) and --rclone');
  else if (!useRclone) log('  skipped: files go to R2 with rclone; add --rclone (and --remote)');
  else {
    // Only the images a migrated row refers to: the photos of users left out are not copied (a staging folder of links).
    const wanted = keepInactive ? null : wantedImages();
    const stage = mkdtempSync(path.join(os.tmpdir(), 'migrate-images-'));
    let linked = 0;
    let missing = 0;
    let skipped = 0;
    for (const sub of ['candidates', 'employers']) {
      mkdirSync(path.join(stage, sub), { recursive: true });
      for (const name of readdirSync(path.join(imagesDir, sub))) {
        if (wanted && !wanted.has(`images/${sub}/${name}`)) { skipped++; continue; }
        symlinkSync(path.join(imagesDir, sub, name), path.join(stage, sub, name));
        linked++;
      }
    }
    if (wanted) for (const key of wanted) if (!existsSync(path.join(imagesDir, key.replace(/^images\//, '')))) missing++;
    log(`  ${linked} images to copy, ${skipped} not referenced by a kept user, job or logo${wanted ? `; ${missing} referenced but not in ${imagesDir}` : ''}`);
    if (!dryRun) for (const sub of ['candidates', 'employers']) await rcloneCopy(path.join(stage, sub), `images/${sub}`);
  }
}

// --- prune: users and photos not worth keeping, in a database that is already migrated ---------------------------------

if (phases.includes('prune')) {
  header('prune');
  const cutoff = Math.floor(Date.now() / 1000);
  const where = `role != 'admin' AND last_login_at IS NULL AND id NOT IN (SELECT user_id FROM resumes) AND id NOT IN (SELECT user_id FROM jobs)
    AND ((email_verified = 0 AND created_at < ${cutoff - 86400}) OR updated_at < ${cutoff - 365 * 86400})`;
  const n = Number(d1Rows(`SELECT COUNT(*) AS n FROM auth_users WHERE ${where}`)[0]?.n ?? 0);
  log(`  ${n} users to delete (of ${d1Rows('SELECT COUNT(*) AS n FROM auth_users')[0]?.n})`);
  if (!dryRun && n) {
    wrangler(['d1', 'execute', 'DB', '--command', `DELETE FROM sessions WHERE user_id IN (SELECT id FROM auth_users WHERE ${where}); DELETE FROM auth_users WHERE ${where}`]);
    log(`  deleted; ${d1Rows('SELECT COUNT(*) AS n FROM auth_users')[0]?.n} users left`);
  }
  if (!useRclone) log('  photos in R2: add --rclone to delete the ones nothing refers to any more');
  else {
    const wanted = wantedImages();
    const listing = [];
    for (const sub of ['candidates', 'employers']) {
      for (const line of (await rcloneOut(['lsf', `r2:${bucketName()}/images/${sub}`])).split('\n').filter(Boolean)) listing.push(`images/${sub}/${line}`);
    }
    const orphans = listing.filter((key) => !wanted.has(key));
    log(`  R2: ${listing.length} images, ${orphans.length} referenced by nobody${dryRun ? ' (dry run: nothing deleted)' : ''}`);
    if (!dryRun && orphans.length) {
      const file = path.join(tmp, 'orphans.txt');
      writeFileSync(file, `${orphans.join('\n')}\n`);
      await rcloneOut(['delete', `r2:${bucketName()}`, '--files-from', file, '--transfers', '64', '--checkers', '64']);
      log(`  deleted ${orphans.length} images`);
    }
  }
}

// --- report ---------------------------------------------------------------------------------------------------

if (phases.includes('report')) {
  header('report');
  const tables = ['categories', 'countries', 'country_groups', 'contracts', 'jobs', 'job_logos', 'job_removals', 'auth_users', 'resumes'];
  const rows = [];
  for (const table of tables) {
    const [[old]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${table}\`${table === 'auth_users' ? ` WHERE deleted_at IS NULL${keepInactive ? '' : ` AND NOT ${pruneSql}`}` : ''}`);
    const mine = dryRun ? '-' : d1Rows(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n;
    rows.push({ table, mariadb: Number(old.n), d1: mine, same: mine === '-' ? '' : Number(old.n) === Number(mine) ? 'yes' : since ? 'delta run' : 'DIFFERS' });
  }
  console.table(rows);
  const live = since ? '' : ' (every live job should be in D1; users: deleted accounts, duplicates and the ones not worth keeping are left out on purpose)';
  log(`done${live}`);
}
await conn.end();
if (cut.length) log(`${cut.length} rows had a description over D1's 100 KB statement limit and were cut: ${cut.slice(0, 20).join(', ')}${cut.length > 20 ? ', …' : ''}`);
log(`finished${dryRun ? ' (dry run: nothing written)' : ''}`);
// The SSH tunnel is a child process that would keep Node alive.
closeTunnel();
process.exit(0);
