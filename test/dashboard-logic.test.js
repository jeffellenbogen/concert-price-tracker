import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { SEAT_TYPES } from '../extension/lib/groups.js';
import { gapRanges, sortRows, needsExportNudge, groupRuns, splitFinished, showSummary, latestRows, compareLabel, compareDash, compareShowOn, checkedStatus, gridModel, tierModel, moveTargets, sectionRows, timeUnit, timeOutLabel } from '../extension/lib/dashboard-logic.js';
import { scrapePage } from '../extension/lib/scrape.js';
import { normalizeListing } from '../extension/lib/parse.js';
import { SEATED_VIEWS } from '../extension/lib/groups.js';

test('gapRanges maps day keys to days-out ranges', () => {
  const startsAt = new Date(2027, 0, 11, 20).toISOString(); // Jan 11 20:00 local
  const [g] = gapRanges([{ fromDay: '2027-01-03', toDay: '2027-01-04' }], startsAt);
  // Jan 3 00:00 -> Jan 5 00:00; show is 8.83 .. 6.83 days after those
  assert.ok(Math.abs(g.to - (8 + 20 / 24)) < 0.05);
  assert.ok(Math.abs(g.from - (6 + 20 / 24)) < 0.05);
  assert.deepEqual(gapRanges([], startsAt), []);
});

test('sortRows by number, text, direction; stable tie on price', () => {
  const rows = [{ section: '101', zone: 'Lower', priceCents: 300 }, { section: '9', zone: 'Upper', priceCents: 100 }, { section: '101', zone: 'Lower', priceCents: 200 }];
  assert.deepEqual(sortRows(rows, 'priceCents').map(r => r.priceCents), [100, 200, 300]);
  assert.deepEqual(sortRows(rows, 'priceCents', 'desc').map(r => r.priceCents), [300, 200, 100]);
  assert.deepEqual(sortRows(rows, 'section').map(r => r.section), ['9', '101', '101']);
  assert.deepEqual(sortRows(rows, 'zone').map(r => r.priceCents), [200, 300, 100]);
  assert.equal(rows[0].priceCents, 300); // input untouched
});

test('needsExportNudge', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  assert.equal(needsExportNudge(null, false, now), false);
  assert.equal(needsExportNudge(null, true, now), true);
  assert.equal(needsExportNudge('2026-12-10T00:00:00Z', true, now), false);
  assert.equal(needsExportNudge('2026-12-06T00:00:00Z', true, now), false); // exactly 14d
  assert.equal(needsExportNudge('2026-12-05T23:00:00Z', true, now), true);
  assert.equal(needsExportNudge('garbage', true, now), true);
});

const sh = (id, over = {}) => ({ id, name: 'Sample Band', venue: 'Arena', runLabel: null, status: 'active', quantity: 2, startsAt: '2026-12-31T20:00:00Z', ...over });

test('groupRuns chains unlabeled same artist+venue within 14 days', () => {
  const g = groupRuns([sh(1), sh(2, { startsAt: '2027-01-09T20:00:00Z' })]);
  assert.equal(g.length, 1);
  assert.equal(g[0].title, 'Sample Band · Arena');
  assert.deepEqual(g[0].shows.map((s) => s.id), [1, 2]);
});

test('groupRuns: other venue is a separate run; chain of 10-day gaps is one; 20-day gap splits', () => {
  assert.equal(groupRuns([sh(1), sh(2, { venue: 'Fenway', startsAt: '2027-01-09T20:00:00Z' })]).length, 2);
  const day = (n) => new Date(Date.parse('2027-01-01T00:00:00Z') + n * 86400000).toISOString();
  assert.equal(groupRuns([sh(1, { startsAt: day(0) }), sh(2, { startsAt: day(10) }), sh(3, { startsAt: day(20) })]).length, 1);
  const two = groupRuns([sh(1, { startsAt: day(0) }), sh(2, { startsAt: day(20) })]);
  assert.equal(two.length, 2);
});

test('groupRuns uses run labels, sorts groups by first date', () => {
  const g = groupRuns([
    sh(1, { name: 'A', runLabel: 'Tour', startsAt: '2027-02-01T00:00:00Z' }),
    sh(2, { name: 'B', startsAt: '2027-01-01T00:00:00Z', venue: 'X' }),
    sh(3, { name: 'A2', runLabel: 'Tour', startsAt: '2027-01-15T00:00:00Z' }),
  ]);
  assert.deepEqual(g.map((x) => x.title), ['B · X', 'Tour']);
  assert.deepEqual(g[1].shows.map((s) => s.id), [3, 1]);
});

