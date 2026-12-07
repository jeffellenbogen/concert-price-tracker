import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventIdFromUrl, guessTimeZone, toStartsAt, parseHeaderDate, yearFromUrl } from '../extension/lib/eventinfo.js';

const url = 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317';

test('eventIdFromUrl', () => {
  assert.equal(eventIdFromUrl(url), '900296317');
  assert.equal(eventIdFromUrl(url + '?quantity=2'), '900296317');
  assert.equal(eventIdFromUrl('https://www.stubhub.com/'), null);
});

test('yearFromUrl', () => {
  assert.equal(yearFromUrl(url), 2027);
  assert.equal(yearFromUrl('https://www.stubhub.com/'), null);
});

test('guessTimeZone', () => {
  assert.equal(guessTimeZone('New York'), 'America/New_York');
  assert.equal(guessTimeZone('Los Angeles'), 'America/Los_Angeles');
  assert.equal(guessTimeZone('Morrison'), 'America/Denver');
  assert.equal(guessTimeZone('Atlantis', 'America/Denver'), 'America/Denver');
});

test('toStartsAt is DST-correct', () => {
  assert.equal(toStartsAt({ year: 2027, month: 1, day: 9, hour: 19, minute: 30 }, 'America/New_York'), '2027-01-09T19:30:00-05:00');
  assert.equal(toStartsAt({ year: 2027, month: 7, day: 2, hour: 19, minute: 30 }, 'America/New_York'), '2027-07-02T19:30:00-04:00');
  assert.equal(toStartsAt({ year: 2027, month: 7, day: 2, hour: 19, minute: 30 }, 'America/Denver'), '2027-07-02T19:30:00-06:00');
});

test('parseHeaderDate', () => {
  assert.deepEqual(parseHeaderDate('Sat, Jan 9 • 7:30 PM', 2027), { year: 2027, month: 1, day: 9, hour: 19, minute: 30 });
  assert.deepEqual(parseHeaderDate('Fri, Dec 31 • 12:00 AM', 2027), { year: 2027, month: 12, day: 31, hour: 0, minute: 0 });
  assert.equal(parseHeaderDate('garbage', 2027), null);
});
