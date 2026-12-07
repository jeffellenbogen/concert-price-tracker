process.env.TZ = 'America/Denver';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { isPlaceholder, comparisonSnapshot, groupStats, goneNew, cellDelta, groupSeries, levelOnly } =
  await import('../extension/lib/stats.js');

const L = (o) => ({ listingId: null, section: 'x', seats: '1 - 2', ticketCount: 2, priceCents: 10000, ...o });
const G = () => ({ level: 'Lower', view: 'Side, near' });
const KEY = 'Lower|Side, near';
const local = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString();

test('placeholder', () => {
  assert.equal(isPlaceholder(L({ seats: '9001 - 9004' })), true);
  assert.equal(isPlaceholder(L({ seats: '7 - 8' })), false);
  assert.equal(isPlaceholder(L({ seats: null })), false);
});

test('medians exclude placeholders', () => {
  const m = groupStats([L({ priceCents: 10000 }), L({ priceCents: 20000 }), L({ priceCents: 2000000, seats: '9001 - 9002' })], G);
  const c = m.get(KEY);
  assert.deepEqual(
    { count: c.count, lowCents: c.lowCents, medianCents: c.medianCents, highCents: c.highCents, flagged: c.flagged },
    { count: 3, lowCents: 10000, medianCents: 15000, highCents: 20000, flagged: 1 },
  );
});

test('all placeholders', () => {
  const c = groupStats([L({ seats: '9001' }), L({ seats: '9005' })], G).get(KEY);
  assert.equal(c.count, 2);
  assert.equal(c.flagged, 2);
  assert.equal(c.lowCents, null);
  assert.equal(c.medianCents, null);
  assert.equal(c.highCents, null);
});

test('sold-out tier', () => {
  const c = groupStats([L({ seats: null, priceCents: null, ticketCount: 0, soldOut: true })], G, { layout: 'tiers' }).get(KEY);
  assert.equal(c.soldOut, true);
  assert.equal(c.lowCents, null);
  assert.equal(c.ticketsLeft, 0);
  assert.deepEqual(c.sections, ['x']);
});

test('ticketsLeft only for tiers, sums known counts', () => {
  const ls = [L({ ticketCount: 2 }), L({ ticketCount: null })];
  assert.equal(groupStats(ls, G).get(KEY).ticketsLeft, null);
  assert.equal(groupStats(ls, G, { layout: 'tiers' }).get(KEY).ticketsLeft, 2);
  assert.equal(groupStats(ls, G).get(KEY).soldOut, false);
});

test('comparison prefers an earlier day', () => {
  const mk = (id, takenAt, quantity = 2) => ({ id, takenAt, quantity });
  const a = mk('a', local(1, 21)), b = mk('b', local(2, 9)), c = mk('c', local(2, 9, 3));
  assert.equal(comparisonSnapshot([a, b, c], c).id, 'a');
  assert.equal(comparisonSnapshot([b, c], c).id, 'b');
  assert.equal(comparisonSnapshot([a], a), null);
  assert.equal(comparisonSnapshot([mk('q', local(1, 9), 4), b], b), null);
});

test('goneNew', () => {
  const prev = Array.from({ length: 64 }, (_, i) => L({ listingId: `id${i}` }));
  const curr = [...prev.slice(4), L({ listingId: 'n1' }), L({ listingId: 'n2' }), L({ listingId: null })];
  const r = goneNew(prev, curr, G);
  assert.equal(r.goneTotal, 4);
  assert.equal(r.addedTotal, 2);
  assert.equal(r.gone.get(KEY), 4);
  assert.equal(r.added.get(KEY), 2);
  assert.equal(goneNew(null, curr, G).addedTotal, 0);
  assert.equal(goneNew([], curr, G).goneTotal, 0);
});

test('cellDelta null-safe', () => {
  const c = (m, l) => ({ medianCents: m, lowCents: l });
  assert.equal(cellDelta(c(100, 50), undefined), null);
  assert.equal(cellDelta(c(null, null), c(100, 50)), null);
  assert.equal(cellDelta(c(100, 50), c(null, null)), null);
  assert.deepEqual(cellDelta(c(90, 40), c(100, 50)), { medianDeltaCents: -10, lowDeltaCents: -10, medianPct: -10 });
});

test('groupSeries', () => {
  const starts = new Date(2026, 11, 11, 19).toISOString();
  const snaps = [
    { takenAt: local(1, 19), quantity: 2, status: 'ok', listings: [L({ priceCents: 100 }), L({ priceCents: 300 })] },
    { takenAt: local(2, 19), quantity: 2, status: 'ok', listings: [L({ priceCents: 200 })] },
    { takenAt: local(3, 19), quantity: 2, status: 'empty', listings: [] },
    { takenAt: local(4, 19), quantity: 4, status: 'ok', listings: [L()] },
  ];
  const pts = groupSeries(snaps, starts, 2, G, KEY);
  assert.equal(pts.length, 2);
  assert.deepEqual(pts.map((p) => [p.daysOut, p.lowCents, p.medianCents, p.count]), [[10, 100, 200, 2], [9, 200, 200, 1]]);
});

test('levelOnly', () => {
  assert.deepEqual(levelOnly(G)('z'), { level: 'Lower', view: 'All' });
});

test('comparisonSnapshot skips empty snapshots (final review 6)', () => {
  const snap = (d, status, extra = {}) => ({ quantity: 2, takenAt: local(d, 9), status, listings: [], ...extra });
  const cur = snap(5, undefined);
  assert.equal(comparisonSnapshot([snap(3, undefined, { id: 'good' }), snap(4, 'empty')], cur).id, 'good');
  assert.equal(comparisonSnapshot([snap(4, 'empty')], cur), null);
});