test('splitFinished keeps paused in active', () => {
  const r = splitFinished([sh(1), sh(2, { status: 'paused' }), sh(3, { status: 'finished' })]);
  assert.deepEqual(r.active.map((s) => s.id), [1, 2]);
  assert.deepEqual(r.finished.map((s) => s.id), [3]);
});

const L = (id, cents, extra = {}) => ({ listingId: id, section: '101', seats: '1-2', priceCents: cents, ...extra });
test('showSummary: deltas vs earlier same-day check, gone/new, placeholders excluded', () => {
  const show = sh(1, { startsAt: '2027-01-11T20:00:00Z' });
  const snaps = [
    { quantity: 2, status: 'ok', takenAt: '2027-01-01T12:00:00Z', layout: 'listings', listings: [L(1, 100), L(2, 200), L(3, 300), L(4, 400), L(5, 500)] },
    { quantity: 2, status: 'ok', takenAt: '2027-01-01T12:03:00Z', layout: 'listings', listings: [L(4, 400), L(5, 500), L(6, 600), L(7, 700, { seats: '9001' }), L(8, 50, { priceCents: null })] },
  ];
  const s = showSummary(show, snaps, Date.parse('2027-01-01T12:05:00Z'));
  assert.equal(s.listings, 5);
  assert.equal(s.lowCents, 400);
  assert.equal(s.medianCents, 500);
  assert.equal(s.lowDeltaCents, 300);
  assert.equal(s.medianDeltaCents, 200); // 500 vs prev median 300
  assert.equal(s.goneTotal, 3);
  assert.equal(s.addedTotal, 3);
  assert.equal(s.daysOut, 10);
  assert.equal(s.lastTakenAt, '2027-01-01T12:03:00Z');
  assert.equal(s.layout, 'listings');
});

test('showSummary: 64 listings then 62 (4 gone, 2 added) three minutes apart', () => {
  const show = sh(1, { startsAt: '2027-01-11T20:00:00Z' });
  const prev = Array.from({ length: 64 }, (_, i) => L(i + 1, 1000 + i));
  const curr = [...prev.slice(4), L(101, 900), L(102, 950)];
  const snaps = [
    { quantity: 2, status: 'ok', takenAt: '2027-01-01T12:00:00Z', listings: prev },
    { quantity: 2, status: 'ok', takenAt: '2027-01-01T12:03:00Z', listings: curr },
  ];
  const s = showSummary(show, snaps, Date.parse('2027-01-01T13:00:00Z'));
  assert.equal(s.listings, 62);
  assert.equal(s.goneTotal, 4);
  assert.equal(s.addedTotal, 2);
  assert.equal(s.lowDeltaCents, -100);
});

test('showSummary: single check has null deltas; no snapshots all null', () => {
  const show = sh(1, { startsAt: '2027-01-11T20:00:00Z' });
  const one = showSummary(show, [{ quantity: 2, status: 'ok', takenAt: '2027-01-01T12:00:00Z', listings: [L(1, 100)] }], Date.parse('2027-01-01T13:00:00Z'));
  assert.equal(one.lowDeltaCents, null);
  assert.equal(one.medianDeltaCents, null);
  assert.equal(one.goneTotal, 0);
  assert.equal(one.layout, 'listings');
  const none = showSummary(show, [], Date.parse('2027-01-01T13:00:00Z'));
  assert.equal(none.lastTakenAt, null);
  assert.equal(none.lowCents, null);
  assert.equal(none.listings, 0);
});

test('latestRows uses latest snapshot of matching quantity; empty -> no rows', () => {
  const snaps = [
    { quantity: 2, status: 'ok', listings: [{ section: '1', zone: 'Lower', row: 'A', priceCents: 5 }] },
    { quantity: 4, status: 'ok', listings: [] },
  ];
  assert.equal(latestRows(snaps, 2).rows.length, 1);
  assert.equal(latestRows([...snaps, { quantity: 2, status: 'empty', listings: [] }], 2).rows.length, 0);
  assert.equal(latestRows(snaps, 3).snap, null);
});

test('compareLabel: short date and seat type, artist name only when asked', () => {
  const line = { name: 'Sample Band', date: '2026-12-31', zone: 'Lower', baselineFrom: 'first' };
  assert.equal(compareLabel(line), 'Dec 31 · Lower');
  assert.equal(compareLabel(line, { withName: true }), 'Sample Band Dec 31 · Lower');
});

