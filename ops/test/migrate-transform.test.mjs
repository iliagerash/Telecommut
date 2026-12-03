import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertRow, convertUsers, insertStatements, lit, schemaFromMigrations, toEpoch } from '../lib/migrate-transform.mjs';

const schema = schemaFromMigrations();

test('the schema is read from the migrations', () => {
  assert.ok(schema.jobs.some((c) => c.name === 'company_name' && c.type === 'text' && c.notNull));
  assert.ok(schema.auth_users.some((c) => c.name === 'onboarded_at' && c.type === 'integer'));
  assert.ok(schema.sessions && schema.login_tokens && schema.job_removals);
});

test('dates become epoch seconds, zero dates null', () => {
  assert.equal(toEpoch('2026-01-02 03:04:05'), Date.UTC(2026, 0, 2, 3, 4, 5) / 1000);
  assert.equal(toEpoch('0000-00-00 00:00:00'), null);
  assert.equal(toEpoch(null), null);
});

test('a job row keeps its columns, drops unknown ones and converts dates', () => {
  const row = { id: 7, user_id: 3, category_id: 2, country_id: 1, position: "O'Brien's role", company_name: 'A', description: 'd', apply_text: '', published: '2026-05-01 10:00:00', expires: null, created_at: '2026-05-01 10:00:00', updated_at: '2026-05-02 10:00:00', salary_min: '12.5', laravel_only: 'x' };
  const out = convertRow('jobs', schema.jobs, row, 1);
  assert.equal(out.id, 7);
  assert.equal(out.salary_min, 12.5);
  assert.equal(out.published, Date.UTC(2026, 4, 1, 10) / 1000);
  assert.equal(out.expires, null);
  assert.ok(!('laravel_only' in out));
  const sql = insertStatements('jobs', [out])[0];
  assert.match(sql, /'O''Brien''s role'/);
  assert.equal(lit(null), 'NULL');
});

test('users: deleted skipped, emails lowercased and unique, onboarded at sign-up', () => {
  const base = { name: 'n', role: 'candidate', created_at: '2026-01-01 00:00:00', updated_at: '2026-01-01 00:00:00', stripe_id: 'x' };
  const { rows, deleted, duplicates } = convertUsers(schema.auth_users, [
    { ...base, id: 1, email: 'A@Example.com' },
    { ...base, id: 2, email: 'a@example.com' },
    { ...base, id: 3, email: 'gone@example.com', deleted_at: '2026-02-01 00:00:00' },
    { ...base, id: 4, email: 'b@example.com' },
  ], 99);
  assert.deepEqual(rows.map((r) => r.id), [1, 4]);
  assert.equal(rows[0].email, 'a@example.com');
  assert.equal(rows[0].onboarded_at, Date.UTC(2026, 0, 1) / 1000);
  assert.ok(!('stripe_id' in rows[0]));
  assert.equal(deleted, 1);
  assert.equal(duplicates, 1);
});

test('long rows are split into statements under the D1 limit, and a row that is too long alone is cut', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, description: 'x'.repeat(20_000) }));
  const statements = insertStatements('resumes', rows, 25);
  assert.ok(statements.length >= 8);
  for (const sql of statements) assert.ok(Buffer.byteLength(sql) < 80_000);
  const cutRows = [];
  const huge = insertStatements('resumes', [{ id: 1, description: 'é'.repeat(100_000) }], 25, (t, r) => cutRows.push(r.id));
  assert.equal(huge.length, 1);
  assert.ok(Buffer.byteLength(huge[0]) < 100_000);
  assert.deepEqual(cutRows, [1]);
});
