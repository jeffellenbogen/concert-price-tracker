process.env.TZ = 'America/Denver';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { localDateKey, dueShows, showsToFinish, nextReminderAt } = await import('../extension/lib/due.js');

const show = (o = {}) => ({
  id: 's1', site: 'stubhub', eventId: '1', url: 'u', name: 'N', venue: 'V', city: 'C',
  startsAt: '2027-01-09T19:30:00-05:00', quantity: 2, status: 'active', runLabel: '', addedAt: '2026-12-01T00:00:00Z',
  ...o,
});
const now = new Date('2026-12-06T18:00:00Z'); // 11:00 Denver, Dec 6

test('localDateKey uses local date', () => {
  assert.equal(localDateKey(new Date('2026-12-07T05:00:00Z')), '2026-12-06');
  assert.equal(localDateKey(new Date('2026-12-07T07:00:00Z')), '2026-12-07');
});

test('no snapshots -> due', () => {
  assert.deepEqual(dueShows([show()], {}, now).map(s => s.id), ['s1']);
});

test('snapshot earlier today local -> not due', () => {
  assert.equal(dueShows([show()], { s1: '2026-12-06T14:00:00Z' }, now).length, 0);
});

test('snapshot yesterday 23:30 local -> due', () => {
  assert.equal(dueShows([show()], { s1: '2026-12-07T06:30:00Z' }, new Date('2026-12-07T15:00:00Z')).length, 1);
  assert.equal(dueShows([show()], { s1: '2026-12-06T06:30:00Z' }, now).length, 1);
});

test('start time boundary', () => {
  const at = new Date('2027-01-10T00:31:00Z');
  assert.equal(dueShows([show()], {}, at).length, 0);
  assert.equal(showsToFinish([show()], at).length, 1);
  const before = new Date('2027-01-10T00:29:00Z');
  assert.equal(dueShows([show()], {}, before).length, 1);
  assert.equal(showsToFinish([show()], before).length, 0);
});

test('paused not due; paused/active finish; finished not', () => {
  assert.equal(dueShows([show({ status: 'paused' })], {}, now).length, 0);
  const at = new Date('2027-01-10T00:31:00Z');
  assert.equal(showsToFinish([show({ status: 'paused' })], at).length, 1);
  assert.equal(showsToFinish([show({ status: 'finished' })], at).length, 0);
});

test('nextReminderAt', () => {
  const a = nextReminderAt('09:00', new Date(2026, 11, 6, 8, 0, 0));
  assert.equal(a.getTime(), new Date(2026, 11, 6, 9, 0, 0).getTime());
  const b = nextReminderAt('09:00', new Date(2026, 11, 6, 9, 0, 1));
  assert.equal(b.getTime(), new Date(2026, 11, 7, 9, 0, 0).getTime());
});
