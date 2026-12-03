/**
 * Pure conversion from the old MariaDB rows to the D1 schema (tested in ops/test/). The new columns are read from the
 * migration SQL itself, so the two cannot drift: a column in both is copied (dates become epoch seconds), a column only
 * in the old table is dropped, a column only in the new one keeps its default.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './env.mjs';

/** {table: [{name, type, notNull}]} from the CREATE TABLE statements of packages/db/migrations. */
export function schemaFromMigrations(dir = path.join(ROOT, 'packages/db/migrations')) {
  const tables = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(path.join(dir, file), 'utf8');
    for (const m of sql.matchAll(/CREATE TABLE `?(\w+)`? \(([\s\S]*?)\n\);/g)) {
      const cols = [];
      for (const line of m[2].split('\n')) {
        const c = /^\s*`(\w+)`\s+(integer|text|real)\b(.*?),?$/i.exec(line);
        if (c) cols.push({ name: c[1], type: c[2].toLowerCase(), notNull: /NOT NULL/i.test(c[3]) });
      }
      tables[m[1]] = cols;
    }
  }
  return tables;
}

/** Timestamp columns are stored as epoch seconds; everything else integer/text/real is copied as is. */
export const isTimestampColumn = (name) => /(_at|^published|^expires)$/.test(name);

/** 'YYYY-MM-DD HH:MM:SS' (UTC; the migration sets the session time zone) or a Date → epoch seconds, or null for zero dates. */
export function toEpoch(value) {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : Math.floor(value.getTime() / 1000);
  const text = String(value);
  if (!text || text.startsWith('0000')) return null;
  const ms = Date.parse(`${text.replace(' ', 'T').slice(0, 19)}Z`);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function lit(v) {
  if (v == null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** Converts one old row to {column: value} for `table`; `fallbackNow` fills NOT NULL timestamps the old row lacks. */
export function convertRow(table, columns, row, fallbackNow) {
  const out = {};
  for (const col of columns) {
    if (!(col.name in row)) continue;
    let v = row[col.name];
    if (isTimestampColumn(col.name) && col.type === 'integer') v = toEpoch(v);
    else if (col.type === 'integer' && v != null) v = Number(v);
    else if (col.type === 'real' && v != null) v = Number(v);
    else if (col.type === 'text' && v != null) v = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    if (v == null && col.notNull && isTimestampColumn(col.name)) v = fallbackNow;
    if (v == null && col.notNull && col.type === 'text') v = '';
    out[col.name] = v;
  }
  return out;
}

/** INSERT OR REPLACE statements, `per` rows each (a statement stays well under D1's size limit with long descriptions). */
export function insertStatements(table, rows, per = 25) {
  if (!rows.length) return [];
  const cols = Object.keys(rows[0]);
  const out = [];
  for (let i = 0; i < rows.length; i += per) {
    const values = rows.slice(i, i + per).map((r) => `(${cols.map((c) => lit(r[c])).join(', ')})`).join(',\n');
    out.push(`INSERT OR REPLACE INTO ${table} (${cols.map((c) => `\`${c}\``).join(', ')}) VALUES\n${values}`);
  }
  return out;
}

/** Accounts: soft-deleted ones are left behind, emails are lowercased and unique, everybody counts as onboarded. */
export function convertUsers(columns, rows, now) {
  const seen = new Set();
  const kept = [];
  let deleted = 0;
  let duplicates = 0;
  for (const row of rows.sort((a, b) => a.id - b.id)) {
    if (row.deleted_at) {
      deleted++;
      continue;
    }
    const email = String(row.email ?? '').trim().toLowerCase();
    if (!email || seen.has(email)) {
      duplicates++;
      continue;
    }
    seen.add(email);
    const out = convertRow('auth_users', columns, { ...row, email }, now);
    out.onboarded_at = toEpoch(row.created_at) ?? now;
    kept.push(out);
  }
  return { rows: kept, deleted, duplicates };
}
