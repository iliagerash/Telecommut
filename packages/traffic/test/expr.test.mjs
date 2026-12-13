// WAF expression parser and surgical edits (packages/traffic/src/waf/expr.ts). Run: pnpm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addToSet, analyze, appendClause, clauseText, parse, removeClause, removeFromSet, tokenize } from '../src/waf/expr.ts';

test('tokenizes strings, raw strings, lists, IPv6 and CIDRs', () => {
  const t = tokenize('ip.src in {1.2.3.0/24 2001:db8::/32} or http.user_agent contains "a \\"b\\"" or ip.src in $cloud_bots or x eq r#"q"#');
  assert.deepEqual(t.filter((x) => x.kind === 'string').map((x) => x.value), ['a "b"', 'q']);
  assert.ok(t.some((x) => x.kind === 'list' && x.text === '$cloud_bots'));
  assert.ok(t.some((x) => x.text === '2001:db8::/32'));
});

test('classifies a simple OR-list', () => {
  const a = analyze('(ip.src in {1.2.3.0/24 5.6.7.8}) or (ip.src.asnum in {16509 14061}) or (http.user_agent contains "HeadlessChrome") or ip.src in $cloud_bots');
  assert.equal(a.class, 'simple');
  assert.deepEqual(a.clauses.map((c) => c.kind), ['ip-set', 'asn-set', 'ua-contains', 'list']);
  assert.deepEqual(a.clauses[0].values, ['1.2.3.0/24', '5.6.7.8']);
});

test('classifies a guarded OR-list and a complex rule', () => {
  const g = analyze('(ip.src.asnum in {16509} or lower(http.user_agent) contains "python") and not cf.client.bot');
  assert.equal(g.class, 'guarded');
  assert.equal(g.guard, 'not cf.client.bot');
  assert.deepEqual(g.clauses.map((c) => c.kind), ['asn-set', 'ua-contains']);
  assert.equal(analyze('http.request.uri.path matches "^/admin" and ip.src in {1.2.3.4}').class, 'complex');
  assert.equal(analyze('(ip.src in {1.2.3.4}').class, 'complex');
});

test('host-scoped clauses are understood', () => {
  const a = analyze('(http.host eq "www.telecommut.com" and ip.src in {1.2.3.0/24}) or ip.src.asnum in {1}');
  assert.equal(a.class, 'simple');
  assert.equal(a.clauses[0].host, 'www.telecommut.com');
});

test('addToSet changes only the set', () => {
  const src = '(ip.src in {1.2.3.0/24}) or (ip.src.asnum in { 16509 })';
  const e1 = addToSet(src, 0, '9.9.9.0/24');
  assert.equal(e1.expression, '(ip.src in {1.2.3.0/24 9.9.9.0/24}) or (ip.src.asnum in { 16509 })');
  const e2 = addToSet(src, 1, '14061');
  assert.equal(e2.expression, '(ip.src in {1.2.3.0/24}) or (ip.src.asnum in { 16509 14061 })');
  assert.throws(() => addToSet(src, 1, '16509'), /already/);
  assert.throws(() => addToSet(src, 1, 'x'), /bad ASN/);
});

test('addToSet in a guarded rule keeps the guard byte for byte', () => {
  const src = '(ip.src.asnum in {16509} or http.user_agent contains "x") and not cf.client.bot';
  const e = addToSet(src, 0, '8075');
  assert.equal(e.expression, '(ip.src.asnum in {16509 8075} or http.user_agent contains "x") and not cf.client.bot');
});

test('appendClause adds inside the guarded group', () => {
  const src = '(ip.src.asnum in {16509}) and not cf.client.bot';
  const e = appendClause(src, clauseText('ua', 'Chrome/158', {}));
  assert.equal(e.expression, '(ip.src.asnum in {16509} or http.user_agent contains "Chrome/158") and not cf.client.bot');
  const s = appendClause('ip.src in {1.2.3.4}', clauseText('ip', '5.6.7.0/24'));
  assert.equal(s.expression, 'ip.src in {1.2.3.4} or ip.src in {5.6.7.0/24}');
});

test('removeFromSet and removeClause are surgical', () => {
  const src = '(ip.src in {1.1.1.1 2.2.2.2 3.3.3.3}) or (ip.src.asnum in {1}) or (http.user_agent contains "z")';
  assert.equal(removeFromSet(src, 0, '2.2.2.2').expression, '(ip.src in {1.1.1.1 3.3.3.3}) or (ip.src.asnum in {1}) or (http.user_agent contains "z")');
  assert.equal(removeFromSet(src, 1, '1').expression, '(ip.src in {1.1.1.1 2.2.2.2 3.3.3.3}) or (http.user_agent contains "z")');
  assert.equal(removeClause(src, 0).expression, '(ip.src.asnum in {1}) or (http.user_agent contains "z")');
  assert.equal(removeClause(src, 2).expression, '(ip.src in {1.1.1.1 2.2.2.2 3.3.3.3}) or (ip.src.asnum in {1})');
  assert.throws(() => removeClause('ip.src in {1.1.1.1}', 0), /only this clause/);
});

