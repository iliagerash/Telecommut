#!/usr/bin/env node
/**
 * The importer. Runs on the scripts host from cron, or on the Mac.
 *
 *   node ops/import.mjs [--mode drip] [--dry-run] [--remote] [--limit N]    one drip: a few jobs from the parser (usa, canada)
 *   node ops/import.mjs --mode backfill [--days 10] [--max-chunks N] ...      the jobs published in the last N days (launch)
 *   node ops/import.mjs --mode expire [--remote]                              expired jobs → job_removals, pages purged
 *   node ops/import.mjs --mode dedupe [--remote]                              jobs that repeat another live job expire
 *   node ops/import.mjs --mode logos [--apply] [--remote]                     orphaned employer logo files in R2 (--apply deletes them)
 *   Common: [--base <url>]
 *
 * A drip or backfill:
 *   1. reads candidates from the parser database of each country (TLS, user `telecommut`);
 *   2. asks the site which companies already have a logo; uploads the others' (AGG_IMAGE_URL) first;
 *   3. posts the jobs to /internal/import; the Worker dedupes, sanitizes, inserts and purges the pages;
 *   4. writes back to the parser: ctime + export row for imported jobs, job_exclude + delete for duplicates;
 *   5. pings IndexNow for the new URLs.
 * With --dry-run nothing is posted or written back; in local dev (AGG_WRITE_BACK is forced to false) rows are posted but not marked.
 * Without --remote the target is the local dev server (http://localhost:4321); --base <url> overrides.
 * A remote drip does nothing unless IMPORT_ENABLED=true (or --force), so the cron line can be installed before launch.
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { COUNTRIES, normalizeContract, resolveCategoryId } from './lib/categories.mjs';
import { fmtDuration, getBoard, loadEnv, ROOT } from './lib/env.mjs';
import { pingIndexNow } from './lib/indexnow.mjs';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const mode = option('mode') ?? 'drip';
if (!['drip', 'backfill', 'expire', 'dedupe', 'logos'].includes(mode)) throw new Error('--mode must be drip, backfill, expire, dedupe or logos');
const remote = flag('remote');
const board = getBoard('telecommut');
const vars = loadEnv(board, { dev: !remote });
const base = (option('base') ?? vars.PUBLIC_APP_URL).replace(/\/+$/, '');
const token = vars.INTERNAL_API_TOKEN;
if (!token) throw new Error('INTERNAL_API_TOKEN is not set in .env');
const dryRun = flag('dry-run');
// Local dev never marks parser rows as exported (loadEnv forces AGG_WRITE_BACK=false); a dry run writes nothing at all.
const writeBackOn = !dryRun && vars.AGG_WRITE_BACK !== 'false';
const started = Date.now();
const log = (line) => console.log(`[${fmtDuration(Date.now() - started)}] ${line}`);

if (remote && mode === 'drip' && vars.IMPORT_ENABLED !== 'true' && !flag('force')) {
  log('IMPORT_ENABLED is not true: nothing to do (use --force to run anyway)');
  process.exit(0);
}

async function api(pathname, { method = 'POST', body, raw } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(raw ? {} : { 'content-type': 'application/json' }) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { error: text.slice(0, 200) };
  }
  if (!res.ok) throw new Error(`${method} ${pathname}: HTTP ${res.status} ${json.error ?? ''}`);
  return json;
}

// --- maintenance modes ------------------------------------------------------------------------------------

if (mode === 'expire' || mode === 'dedupe' || mode === 'logos') {
  const result = await api('/internal/maintenance', { body: { task: mode, apply: flag('apply') } });
  const { ids, ...rest } = result;
  log(`${mode}: ${JSON.stringify(rest)}`);
  // Expired job pages answer 410 now: tell the search engines.
  if (mode === 'expire' && ids?.length) {
    const ping = await pingIndexNow(vars, ids.map((id) => `${base}/jobs/${id}`));
    log(`IndexNow (${ids.length} removed URLs): ${JSON.stringify(ping)}`);
  }
  process.exit(0);
}

// --- drip and backfill ------------------------------------------------------------------------------------

const int = (name, fallback) => {
  const raw = (vars[name] ?? '').trim();
  const value = raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  return value;
};
const importMin = int('AGG_IMPORT_MIN', 5);
const importMax = int('AGG_IMPORT_MAX', 10);
if (importMin <= 0 || importMax < importMin) throw new Error('AGG_IMPORT_MIN and AGG_IMPORT_MAX must be positive and max >= min');
const windowHours = int('AGG_IMPORT_WINDOW_HOURS', 96);
const minDescription = int('AGG_MIN_DESCRIPTION_LENGTH', 255);
const destination = vars.AGG_DESTINATION;
const imageBase = vars.AGG_IMAGE_URL ?? '';
const days = Number(option('days') ?? vars.BACKFILL_DAYS ?? 10);
const chunk = Number(option('chunk') ?? vars.BACKFILL_CHUNK_SIZE ?? 100);
const maxChunks = option('max-chunks') ? Number(option('max-chunks')) : Infinity;
const dripLimit = option('limit') ? Number(option('limit')) : importMin + Math.floor(Math.random() * (importMax - importMin + 1));

for (const k of ['AGG_DB_HOST', 'AGG_DB_USERNAME', 'AGG_DB_PASSWORD', 'AGG_DESTINATION']) if (!vars[k]) throw new Error(`${k} is not set in .env`);

function connect(database) {
  return mysql.createConnection({
    host: vars.AGG_DB_HOST,
    port: Number(vars.AGG_DB_PORT ?? 3306),
    user: vars.AGG_DB_USERNAME,
    password: vars.AGG_DB_PASSWORD,
    database,
    dateStrings: true,
    ssl: {
      ca: fs.readFileSync(path.resolve(ROOT, vars.AGG_DB_SSL_CA ?? 'ops/ca.pem')),
      // The certificate is checked against our CA; the host is an IP, so no name check.
      checkServerIdentity: () => undefined,
    },
  });
}

/** Candidates not exported yet. Rows that would always be skipped (expired, short text) are filtered here, so they never take a slot. */
async function candidates(conn, limit, skipIds) {
  const params = [destination];
  let where = 'j.destination = ? AND j.ctime IS NULL';
  if (mode === 'drip') {
    where += ' AND j.utime > UTC_TIMESTAMP() - INTERVAL ? HOUR';
    params.push(windowHours);
  } else {
    where += ' AND j.published >= UTC_TIMESTAMP() - INTERVAL ? DAY';
    params.push(days);
  }
  where += ' AND (j.expires IS NULL OR j.expires > UTC_TIMESTAMP()) AND CHAR_LENGTH(TRIM(j.description)) > ?';
  params.push(minDescription);
  where += ' AND NOT EXISTS (SELECT 1 FROM export e WHERE e.job_id = j.id AND e.destination = ?)';
  params.push(destination);
  if (skipIds.size) {
    where += ' AND j.id NOT IN (?)';
    params.push([...skipIds]);
  }
  const [rows] = await conn.query(
    `SELECT j.id, j.site_id, j.external_id, j.url, j.category, j.position, j.description, j.salary_min, j.salary_max, j.salary_period,
            j.contract, j.expires, c.id AS company_id, c.name AS company_name, c.logo AS company_logo
       FROM job j JOIN company c ON j.company_id = c.id
      WHERE ${where} ORDER BY j.id LIMIT ?`,
    [...params, limit],
  );
  return rows;
}

