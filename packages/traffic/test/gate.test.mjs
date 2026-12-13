// Ad gate, classification and the visit cookie (packages/traffic/src). Run: pnpm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserTag, chromeMajor, cidrInCidr, crawlerName, ipInCidr, ipPrefix, isDatacenter } from '../src/classify.ts';
import { analyticsBlock, decideAds, landingState } from '../src/gate.ts';
import { readVisit, visitCookie } from '../src/visit.ts';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const config = { boardCountry: 'SE', internalHosts: ['telecommut.com'], denyUserAgents: [], denyAsns: [], allowAsns: [], targetCountries: [], chromeStable: 131, rules: [] };
const req = (over = {}) => ({
  ua: CHROME, referer: 'https://www.bing.com/', utmSource: '', ip: '81.1.2.3', asn: 3301, asOrg: 'Telia Company AB', country: 'SE',
  verifiedBotCategory: '', host: 'www.telecommut.com', visit: null, rateExceeded: false, ...over,
});

test('prefixes and CIDR matching', () => {
  assert.equal(ipPrefix('203.0.113.77'), '203.0.113.0/24');
  assert.equal(ipPrefix('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.ok(ipInCidr('203.0.113.77', '203.0.113.0/24'));
  assert.ok(!ipInCidr('203.0.114.1', '203.0.113.0/24'));
  assert.ok(ipInCidr('2001:db8::1', '2001:db8::/32'));
  assert.ok(cidrInCidr('203.0.113.0/25', '203.0.112.0/23'));
  assert.ok(!cidrInCidr('203.0.112.0/22', '203.0.112.0/23'));
});

test('crawler names, browsers and data centres', () => {
  assert.equal(crawlerName('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'), 'Bingbot');
  assert.equal(crawlerName(CHROME), '');
  assert.equal(crawlerName(CHROME, 'AI Crawler'), 'AI Crawler (unnamed)');
  assert.equal(chromeMajor(CHROME), 131);
  assert.equal(browserTag(CHROME), 'chrome/131');
  assert.ok(isDatacenter('Amazon.com, Inc.', 16509));
  assert.ok(!isDatacenter('Akamai International B.V.', 36183), 'iCloud Private Relay egress is people');
});

test('a person from Bing gets ads, and the visit stays eligible', () => {
  const d = decideAds(req(), config);
  assert.deepEqual([d.ads, d.reason, d.visit], [true, 'ok', 'eligible']);
  const next = decideAds(req({ referer: 'https://www.telecommut.com/jobb/', visit: 'eligible' }), config);
  assert.equal(next.ads, true);
});

test('landing rule: no referer, or an internal referer without the cookie, means no ads for the visit', () => {
  assert.equal(decideAds(req({ referer: '' }), config).reason, 'landing');
  assert.equal(decideAds(req({ referer: 'https://www.telecommut.com/jobb/' }), config).reason, 'landing');
  assert.equal(decideAds(req({ referer: 'https://other.telecommut.com/' }), config).reason, 'landing', 'sibling boards are internal');
  assert.equal(decideAds(req({ referer: '', utmSource: 'newsletter' }), config).ads, true);
  assert.equal(decideAds(req({ visit: 'ineligible', referer: 'https://www.bing.com/' }), config).reason, 'visit');
  assert.equal(landingState({ referer: '', utmSource: '', host: 'www.telecommut.com' }), 'ineligible');
});

test('bots and networks', () => {
  assert.equal(decideAds(req({ ua: 'Mediapartners-Google' }), config).ads, true);
  assert.equal(decideAds(req({ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', verifiedBotCategory: 'Search Engine Crawler' }), config).ads, true);
  assert.equal(decideAds(req({ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }), config).reason, 'fake-search-bot');
  assert.equal(decideAds(req({ ua: 'Jooble crawler' }), config).reason, 'aggregator');
  assert.equal(decideAds(req({ ua: 'python-requests/2.31' }), config).reason, 'bot-ua');
  assert.equal(decideAds(req({ verifiedBotCategory: 'Monitoring & Analytics' }), config).reason, 'verified-bot');
  assert.equal(decideAds(req({ asn: 16509, asOrg: 'Amazon.com, Inc.' }), config).reason, 'asn-group:cloud');
  assert.equal(decideAds(req({ asn: 99999, asOrg: 'Hetzner Online GmbH' }), config).reason, 'datacenter');
  assert.equal(decideAds(req({ rateExceeded: true }), config).reason, 'rate');
  assert.equal(decideAds(req({ ua: CHROME.replace('131.0', '158.0') }), config).reason, 'future-browser');
  assert.equal(decideAds(req({ asn: 16509, asOrg: 'Amazon.com, Inc.' }), { ...config, allowAsns: [16509] }).ads, true);
});

test('board rules and countries', () => {
  const rules = [{ kind: 'cidr', value: '81.1.2.0/24', action: 'no-ads' }];
  assert.equal(decideAds(req(), { ...config, rules }).reason, 'cidr-rule:no-ads');
  assert.equal(decideAds(req(), { ...config, rules: [{ kind: 'ip', value: '81.1.2.3', action: 'good' }] }).ads, true);
  assert.equal(decideAds(req({ country: 'DE' }), { ...config, targetCountries: ['SE'] }).reason, 'country');
  assert.equal(decideAds(req({ referer: 'https://www.google.com/', country: 'DE' }), config).reason, 'google-foreign');
  assert.equal(decideAds(req({ referer: 'https://www.google.com/', country: 'DE', utmSource: 'x' }), config).ads, true);
});

test('visit cookie: signed, and a forged one is ignored', async () => {
  const cookie = await visitCookie('eligible', 'secret');
  const value = cookie.split(';')[0];
  assert.equal(await readVisit(value, 'secret'), 'eligible');
  assert.equal(await readVisit(value, 'other-secret'), null);
  assert.equal(await readVisit(value.replace('.e.', '.n.'), 'secret'), null);
  assert.match(cookie, /HttpOnly; SameSite=Lax/);
});

test('analytics: no GA for cloud networks or a same-host referer without the visit cookie', () => {
  const r = (over = {}) => ({ referer: '', host: 'se.joblocator.io', visit: null, asn: 3301, asOrg: 'Telia Company AB', ...over });
  assert.equal(analyticsBlock(r()), null);
  assert.equal(analyticsBlock(r({ referer: 'https://www.bing.com/' })), null);
  assert.equal(analyticsBlock(r({ asn: 14061, asOrg: 'DigitalOcean, LLC' })), 'network');
  assert.equal(analyticsBlock(r({ asn: 64512, asOrg: 'Hetzner Online GmbH' })), 'network');
  assert.equal(analyticsBlock(r({ referer: 'https://se.joblocator.io/jobs/view/1' })), 'self-referer');
  // a real internal click carries the cookie; a sibling board is another host
  assert.equal(analyticsBlock(r({ referer: 'https://se.joblocator.io/jobs/view/1', visit: 'ineligible' })), null);
  assert.equal(analyticsBlock(r({ referer: 'https://pl.joblocator.io/' })), null);
});
