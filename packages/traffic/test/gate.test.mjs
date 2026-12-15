// The gate (GA and ads), classification and the visit cookie (packages/traffic/src). Run: pnpm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asnGroup, browserTag, chromeMajor, cidrInCidr, crawlerName, ipInCidr, ipPrefix } from '../src/classify.ts';
import { decide } from '../src/gate.ts';
import { readVisit, visitCookie } from '../src/visit.ts';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const req = (over = {}) => ({ referer: 'https://www.bing.com/', asn: 3301, host: 'telecommut.com', visit: false, rateExceeded: false, ...over });
const verdict = (d) => [d.ok, d.reason];

test('prefixes and CIDR matching', () => {
  assert.equal(ipPrefix('203.0.113.77'), '203.0.113.0/24');
  assert.equal(ipPrefix('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.ok(ipInCidr('203.0.113.77', '203.0.113.0/24'));
  assert.ok(!ipInCidr('203.0.114.1', '203.0.113.0/24'));
  assert.ok(ipInCidr('2001:db8::1', '2001:db8::/32'));
  assert.ok(cidrInCidr('203.0.113.0/25', '203.0.112.0/23'));
  assert.ok(!cidrInCidr('203.0.112.0/22', '203.0.112.0/23'));
});

test('crawler names, browsers and networks by ASN only', () => {
  assert.equal(crawlerName('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'), 'Bingbot');
  assert.equal(crawlerName(CHROME), '');
  assert.equal(crawlerName(CHROME, 'AI Crawler'), 'AI Crawler (unnamed)');
  assert.equal(chromeMajor(CHROME), 131);
  assert.equal(browserTag(CHROME), 'chrome/131');
  assert.equal(asnGroup(16509), 'cloud');
  assert.equal(asnGroup(43515), 'cloud', "Google's own network");
  assert.equal(asnGroup(394380), 'cloud', 'Leaseweb');
  for (const people of [13335, 36183, 16591, 36384]) assert.equal(asnGroup(people), null, `AS${people} carries real people`);
});

test('everything outside the three checks gets GA and ads (the page decides the rest)', () => {
  assert.deepEqual(verdict(decide(req())), [true, 'ok']);
  assert.deepEqual(verdict(decide(req({ referer: '' }))), [true, 'ok'], 'no landing rule');
  assert.deepEqual(verdict(decide(req({ referer: 'https://www.google.com/' }))), [true, 'ok'], 'no google-foreign');
  assert.deepEqual(verdict(decide(req({ referer: 'https://telecommut.com/jobs/1', visit: true }))), [true, 'ok'], 'an internal click');
  assert.deepEqual(verdict(decide(req({ referer: 'https://weworkremotely.com/' }))), [true, 'ok'], 'another site');
});

test('the three checks: network, own-host referer without the cookie, rate cap', () => {
  assert.deepEqual(verdict(decide(req({ asn: 16509 }))), [false, 'asn-group:cloud']);
  assert.deepEqual(verdict(decide(req({ asn: 15169 }))), [false, 'asn-group:cloud'], "Google's crawlers, AdSense's included");
  assert.deepEqual(verdict(decide(req({ asn: 32934 }))), [false, 'asn-group:meta']);
  assert.deepEqual(verdict(decide(req({ referer: 'https://telecommut.com/jobs/1' }))), [false, 'self-referer']);
  assert.deepEqual(verdict(decide(req({ referer: 'https://www.telecommut.com/' }))), [false, 'self-referer']);
  assert.deepEqual(verdict(decide(req({ rateExceeded: true }))), [false, 'rate']);
});

test('visit cookie: signed, and a forged one is ignored', async () => {
  const cookie = await visitCookie('secret');
  const value = cookie.split(';')[0];
  assert.equal(await readVisit(value, 'secret'), true);
  assert.equal(await readVisit(value, 'other-secret'), false);
  assert.equal(await readVisit(value.replace('.e.', '.n.'), 'secret'), false);
  assert.equal(await readVisit('', 'secret'), false);
  assert.match(cookie, /HttpOnly; SameSite=Lax/);
});
