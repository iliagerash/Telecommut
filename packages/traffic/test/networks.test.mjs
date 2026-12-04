import test from 'node:test';
import assert from 'node:assert/strict';

const access = { accountId: 'acc', token: 'tok' };

test('networks: one row per ASN with its most frequent name; unverified counted, verified crawlers not; thin, human and ruled networks left out', async () => {
  const { asnGroups, ASN_MIN_REQUESTS } = await import('../src/analyzer.ts');
  const rows = [
    { asn: '8075', n: '1000', ips: '40', uas: '5', countries: '3', unverified: '50', real_user: '0', with_ads: '10' },
    { asn: '396982', n: '129', ips: '1', uas: '4', countries: '3', unverified: '9', real_user: '1', with_ads: '0' },
    { asn: '1', n: String(ASN_MIN_REQUESTS - 1), ips: '30', uas: '1', countries: '1', unverified: '0', real_user: '0', with_ads: '0' },
    { asn: '2', n: '800', ips: '300', uas: '90', countries: '1', unverified: '0', real_user: '300', with_ads: '700' },
    { asn: '3', n: '900', ips: '90', uas: '3', countries: '1', unverified: '0', real_user: '0', with_ads: '0' },
  ];
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = String(init.body);
    sent.push(body);
    // the grouped follow-up queries (name and user agent per ASN)
    if (/AS k, blob4 AS v/.test(body)) return new Response(JSON.stringify({ data: [{ k: '214483', v: 'Quantumbeam', n: '9' }, { k: '8075', v: 'Microsoft', n: '9' }, { k: '8075', v: 'Other name', n: '2' }] }));
    if (/AS k, blob5 AS v/.test(body)) return new Response(JSON.stringify({ data: [{ k: '8075', v: 'US', n: '700' }, { k: '8075', v: 'DE', n: '300' }] }));
    if (/AS k, blob6 AS v/.test(body)) return new Response(JSON.stringify({ data: [{ k: '8075', v: 'UA one', n: '5' }, { k: '8075', v: 'UA two', n: '3' }] }));
    return new Response(JSON.stringify({ data: rows }));
  };
  try {
    const out = await asnGroups(access, { board: 'telecommut', homeCountry: 'DE', rules: [{ kind: 'asn', value: '3', action: 'good' }] }, { label: '', from: '2026-12-04 00:00:00', to: '2026-12-05 00:00:00' });
    assert.match(sent[0], /AND \(blob13 = '' OR blob12 = ''\)/, 'verified crawlers are filtered out in the query');
    assert.match(sent[0], /GROUP BY asn ORDER BY/, 'one row per ASN, not per ASN and name');
    assert.deepEqual(out.map((g) => g.asn), ['8075', '396982']);
    assert.equal(out[0].org, 'Microsoft');
    assert.deepEqual([out[0].requests, out[0].unverified, out[0].uaCount, out[0].uas.map((u) => u.value)], [1000, 50, 5, ['UA one', 'UA two']]);
    assert.deepEqual(out[0].countries, [{ value: 'US', n: 700 }, { value: 'DE', n: 300 }]);
  } finally {
    globalThis.fetch = real;
  }
});

test('subnets: listed from the minimum requests whatever the number of IPs; real users, tracked visits, named crawlers and ruled ones stay out', async () => {
  const { suspectsByPrefix, SUBNET_MIN_REQUESTS } = await import('../src/analyzer.ts');
  const row = (prefix, o) => ({ prefix, asn: '64500', org: 'Net', n: '40', ips: '1', uas: '1', countries: '1', utm_ref: '0', real_user: '0', named_bot: '0', with_ads: '0', ...o });
  const rows = [
    row('10.0.1.0/24'), // one IP only: listed now
    row('10.0.2.0/24', { n: String(SUBNET_MIN_REQUESTS - 1) }), // under the minimum
    row('10.0.3.0/24', { real_user: '10' }), // 25% real users
    row('10.0.4.0/24', { utm_ref: '1' }), // a tracked visit
    row('10.0.5.0/24', { named_bot: '30' }), // mostly a named crawler
    row('10.0.6.0/24'), // ruled
  ];
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: rows }));
  try {
    const out = await suspectsByPrefix(access, { board: 'telecommut', homeCountry: 'DE', rules: [{ kind: 'cidr', value: '10.0.6.0/24', action: 'good' }] }, { label: '', from: '2026-12-04 00:00:00', to: '2026-12-05 00:00:00' });
    assert.deepEqual(out.map((s) => s.key), ['10.0.1.0/24']);
  } finally {
    globalThis.fetch = real;
  }
});
