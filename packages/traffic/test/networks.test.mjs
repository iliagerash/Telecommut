import test from 'node:test';
import assert from 'node:assert/strict';

const access = { accountId: 'acc', token: 'tok' };

test('networks: large offenders only, one row per ASN with its most frequent name; crawlers left out in the query', async () => {
  const { asnGroups, offenderMin } = await import('../src/analyzer.ts');
  const day = { label: '', from: '2026-12-04 00:00:00', to: '2026-12-05 00:00:00' };
  const min = offenderMin(day);
  const rows = [
    { asn: '8075', n: String(min + 500), ips: '40', uas: '5', unverified: '50', sent: '0', uncached: '900', with_ads: '0' },
    { asn: '2', n: String(min), ips: '300', uas: '90', unverified: '0', sent: '700', uncached: '10', with_ads: '700' }, // real users too: listed, whatever they got
    { asn: '1', n: String(min - 1), ips: '30', uas: '1', unverified: '0', sent: '0', uncached: '0', with_ads: '0' }, // under the threshold
    { asn: '3', n: String(min + 100), ips: '90', uas: '3', unverified: '0', sent: '0', uncached: '0', with_ads: '0' }, // ruled
  ];
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = String(init.body);
    sent.push(body);
    if (/AS k, blob4 AS v/.test(body)) return new Response(JSON.stringify({ data: [{ k: '8075', v: 'Microsoft', n: '9' }, { k: '8075', v: 'Other name', n: '2' }] }));
    if (/AS k, blob5 AS v/.test(body)) return new Response(JSON.stringify({ data: [{ k: '8075', v: 'US', n: '700' }, { k: '8075', v: 'DE', n: '300' }] }));
    if (/AS k, blob6 AS v/.test(body)) return new Response(JSON.stringify({ data: [{ k: '8075', v: 'UA one', n: '5' }, { k: '8075', v: 'UA two', n: '3' }] }));
    return new Response(JSON.stringify({ data: rows }));
  };
  try {
    const out = await asnGroups(access, { board: 'telecommut', homeCountry: 'DE', rules: [{ kind: 'asn', value: '3', action: 'good' }] }, day);
    assert.equal(min, 1000, 'the starting value, per day');
    assert.match(sent[0], /blob12 = '' AND \(blob13 = '' OR blob13 = 'Other bots'\)/, 'named and verified crawlers are left out in the query');
    assert.match(sent[0], /GROUP BY asn ORDER BY/, 'one row per ASN, not per ASN and name');
    assert.deepEqual(out.map((g) => g.asn), ['8075', '2']);
    assert.equal(out[0].org, 'Microsoft');
    assert.deepEqual([out[0].requests, out[0].unverified, out[0].uncached, out[0].uaCount, out[0].uas.map((u) => u.value)], [1500, 50, 900, 5, ['UA one', 'UA two']]);
    assert.deepEqual(out[0].countries, [{ value: 'US', n: 700 }, { value: 'DE', n: 300 }]);
  } finally {
    globalThis.fetch = real;
  }
});

test('subnets: "sent" lists the automated-looking ones that got GA and ads; "offender" the large ones, whatever they got', async () => {
  const { suspectsByPrefix, SENT_MIN_REQUESTS, offenderMin } = await import('../src/analyzer.ts');
  const day = { label: '', from: '2026-12-04 00:00:00', to: '2026-12-05 00:00:00' };
  const six = { label: '', from: '2026-12-04 00:00:00', to: '2026-12-04 06:00:00' };
  assert.equal(offenderMin(six), 250, 'a quarter of a day');
  const row = (prefix, o) => ({ prefix, asn: '64500', org: 'Net', n: '40', sent: '40', uncached: '20', ips: '1', uas: '1', countries: '1', utm_ref: '0', real_user: '0', with_ads: '0', ...o });
  const rows = [
    row('10.0.1.0/24'), // got GA and ads, automated: sent list
    row('10.0.2.0/24', { sent: String(SENT_MIN_REQUESTS - 1) }), // too few sent
    row('10.0.3.0/24', { real_user: '10' }), // 25% real users
    row('10.0.4.0/24', { utm_ref: '1' }), // a tracked visit
    row('10.0.5.0/24', { n: '1200', sent: '0' }), // large, refused: offender list only
    row('10.0.6.0/24', { n: '1200' }), // ruled
  ];
  const queries = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => (queries.push(String(init.body)), new Response(JSON.stringify({ data: rows })));
  try {
    const o = { board: 'telecommut', homeCountry: 'DE', rules: [{ kind: 'cidr', value: '10.0.6.0/24', action: 'good' }] };
    assert.deepEqual((await suspectsByPrefix(access, o, day, 'sent')).map((s) => s.key), ['10.0.1.0/24']);
    assert.match(queries[0], /blob20 = '1' OR blob14 = 'ads'/, 'sent: the ga column, or ads before it existed');
    const off = await suspectsByPrefix(access, o, day, 'offender');
    assert.deepEqual(off.map((s) => [s.key, s.sent, s.uncached]), [['10.0.5.0/24', 0, 20]]);
  } finally {
    globalThis.fetch = real;
  }
});
