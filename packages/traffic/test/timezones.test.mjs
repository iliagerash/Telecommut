import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visitorZones } from '../src/timezones.ts';

const offset = (timeZone, date) => new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(date).find((p) => p.type === 'timeZoneName').value;

test('a clock in any zone of the IP\'s country passes, one abroad does not', () => {
  const now = new Date();
  const passes = (clock, ip, country) => visitorZones(ip, country).split(',').some((z) => offset(z, now) === offset(clock, now));
  for (const clock of ['America/Tijuana', 'America/Hermosillo', 'America/Cancun', 'America/Mexico_City']) assert.ok(passes(clock, 'America/Mexico_City', 'MX'), clock);
  for (const clock of ['America/Los_Angeles', 'America/Chicago', 'Pacific/Honolulu']) assert.ok(passes(clock, 'America/New_York', 'US'), clock);
  assert.ok(passes('Australia/Perth', 'Australia/Sydney', 'AU'));
  assert.ok(!passes('Asia/Jakarta', 'Asia/Kolkata', 'IN'));
  assert.ok(!passes('UTC', 'America/Mexico_City', 'MX') && !passes('UTC', 'America/New_York', 'US'));
});

test('the IP\'s zone comes first and the list stays short', () => {
  assert.equal(visitorZones('Asia/Singapore', 'SG'), 'Asia/Singapore');
  assert.ok(visitorZones('America/Tijuana', 'MX').startsWith('America/Tijuana,'));
  assert.ok(visitorZones('America/New_York', 'US').length < 300);
});

test('an unknown zone skips the check; an unknown country leaves the IP\'s zone', () => {
  assert.equal(visitorZones('', 'MX'), '');
  assert.equal(visitorZones('bad zone;', 'MX'), '');
  for (const country of ['T1', 'XX', '', undefined]) assert.equal(visitorZones('Europe/Kyiv', country), 'Europe/Kyiv');
});