test('compareDash: one pattern per seat type, solid for All seats', () => {
  assert.deepEqual(compareDash({ zone: 'All seats' }), []);
  assert.notDeepEqual(compareDash({ zone: 'Floor GA' }), compareDash({ zone: 'Floor seated' }));
  assert.equal(new Set(SEAT_TYPES.map((z) => JSON.stringify(compareDash({ zone: z })))).size, SEAT_TYPES.length);
});

test('compareShowOn: upcoming shows on and finished off until picked', () => {
  assert.equal(compareShowOn({ id: 1, status: 'active' }, {}), true);
  assert.equal(compareShowOn({ id: 2, status: 'paused' }, undefined), true);
  assert.equal(compareShowOn({ id: 3, status: 'finished' }, {}), false);
  assert.equal(compareShowOn({ id: 3, status: 'finished' }, { 3: true }), true);
  assert.equal(compareShowOn({ id: 1, status: 'active' }, { 1: false }), false);
});

// ---- Show page models (fixtures run through scrapePage + normalizeListing) ----
function scrapeFixture(file, url) {
  const dom = new JSDOM(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'), { url, runScripts: 'outside-only' });
  return dom.window.eval(`(${scrapePage.toString()})()`);
}
const arena = scrapeFixture('seated-arena.html', 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2');
const arenaListings = () => arena.items.map(normalizeListing);
const ga = scrapeFixture('general-admission.html', 'https://www.stubhub.com/test-pattern-denver-tickets/event/999?quantity=2');
const gaListings = () => ga.items.map(normalizeListing);
const arenaShow = sh(1, { venue: 'Example Arena', startsAt: '2027-01-10T00:30:00Z' });
const snapAt = (takenAt, listings, layout = 'listings') => ({ quantity: 2, status: listings.length ? 'ok' : 'empty', takenAt, layout, listings });
const rowOf = (m, level) => m.rows.find((r) => r.level === level);
const cellOf = (m, level, view) => rowOf(m, level)?.cells.find((c) => c.view === view);

test('gridModel on the Sample Band fixture: rows, views, 113 beside/behind, no comparison', () => {
  const m = gridModel(arenaShow, [snapAt('2026-12-06T18:00:00Z', arenaListings())], arena.seatMap, undefined);
  assert.equal(m.hasViews, true);
  assert.deepEqual(m.rows.map((r) => r.level), ['Floor', 'Lower', 'Middle', 'Upper', 'Other']);
  assert.deepEqual(rowOf(m, 'Lower').cells.map((c) => c.view), SEATED_VIEWS);
  const behind = cellOf(m, 'Lower', 'Beside/behind stage');
  assert.ok(behind.cell.sections.includes('113'));
  assert.equal(behind.cell.count, 5);
  assert.deepEqual(rowOf(m, 'Floor').cells.map((c) => c.view), ['Front', 'Middle', 'Back', 'Not on map']);
  assert.deepEqual(rowOf(m, 'Other').cells.map((c) => c.view), ['All']);
  assert.equal(rowOf(m, 'Other').cells[0].cell.count, 2);
  for (const r of m.rows) for (const c of r.cells) { assert.equal(c.tone, 'none'); assert.equal(c.delta, null); }
  assert.equal(cellOf(m, 'Floor', 'Front').thin, true);
  assert.equal(cellOf(m, 'Lower', 'Side, far').thin, false);
  const empty = cellOf(m, 'Upper', 'Side, far');
  assert.equal(empty.cell, null);
  assert.equal(empty.thin, false);
  assert.equal(m.flagged, 18);
  assert.equal(cellOf(m, 'Lower', 'Side, far').key, 'Lower|Side, far');
});

test('gridModel: placeholder-only group has null prices and is flagged', () => {
  const ls = arenaListings().map((l) => (l.section === '315' ? { ...l, seats: '9001 - 9002' } : l));
  const m = gridModel(arenaShow, [snapAt('2026-12-06T18:00:00Z', ls)], arena.seatMap, undefined);
  const c = cellOf(m, 'Upper', 'Side, near').cell;
  assert.equal(c.count, 1);
  assert.equal(c.flagged, 1);
  assert.equal(c.lowCents, null);
  assert.equal(c.medianCents, null);
  assert.equal(m.flagged, 19);
});

test('gridModel: stage null -> one All cell per level, hasViews false', () => {
  const m = gridModel(arenaShow, [snapAt('2026-12-06T18:00:00Z', arenaListings())], { ...arena.seatMap, stage: null }, undefined);
  assert.equal(m.hasViews, false);
  for (const r of m.rows) assert.deepEqual(r.cells.map((c) => c.view), ['All']);
  assert.equal(rowOf(m, 'Lower').cells[0].cell.count, 22);
  const none = gridModel(arenaShow, [snapAt('2026-12-06T18:00:00Z', arenaListings())], null, undefined);
  assert.equal(none.hasViews, false);
});

test('gridModel: Floor drops Not on map when empty; seated Not on map trails; overrides apply', () => {
  const base = arenaListings().filter((l) => l.section !== 'Pit General Admission');
  const extra = { ...base[0], listingId: 'x1', section: '199', seats: '1 - 2', priceCents: 12345 };
  const m = gridModel(arenaShow, [snapAt('2026-12-06T18:00:00Z', [...base, extra])], arena.seatMap,
    { 113: { level: 'Upper', view: 'Facing stage' } });
  assert.deepEqual(rowOf(m, 'Floor').cells.map((c) => c.view), ['Front', 'Middle', 'Back']);
  assert.deepEqual(rowOf(m, 'Lower').cells.map((c) => c.view), [...SEATED_VIEWS, 'Not on map']);
  assert.equal(cellOf(m, 'Lower', 'Not on map').cell.lowCents, 12345);
  assert.deepEqual(rowOf(m, 'Middle').cells.map((c) => c.view), SEATED_VIEWS);
  assert.equal(cellOf(m, 'Lower', 'Beside/behind stage').cell.count, 4);
  assert.deepEqual(cellOf(m, 'Upper', 'Facing stage').cell.sections, ['113']);
});

test('gridModel: tone from median change vs comparison check at the same quantity', () => {
  const prev = arenaListings();
  const curr = prev.map((l) => {
    if (l.section === '113' || l.section === '110' || l.section === '111' || l.section === '112') return { ...l, priceCents: Math.round(l.priceCents * 0.8) };
    if (['206', '203'].includes(l.section)) return { ...l, priceCents: Math.round(l.priceCents * 1.2) };
    return l;
  });
  const snaps = [snapAt('2026-12-04T18:00:00Z', prev), { ...snapAt('2026-12-05T18:00:00Z', []), quantity: 4 }, snapAt('2026-12-06T18:00:00Z', curr)];
  const m = gridModel(arenaShow, snaps, arena.seatMap, undefined);
  const down = cellOf(m, 'Lower', 'Beside/behind stage');
  assert.equal(down.tone, 'down');
  assert.ok(down.delta.medianDeltaCents < 0);
  assert.equal(cellOf(m, 'Middle', 'Facing stage').tone, 'up');
  assert.equal(cellOf(m, 'Lower', 'Side, far').tone, 'flat');
  assert.equal(cellOf(m, 'Lower', 'Side, far').delta.medianDeltaCents, 0);
  assert.equal(cellOf(m, 'Upper', 'Side, far').tone, 'none');
});

test('gridModel: no snapshots -> no rows; empty latest -> no rows', () => {
  assert.deepEqual(gridModel(arenaShow, [], arena.seatMap, undefined).rows, []);
  assert.deepEqual(gridModel(arenaShow, [snapAt('2026-12-06T18:00:00Z', [])], arena.seatMap, undefined).rows, []);
});

test('tierModel on the GA capture', () => {
  const show = sh(2, { venue: 'Demo Ballroom', startsAt: '2027-08-22T02:00:00Z' });
  const rows = tierModel(show, [snapAt('2026-12-06T18:00:00Z', gaListings(), 'tiers')]);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.area), ['Left Accessible', 'General Admission 1', 'East Balcony', 'West Balcony', 'Right Accessible']);
  const by = Object.fromEntries(rows.map((r) => [r.area, r]));
  assert.equal(by['Right Accessible'].soldOut, true);
  assert.equal(by['Right Accessible'].lowCents, null);
  assert.equal(by['East Balcony'].ticketsLeft, 2);
  assert.equal(by['East Balcony'].lowCents, 31500);
  assert.equal(by['General Admission 1'].ticketsLeft, null);
  assert.ok(rows.every((r) => r.tone === 'none' && r.lowDeltaCents === null));
  assert.equal(new Set(rows.map((r) => r.key)).size, 5);
});

