import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { scrapePage } from '../extension/lib/scrape.js';
import {
  LEVELS, SEATED_VIEWS, FLOOR_VIEWS, prepareMap, levelForName, matchLabel,
  groupFor, groupKey, mapForShow, SEAT_TYPES, seatTypesFor,
} from '../extension/lib/groups.js';

const html = readFileSync(new URL('./fixtures/seated-arena.html', import.meta.url), 'utf8');
const URL_ = 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2';

function fixtureMap() {
  const dom = new JSDOM(html, { url: URL_ });
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  try { return scrapePage().seatMap; } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
}

const msg = prepareMap(fixtureMap());

test('constants', () => {
  assert.deepEqual(LEVELS, ['Floor', 'Lower', 'Middle', 'Upper', 'Balcony', 'Other']);
  assert.deepEqual(SEATED_VIEWS, ['Beside/behind stage', 'Side, near', 'Side, far', 'Facing stage']);
  assert.deepEqual(FLOOR_VIEWS, ['Front', 'Middle', 'Back', 'Not on map']);
  assert.equal(groupKey({ level: 'Lower', view: 'Side, far' }), 'Lower|Side, far');
});

test('Arena acceptance', () => {
  const views = {
    'Facing stage': ['101', '103', '105', '203', '206'],
    'Side, far': ['106', '107', '108', '116', '117', '118', '209', '211', '223', '224', '227'],
    'Side, near': ['109', '114', '115', '212', '213', '222', '315'],
    'Beside/behind stage': ['110', '111', '112', '113', '220', '319', '321', '413', '416', '419'],
  };
  const level = (s) => (s[0] === '1' ? 'Lower' : s[0] === '2' ? 'Middle' : 'Upper');
  for (const [view, secs] of Object.entries(views)) {
    for (const s of secs) assert.deepEqual(groupFor(s, msg), { level: level(s), view }, s);
  }
  assert.deepEqual(groupFor('FLOOR', msg), { level: 'Floor', view: 'Front' });
  for (const s of ['A', 'B', 'C']) assert.deepEqual(groupFor(s, msg), { level: 'Floor', view: 'Middle' }, s);
  for (const s of ['1', '2', '3']) assert.deepEqual(groupFor(s, msg), { level: 'Floor', view: 'Back' }, s);
});

test('unmatched floor name', () => {
  assert.deepEqual(groupFor('Pit General Admission', msg), { level: 'Floor', view: 'Not on map' });
  assert.deepEqual(groupFor('General Admission 1', msg), { level: 'Floor', view: 'Not on map' });
  assert.deepEqual(groupFor('MC66', msg), { level: 'Other', view: 'Not on map' });
});

test('no map: view All', () => {
  assert.deepEqual(groupFor('113', null), { level: 'Lower', view: 'All' });
});

test('no stage', () => {
  const p = prepareMap({ stage: null, sections: { '101': [0, 10], '102': [10, 0], '103': [0, -10], '104': [-10, 0] } });
  assert.deepEqual(groupFor('101', p), { level: 'Lower', view: 'All' });
  assert.deepEqual(groupFor('101', prepareMap({ stage: null, sections: msg.sections })), { level: 'Lower', view: 'All' });
});

test('no 1xx labels', () => {
  const p = prepareMap({ stage: { x: 0, y: 0 }, sections: { A: [10, 10], B: [-10, 10], 'Balcony L': [0, 40] } });
  assert.equal(groupFor('A', p).level, 'Other');
  assert.equal(groupFor('Balcony L', p).level, 'Balcony');
  assert.ok(groupFor('B', p).view);
});

test('stage on another side', () => {
  const sections = {};
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * 2 * Math.PI;
    sections[String(101 + i)] = [100 * Math.cos(a), 100 * Math.sin(a)];
  }
  // stage at the top (y = -100 is "up" in screen coords): section 109 is at angle 270deg = (0,-100)
  const p = prepareMap({ stage: { x: 0, y: -60 }, sections });
  assert.equal(groupFor('103', p).view, 'Facing stage'); // (0,100), opposite the stage
  assert.equal(groupFor('110', p).view, 'Beside/behind stage'); // next to the stage
});

test('overrides win', () => {
  const o = { '113': { level: 'Lower', view: 'Side, near' } };
  assert.deepEqual(groupFor('113', msg, o), { level: 'Lower', view: 'Side, near' });
});

test('levelForName', () => {
  assert.equal(levelForName('General Admission 1'), 'Floor');
  assert.equal(levelForName('East Balcony'), 'Balcony');
  assert.equal(levelForName('Left Accessible'), 'Other');
  assert.equal(levelForName('204LWC'), 'Middle');
  assert.equal(levelForName('113'), 'Lower');
  assert.equal(levelForName('415'), 'Upper');
});