/** The logo path on the site for each parser company id: existing ones, then newly uploaded. */
async function resolveLogos(rows) {
  const wanted = new Map();
  for (const r of rows) if (r.company_logo) wanted.set(r.company_id, r.company_logo);
  if (!wanted.size) return new Map();
  const logos = new Map(Object.entries(await api(`/internal/logos?companies=${[...wanted.keys()].join(',')}`, { method: 'GET' })).map(([k, v]) => [Number(k), v]));
  for (const [companyId, file] of wanted) {
    if (logos.has(companyId)) continue;
    try {
      const res = await fetch(`${imageBase}${file}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      const out = await api(`/internal/logos?company=${companyId}`, { method: 'PUT', raw: bytes });
      logos.set(companyId, out.logo);
    } catch (err) {
      log(`logo of company ${companyId} skipped: ${err.message}`);
    }
  }
  return logos;
}

const totals = { candidates: 0, inserted: 0, duplicates: 0, invalid: 0 };
const newUrls = [];
const skipIds = new Map(COUNTRIES.map((c) => [c.database, new Set()]));

for (const country of COUNTRIES) {
  const conn = await connect(country.database);
  try {
    let remaining = mode === 'drip' ? dripLimit : Infinity;
    for (let n = 0; n < (mode === 'drip' ? 1 : maxChunks) && remaining > 0; n++) {
      const rows = await candidates(conn, Math.min(mode === 'drip' ? dripLimit : chunk, remaining), skipIds.get(country.database));
      if (!rows.length) break;
      totals.candidates += rows.length;
      log(`[${country.database}] chunk ${n + 1}: ${rows.length} candidates`);
      if (dryRun) {
        for (const r of rows) log(`  [dry run] ${r.position} @ ${r.company_name} (parser job ${r.id})`);
        rows.forEach((r) => skipIds.get(country.database).add(r.id));
        remaining -= rows.length;
        continue;
      }
      const logos = await resolveLogos(rows);
      const jobs = rows.map((r) => {
        const min = Number(r.salary_min ?? 0) || 0;
        const max = Number(r.salary_max ?? 0) || 0;
        return {
          url: r.url ?? '',
          category_id: resolveCategoryId(r.category, r.position),
          country_id: country.id,
          position: r.position ?? '',
          company_name: r.company_name ?? '',
          company_logo: logos.get(r.company_id) ?? '',
          description: String(r.description ?? '').trim(),
          salary_min: min,
          salary_max: max !== min ? max : 0,
          salary_period: r.salary_period ?? '',
          currency: country.currency,
          contract_code: normalizeContract(r.contract),
          expires: r.expires ? `${r.expires.replace(' ', 'T')}Z` : null,
        };
      });
      const { results } = await api('/internal/import', { body: { jobs } });
      const imported = [];
      const duplicates = [];
      results.forEach((res, i) => {
        const row = rows[i];
        if (res.status === 'inserted') {
          imported.push(row);
          newUrls.push(`${base}/jobs/${res.id}`);
        } else if (res.status === 'duplicate') duplicates.push(row);
        else skipIds.get(country.database).add(row.id);
      });
      totals.inserted += imported.length;
      totals.duplicates += duplicates.length;
      totals.invalid += results.length - imported.length - duplicates.length;
      if (writeBackOn) {
        if (imported.length) {
          await conn.query('UPDATE job SET ctime = UTC_TIMESTAMP() WHERE id IN (?)', [imported.map((r) => r.id)]);
          await conn.query('INSERT IGNORE INTO export (job_id, destination, site_id, dt) VALUES ?', [imported.map((r) => [r.id, destination, r.site_id, new Date().toISOString().slice(0, 19).replace('T', ' ')])]);
        }
        if (duplicates.length) {
          await conn.query('DELETE FROM job WHERE id IN (?)', [duplicates.map((r) => r.id)]);
          await conn.query('INSERT INTO job_exclude (site_id, external_id, reason, dt) VALUES ?', [duplicates.map((r) => [r.site_id, r.external_id ?? null, 'Job is duplicate', new Date().toISOString().slice(0, 19).replace('T', ' ')])]);
        }
      } else {
        // Nothing written back: do not offer the same rows again in this run.
        rows.forEach((r) => skipIds.get(country.database).add(r.id));
      }
      remaining -= rows.length;
      log(`  inserted ${imported.length}, duplicates ${duplicates.length}`);
    }
  } finally {
    await conn.end();
  }
}

log(`done: ${JSON.stringify(totals)}${dryRun ? ' (dry run: nothing written)' : ''}`);
if (newUrls.length && !dryRun) log(`IndexNow (${newUrls.length} URLs): ${JSON.stringify(await pingIndexNow(vars, newUrls))}`);
