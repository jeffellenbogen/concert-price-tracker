process.env.TZ = 'America/Denver';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { zoneSeries, compareLines, summarizeChange } = await import('../extension/lib/series.js');

const STARTS = '2027-01-09T19:30:00-05:00';
const snap = (takenAt, prices, o = {}) => ({
  id: takenAt, showId: 's1', takenAt, quantity: 2, status: 'ok', listingCount: prices.length, rawHtml: '',
  listings: prices.map((p) => ({ section: 'x', zone: o.zone || 'Lower', priceCents: p })),
  ...o,
});

test('median odd and even', () => {
  const r = zoneSeries([snap('2026-12-01T18:00:00Z', [100, 300, 200]), snap('2026-12-02T18:00:00Z', [100, 200])], STARTS, 2);
  assert.deepEqual(r.zones.Lower.map((p) => p.medianCents), [200, 150]);
  assert.equal(r.zones.Lower[0].minCents, 100);
  assert.equal(r.zones.Lower[0].count, 3);
  assert.deepEqual(r.totals.map((t) => t.count), [3, 2]);
});

test('daysOut is fractional', () => {
  const r = zoneSeries([snap('2026-12-03T00:30:00Z', [100])], '2026-12-04T12:30:00Z', 2);
  assert.equal(r.zones.Lower[0].daysOut, 1.5);
});

test('empty snapshot: total 0, no zone point', () => {
  const r = zoneSeries([snap('2026-12-01T18:00:00Z', [], { status: 'empty' })], STARTS, 2);
  assert.deepEqual(r.zones, {});
  assert.equal(r.totals.length, 1);
  assert.equal(r.totals[0].count, 0);
});

test('other quantity ignored', () => {
  const r = zoneSeries([snap('2026-12-01T18:00:00Z', [100], { quantity: 4 })], STARTS, 2);
  assert.deepEqual(r.zones, {});
  assert.deepEqual(r.totals, []);
});

test('gap Dec 2-3 between Dec 1 and Dec 4', () => {
  const r = zoneSeries([snap('2026-12-01T18:00:00Z', [1]), snap('2026-12-04T18:00:00Z', [1])], STARTS, 2);
  assert.deepEqual(r.gaps, [{ fromDay: '2026-12-02', toDay: '2026-12-03' }]);
});

test('no gap for consecutive days or one snapshot', () => {
  assert.deepEqual(zoneSeries([snap('2026-12-01T18:00:00Z', [1]), snap('2026-12-02T18:00:00Z', [1])], STARTS, 2).gaps, []);
  assert.deepEqual(zoneSeries([snap('2026-12-01T18:00:00Z', [1])], STARTS, 2).gaps, []);
});

const mkItem = (id, startsAt, pts) => ({
  show: { id, name: 'Sample Band', startsAt },
  series: { zones: { Lower: pts.map(([daysOut, medianCents, minCents = medianCents]) => ({ takenAt: 'x', daysOut, minCents, medianCents, count: 1 })) }, totals: [], gaps: [] },
});

test('compareLines: median price over the final 30 days', () => {
  const r = compareLines([mkItem('a', STARTS, [[40, 300], [30, 200], [10, 150], [-0.5, 120]])]);
  assert.equal(r.length, 1);
  assert.equal(r[0].label, 'Sample Band · 2027-01-09');
  assert.equal(r[0].name, 'Sample Band');
  assert.equal(r[0].date, '2027-01-09');
  assert.equal(r[0].showId, 'a');
  assert.equal(r[0].zone, 'Lower');
  assert.deepEqual(r[0].points, [{ daysOut: 30, cents: 200 }, { daysOut: 10, cents: 150 }]);
});

test('compareLines: lowest price, skipping checks with no price', () => {
  const r = compareLines([mkItem('a', STARTS, [[20, 200, 90], [10, 150, null], [5, 140, 80]])], { metric: 'lowest' });
  assert.deepEqual(r[0].points, [{ daysOut: 20, cents: 90 }, { daysOut: 5, cents: 80 }]);
});

test('compareLines: no line for a show with no checks in its final 30 days', () => {
  assert.deepEqual(compareLines([mkItem('a', STARTS, [[45, 200], [31, 100]])]), []);
});

test('summarizeChange skips sold-out (null price) and orders by LEVELS', () => {
  const prev = { status: 'ok', listings: [{ zone: 'Lower', priceCents: 130000 }, { zone: 'Upper', priceCents: 5000 }] };
  const curr = {
    status: 'ok',
    listings: [
      { zone: 'Upper', priceCents: 5000 }, { zone: 'Lower', priceCents: 122900 }, { zone: 'Lower', priceCents: 150000 },
      { zone: 'Floor', priceCents: 90000 }, { zone: 'Balcony', priceCents: 7000 }, { zone: 'Lower', priceCents: null },
    ],
  };
  assert.deepEqual(summarizeChange(prev, curr), [
    { zone: 'Floor', minCents: 90000, deltaCents: null },
    { zone: 'Lower', minCents: 122900, deltaCents: -7100 },
    { zone: 'Upper', minCents: 5000, deltaCents: 0 },
    { zone: 'Balcony', minCents: 7000, deltaCents: null },
  ]);
});

test('summarizeChange with no or empty previous -> null deltas', () => {
  const curr = { status: 'ok', listings: [{ zone: 'Lower', priceCents: 100 }] };
  assert.deepEqual(summarizeChange(null, curr), [{ zone: 'Lower', minCents: 100, deltaCents: null }]);
  assert.deepEqual(summarizeChange({ status: 'empty', listings: [] }, curr), [{ zone: 'Lower', minCents: 100, deltaCents: null }]);
});

test('zoneSeries groups by keysOf, and one listing can count in several groups', () => {
  const s1 = { quantity: 2, status: 'ok', takenAt: '2026-12-01T18:00:00Z', listings: [
    { zone: 'Floor', priceCents: 100 }, { zone: 'Floor', priceCents: 300 }, { zone: 'Lower', priceCents: 200 }] };
  const r = zoneSeries([s1], STARTS, 2, (l) => ['All seats', l.zone]);
  assert.equal(r.zones['All seats'][0].medianCents, 200);
  assert.equal(r.zones['All seats'][0].count, 3);
  assert.equal(r.zones.Floor[0].medianCents, 200);
  assert.equal(r.zones.Lower[0].count, 1);
  assert.equal(r.totals[0].count, 3, 'totals count listings once');
});