test('matchLabel', () => {
  assert.equal(matchLabel('MC59', { M59: [0, 0], X1: [1, 1] }), 'M59');
  assert.equal(matchLabel('MC59', { M59: [0, 0], C59: [1, 1] }), null);
  assert.equal(matchLabel('113', { '113': [0, 0] }), '113');
  assert.equal(matchLabel('floor', { FLOOR: [0, 0] }), 'FLOOR');
  assert.equal(matchLabel('Pit General Admission', { PIT: [0, 0] }), 'PIT');
  assert.equal(matchLabel('Nope', { PIT: [0, 0] }), null);
});

test('mapForShow', () => {
  const m1 = { stage: null, sections: {} };
  const m2 = { stage: { x: 1, y: 1 }, sections: {} };
  const a = { id: 1, venue: 'Arena', seatMap: m1, seatMapAt: 5 };
  const b = { id: 2, venue: 'Arena', seatMap: m2, seatMapAt: 9 };
  const c = { id: 3, venue: 'Arena' };
  const d = { id: 4, venue: 'Other', seatMap: m1, seatMapAt: 99 };
  const all = [a, b, c, d];
  assert.deepEqual(mapForShow(a, all), { seatMap: m1, borrowedFrom: null });
  assert.deepEqual(mapForShow(c, all), { seatMap: m2, borrowedFrom: b });
  assert.deepEqual(mapForShow({ id: 5, venue: 'Nowhere' }, all), { seatMap: null, borrowedFrom: null });
});

test('levelForName uses whole words (final review 1)', () => {
  assert.equal(levelForName('Hospitality Suite'), 'Other');
  assert.equal(levelForName('Capital One Club'), 'Other');
  assert.equal(levelForName('Pit General Admission'), 'Floor');
  assert.equal(levelForName('PIT'), 'Floor');
  assert.equal(levelForName('Floor 2'), 'Floor');
  assert.equal(levelForName('General Admission'), 'Floor');
  assert.equal(levelForName('GA Standing'), 'Floor');
});

test('mapForShow does not borrow between shows with no venue (final review 5)', () => {
  const m = { sections: { 101: [0, 0] } };
  const a = { id: 1, venue: '', seatMap: m, seatMapAt: 1 };
  const b = { id: 2, venue: '' };
  const c = { id: 3 };
  const d = { id: 4, seatMap: m };
  assert.deepEqual(mapForShow(b, [a, b, c, d]), { seatMap: null, borrowedFrom: null });
  assert.deepEqual(mapForShow(c, [a, b, c, d]), { seatMap: null, borrowedFrom: null });
  assert.deepEqual(mapForShow(a, [a, b]), { seatMap: m, borrowedFrom: null }); // own map still used
});

test('matchLabel is memoized per prepared map and still works on raw sections (final review 7)', () => {
  assert.equal(matchLabel('1 0 1', { 101: [0, 0] }), '101');
  const sections = {};
  for (let i = 0; i < 400; i++) sections[`${100 + i}`] = [i, i];
  const p = prepareMap({ sections });
  const t0 = performance.now();
  for (let i = 0; i < 20000; i++) matchLabel('AB12x', p.sections);
  const ms = performance.now() - t0;
  assert.ok(ms < 100, `20000 lookups took ${Math.round(ms)}ms`);
});

test('seatTypesFor: every listing is in All seats; floor splits into GA and seated', () => {
  assert.deepEqual(seatTypesFor('Floor', 'Pit General Admission'), ['All seats', 'Floor GA']);
  assert.deepEqual(seatTypesFor('Floor', 'GA Floor'), ['All seats', 'Floor GA']);
  assert.deepEqual(seatTypesFor('Floor', 'PIT'), ['All seats', 'Floor GA']);
  assert.deepEqual(seatTypesFor('Floor', 'General Admission 1'), ['All seats', 'Floor GA']);
  assert.deepEqual(seatTypesFor('Floor', 'Standing Room'), ['All seats', 'Floor GA']);
  assert.deepEqual(seatTypesFor('Floor', '3'), ['All seats', 'Floor seated']);
  assert.deepEqual(seatTypesFor('Floor', 'FLOOR'), ['All seats', 'Floor GA']); // a bare "Floor" is standing room
  assert.deepEqual(seatTypesFor('Floor', 'Floor A'), ['All seats', 'Floor seated']);
  assert.deepEqual(seatTypesFor('Lower', '113'), ['All seats', 'Lower']);
  assert.deepEqual(seatTypesFor('Balcony', 'East Balcony'), ['All seats', 'Balcony']);
  assert.ok(SEAT_TYPES.includes('Floor GA') && SEAT_TYPES[0] === 'All seats');
});
