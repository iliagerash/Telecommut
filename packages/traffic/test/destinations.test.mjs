import test from 'node:test';
import assert from 'node:assert/strict';
import { saveDestinations } from '../src/waf/service.ts';

const rules = [
  { id: 'r-ips', description: 'Block IPs', action: 'block', enabled: true, expression: '(ip.src in {1.1.1.1 2.2.2.2}) or (ip.src in {3.3.3.3})' },
  { id: 'r-asn', description: 'Challenge ASNs', action: 'challenge', enabled: true, expression: '(ip.src.asnum in {64500 64501})' },
];
function ctx() {
  const log = [];
  const stmt = (sql) => ({ bind: (...args) => ({ sql, args, first: async () => null, run: async () => ({ meta: { changes: 1 } }) }) });
  return {
    log,
    db: { prepare: stmt, batch: async (list) => (log.push(...list), list.map(() => ({ meta: { changes: 1 } }))) },
    zone: 'telecommut.com', zoneId: 'z1', accountId: 'acc', wafToken: 'tok', listName: 'cloud_bots', board: 'telecommut', host: 'telecommut.com', actor: 'admin@example.com',
  };
}
async function withRules(fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true, result: { id: 'rs1', rules } }));
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test('several destinations are saved and removed in one batch', async () => {
  const c = ctx();
  const r = await withRules(() => saveDestinations(c, [
    { action: 'block-ip', ruleId: 'r-ips', clause: 0 },
    { action: 'challenge-asn', ruleId: 'r-asn', clause: 0 },
    { action: 'block-asn', ruleId: null, clause: null },
  ]));
  assert.deepEqual(r, { saved: 2, removed: 1 });
  assert.equal(c.log.length, 3);
  assert.match(c.log[0].sql, /INSERT INTO waf_destinations/);
  assert.deepEqual(c.log[0].args.slice(0, 6), ['telecommut.com', 'block-ip', 'rs1', 'r-ips', 'Block IPs', 0]);
  assert.match(c.log[2].sql, /DELETE FROM waf_destinations/);
});

test('one bad row stops the whole save: nothing is written', async () => {
  const c = ctx();
  await assert.rejects(
    withRules(() => saveDestinations(c, [
      { action: 'block-ip', ruleId: 'r-ips', clause: 0 },
      { action: 'challenge-ip', ruleId: 'r-asn', clause: 0 }, // an asn set is not an ip set
    ])),
    /challenge-ip: clause 1 is not a zone-wide ip-set/,
  );
  assert.equal(c.log.length, 0);
  await assert.rejects(withRules(() => saveDestinations(c, [{ action: 'block-ip', ruleId: 'nope', clause: null }])), /block-ip: no such rule/);
  assert.equal(c.log.length, 0);
});

test('nothing to change: no request, no write', async () => {
  const c = ctx();
  assert.deepEqual(await saveDestinations(c, []), { saved: 0, removed: 0 });
  assert.equal(c.log.length, 0);
});
