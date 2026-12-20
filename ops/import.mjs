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
 *   1. reads candidates from the parser's export API for each country's market (usa, canada);
 *   2. asks the site which companies already have a logo; uploads the others' (AGG_IMAGE_URL) first;
 *   3. posts the jobs to /internal/import; the Worker dedupes, sanitizes, inserts and purges the pages;
 *   4. tells the parser: imported jobs are acked (ctime + export row), duplicates rejected (job_exclude + delete);
 *   5. pings IndexNow for the new URLs.
 * With --dry-run nothing is posted or written back; in local dev (AGG_WRITE_BACK is forced to false) rows are posted but not marked.
 * Without --remote the target is the local dev server (http://localhost:4321); --base <url> overrides.
 * A remote drip does nothing unless IMPORT_ENABLED=true (or --force), so the cron line can be installed before launch.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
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

for (const k of ['EXPORT_API_URL', 'EXPORT_API_TOKEN', 'AGG_DESTINATION']) if (!vars[k]) throw new Error(`${k} is not set in .env`);

// The export API's certificate is issued by the parser's own CA (ops/ca.pem; AGG_API_CA to override).
const apiCa = vars.EXPORT_API_URL.startsWith('https:') ? fs.readFileSync(path.resolve(ROOT, vars.AGG_API_CA ?? 'ops/ca.pem')) : null;

/** One export API call for a market (a parser database: usa, canada); POST with a JSON body. Throws on any non-2xx answer. */
function parserApi(market, endpoint, body) {
  const url = new URL(`/export/v1/${encodeURIComponent(market)}/${encodeURIComponent(destination)}/${endpoint}`, vars.EXPORT_API_URL);
  const payload = JSON.stringify(body);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(url, {
      method: 'POST',
      ca: apiCa ?? undefined,
      timeout: 120_000,
      headers: { Authorization: `Bearer ${vars.EXPORT_API_TOKEN}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) reject(new Error(`export API POST ${url.pathname}: ${res.statusCode} ${text.slice(0, 300)}`));
        else resolve(text ? JSON.parse(text) : null);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`export API POST ${url.pathname}: timeout`)));
    req.on('error', reject);
    req.end(payload);
  });
}

/**
 * Candidates not exported yet. Rows that would always be skipped (expired, short text) are filtered by the API, so they never take a slot.
 * The API's order is the one for every board: a drip takes the newest first, a backfill the oldest first.
 */
async function candidates(market, limit, skipIds) {
  const res = await parserApi(market, 'jobs', {
    mode,
    window_hours: windowHours,
    backfill_days: days,
    min_description: minDescription,
    exclude: [...skipIds],
    limit,
  });
  return res.jobs.map((j) => ({
    id: j.id,
    position: j.title,
    category: j.category,
    url: j.apply_url,
    description: j.description_html,
    salary_min: j.salary_min,
    salary_max: j.salary_max,
    salary_period: j.salary_period,
    // The schema.org employment type (FULL_TIME …); normalizeContract turns it into the board's code.
    contract: j.employment_type,
    // ISO UTC → 'YYYY-MM-DD HH:MM:SS', the old query's shape; the payload turns it back into ISO with Z, as before.
    expires: j.valid_through ? String(j.valid_through).replace('T', ' ').replace(/(\.\d+)?(Z|[+-]00:00)$/, '') : null,
    company_id: j.company.id,
    company_name: j.company.name,
    company_logo: j.company.logo,
  }));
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
  let remaining = mode === 'drip' ? dripLimit : Infinity;
  for (let n = 0; n < (mode === 'drip' ? 1 : maxChunks) && remaining > 0; n++) {
    const rows = await candidates(country.database, Math.min(mode === 'drip' ? dripLimit : chunk, remaining), skipIds.get(country.database));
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
      if (imported.length) await parserApi(country.database, 'ack', imported.map((r) => ({ job_id: r.id })));
      if (duplicates.length) await parserApi(country.database, 'reject', duplicates.map((r) => ({ job_id: r.id, reason: 'Job is duplicate' })));
    } else {
      // Nothing written back: do not offer the same rows again in this run.
      rows.forEach((r) => skipIds.get(country.database).add(r.id));
    }
    remaining -= rows.length;
    log(`  inserted ${imported.length}, duplicates ${duplicates.length}`);
  }
}

log(`done: ${JSON.stringify(totals)}${dryRun ? ' (dry run: nothing written)' : ''}`);
if (newUrls.length && !dryRun) log(`IndexNow (${newUrls.length} URLs): ${JSON.stringify(await pingIndexNow(vars, newUrls))}`);