test('tierModel: change since comparison check', () => {
  const show = sh(2, { venue: 'Demo Ballroom', startsAt: '2027-08-22T02:00:00Z' });
  const prev = gaListings();
  const curr = prev.map((l) => (l.section === 'East Balcony' ? { ...l, priceCents: 30000 } : l.section === 'West Balcony' ? { ...l, priceCents: 40000 } : l));
  const rows = tierModel(show, [snapAt('2026-12-05T18:00:00Z', prev, 'tiers'), snapAt('2026-12-06T18:00:00Z', curr, 'tiers')]);
  const by = Object.fromEntries(rows.map((r) => [r.area, r]));
  assert.equal(by['East Balcony'].lowDeltaCents, -1500);
  assert.equal(by['East Balcony'].tone, 'down');
  assert.equal(by['West Balcony'].tone, 'up');
  assert.equal(by['Left Accessible'].tone, 'flat');
  assert.equal(by['Right Accessible'].tone, 'none');
});

test('moveTargets lists every valid level/view combo', () => {
  const t = moveTargets();
  assert.equal(t.length, 3 + 3 * 4 + 2);
  assert.deepEqual(t[0], { level: 'Floor', view: 'Front' });
  assert.ok(!t.some((x) => x.view === 'Not on map'));
  assert.deepEqual(t.slice(-2), [{ level: 'Balcony', view: 'All' }, { level: 'Other', view: 'All' }]);
});