test('parse errors make a rule complex instead of throwing', () => {
  assert.equal(analyze('ip.src in {1.2.3.4').class, 'complex');
  assert.throws(() => parse('ip.src in {1.2.3.4'));
});

test('a rule with geoip ASNs and other plain clauses is an editable OR-list; the other clauses stay as they are', () => {
  const expr = '(ip.src in {1.2.3.4}) or (ip.geoip.asnum in {14061 136907}) or (http.user_agent contains "curl/") or (http.user_agent eq "") or (http.referer contains "aocr.org")';
  const a = analyze(expr);
  assert.equal(a.class, 'simple');
  assert.deepEqual(a.clauses.map((c) => c.kind), ['ip-set', 'asn-set', 'ua-contains', 'other', 'other']);
  // An ASN goes into the geoip set; nothing else changes.
  const added = addToSet(expr, 1, '45102');
  assert.equal(added.expression, expr.replace('136907}', '136907 45102}'));
  // Appending and removing keep the "other" clauses byte for byte.
  assert.ok(appendClause(expr, 'ip.src in {5.6.7.8}').expression.startsWith(expr));
  assert.equal(removeClause(expr, 2).expression, expr.replace(' or (http.user_agent contains "curl/")', ''));
  // A real guard-less AND of unknown clauses is still read-only.
  assert.equal(analyze('http.referer contains "x" and ip.src in {1.2.3.4}').class, 'complex');
});

test('an AND of two clauses inside an OR-list is one opaque clause; a guard that is a plain comparison is still a guard', () => {
  const expr = '((ip.geoip.asnum eq 396982) and (http.user_agent contains "anthropic-ai")) or (ip.src in {1.2.3.4})';
  const a = analyze(expr);
  assert.equal(a.class, 'simple');
  assert.deepEqual(a.clauses.map((c) => c.kind), ['other', 'ip-set']);
  assert.ok(addToSet(expr, 1, '5.6.7.8').expression.startsWith('((ip.geoip.asnum eq 396982) and (http.user_agent contains "anthropic-ai")) or'));
  const g = analyze('(ip.src in {1.2.3.4} or http.user_agent contains "x") and ip.geoip.country ne "SE"');
  assert.equal(g.class, 'guarded');
  assert.equal(g.guard, 'ip.geoip.country ne "SE"');
  assert.equal(analyze('(ip.src in {1.2.3.4}) and (http.user_agent contains "x")').class, 'complex');
});

test('appendClause follows the list style: parenthesized list gets (clause), bare list stays bare (ujob.uk "Custom Challenge", 2026-12-13)', () => {
  const expr = '(ip.src in {1.2.3.0/24}) or (ip.src.asnum in {174 9009}) or (http.user_agent contains "SofyaBot")';
  const e = appendClause(expr, clauseText('ua', 'Zoniply'));
  assert.equal(e.expression, `${expr} or (http.user_agent contains "Zoniply")`);
  assert.equal(analyze(e.expression).clauses.at(-1).values[0], 'Zoniply');
  // A second append keeps the style, and removing the new clause restores the rule exactly.
  const e2 = appendClause(e.expression, clauseText('asn', '64500'));
  assert.ok(e2.expression.endsWith(' or (ip.src.asnum in {64500})'));
  assert.equal(removeClause(e2.expression, 4).expression, e.expression);
  assert.equal(removeClause(e.expression, 3).expression, expr);
  // A clause already in parentheses is not wrapped twice.
  assert.ok(appendClause(expr, '(ip.src in {5.6.7.8})').expression.endsWith(' or (ip.src in {5.6.7.8})'));
  // Bare lists keep bare clauses: a single clause, and the inside of a guarded group.
  assert.equal(appendClause('ip.src in {1.2.3.4}', clauseText('ip', '5.6.7.0/24')).expression, 'ip.src in {1.2.3.4} or ip.src in {5.6.7.0/24}');
  assert.equal(appendClause('(ip.src.asnum in {16509}) and not cf.client.bot', clauseText('ua', 'X')).expression, '(ip.src.asnum in {16509} or http.user_agent contains "X") and not cf.client.bot');
});