test('sectionRows: per-section stats in a group with median change', () => {
  const prev = [L(1, 100, { section: '113' }), L(2, 300, { section: '113' }), L(3, 500, { section: '110' })];
  const curr = [L(1, 100, { section: '113' }), L(4, 500, { section: '113' }), L(5, 900, { section: '110', seats: '9001' }), L(6, 50, { section: '9' })];
  const rows = sectionRows(curr, prev, ['113', '110']);
  assert.deepEqual(rows.map((r) => r.section), ['110', '113']);
  assert.deepEqual(rows[1], { section: '113', count: 2, lowCents: 100, medianCents: 300, medianDeltaCents: 100, flagged: 0 });
  assert.equal(rows[0].medianCents, null);
  assert.equal(rows[0].medianDeltaCents, null);
  assert.equal(rows[0].flagged, 1);
});

test('an empty latest check shows no gone/new and no deltas (final review 6)', () => {
  const show = { id: 1, quantity: 2, startsAt: new Date(Date.now() + 5 * 86400000).toISOString() };
  const li = (id, c) => ({ listingId: id, section: '101', seats: '1-2', ticketCount: 2, priceCents: c });
  const day = 86400000;
  const snaps = [
    { quantity: 2, takenAt: new Date(Date.now() - 2 * day).toISOString(), listings: [li('a', 10000), li('b', 20000)] },
    { quantity: 2, takenAt: new Date().toISOString(), status: 'empty', listings: [] },
  ];
  const s = showSummary(show, snaps);
  assert.equal(s.goneTotal, 0);
  assert.equal(s.addedTotal, 0);
  assert.equal(s.lowDeltaCents, null);
  const g = gridModel(show, snaps, null);
  assert.deepEqual(g.rows, []);
});

test('checkedStatus: green today, yellow yesterday, red older, by calendar day', () => {
  const now = new Date(2026, 11, 7, 9, 30); // Dec 7, 9:30 AM local
  const active = { status: 'active' };
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString();

  const today = checkedStatus(active, at(7, 7, 3), now);
  assert.equal(today.tone, 'today');
  assert.match(today.text, /^Checked today, 7:03\sAM$/);

  const lateLastNight = checkedStatus(active, at(6, 23, 15), now); // 10 hours ago, but yesterday
  assert.equal(lateLastNight.tone, 'yesterday');
  assert.match(lateLastNight.text, /^Checked yesterday, 11:15\sPM$/);

  const old = checkedStatus(active, at(4, 15, 48), now);
  assert.equal(old.tone, 'stale');
  assert.match(old.text, /^Checked Dec 4, 3:48\sPM · 3 days ago$/);

  assert.deepEqual(checkedStatus(active, null, now), { tone: 'never', text: 'Not checked yet' });
  // Paused and finished shows aren't expected to be checked: no color.
  assert.equal(checkedStatus({ status: 'paused' }, at(4, 15), now).tone, 'off');
  assert.equal(checkedStatus({ status: 'finished' }, at(7, 8), now).tone, 'off');
  assert.equal(checkedStatus({ status: 'finished' }, null, now).tone, 'off');
});

test('timeUnit: hours when every point is at most 2 days out', () => {
  assert.equal(timeUnit([1.5, 0.2]), 'hours');
  assert.equal(timeUnit([2, 0]), 'hours');
  assert.equal(timeUnit([2.01, 0]), 'days');
  assert.equal(timeUnit([]), 'days');
});

test('timeOutLabel: days far out, hours and minutes in the last day', () => {
  assert.equal(timeOutLabel(3.43), '3.4 days out');
  assert.equal(timeOutLabel(5.2 / 24), '5 h out');
  assert.equal(timeOutLabel(0.75 / 24), '45 min out');
  assert.equal(timeOutLabel(-0.1), 'started');
});
