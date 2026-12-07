process.env.TZ = 'America/Denver';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { scrapePage } from '../extension/lib/scrape.js';
import {
  cityFromVenueLine, venueNameFromLine, dateParts, detectShow, venueCorrection, moveVenueOverrides, buildStartsAt, withQuantity, eventLink,
  formatCents, formatDelta, buildCapture, buildRows, isCaptureStale, checkResult,
} from '../extension/lib/capture.js';
import { LEVELS } from '../extension/lib/groups.js';
import { shouldCatchUp, reminderNotification } from '../extension/lib/reminder.js';

const html = readFileSync(new URL('./fixtures/seated-arena.html', import.meta.url), 'utf8');
const URL_ = 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2';
function scrape(url = URL_) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  return dom.window.eval(`(${scrapePage.toString()})()`);
}
const show = { id: 1, venue: 'Example Arena', quantity: 2 };
const gaHtml = readFileSync(new URL('./fixtures/general-admission.html', import.meta.url), 'utf8');
function gaScrape() {
  const dom = new JSDOM(gaHtml, { url: 'https://www.stubhub.com/test-pattern-denver-tickets/event/999?quantity=2', runScripts: 'outside-only' });
  return dom.window.eval(`(${scrapePage.toString()})()`);
}

test('venue line parsing', () => {
  const l = 'Example Arena, New York, New York, USA';
  assert.equal(cityFromVenueLine(l), 'New York');
  assert.equal(venueNameFromLine(l), 'Example Arena');
  assert.equal(cityFromVenueLine('Just A Venue'), '');
  assert.equal(cityFromVenueLine(''), '');
});

test('dateParts: JSON-LD first, header fallback, null year when unknown', () => {
  assert.deepEqual(dateParts({ jsonLdEvent: { startDate: '2027-01-09T19:30:00' } }),
    { year: 2027, month: 1, day: 9, hour: 19, minute: 30 });
  assert.deepEqual(dateParts({ jsonLdEvent: null, header: { dateText: 'Sat, Jan 9 • 7:30 PM' }, url: URL_ }),
    { year: 2027, month: 1, day: 9, hour: 19, minute: 30 });
  assert.equal(dateParts({ jsonLdEvent: null, header: { dateText: 'Sat, Jan 9 • 7:30 PM' }, url: 'https://x/event/1' }).year, null);
  assert.equal(dateParts({ jsonLdEvent: null, header: { dateText: '' }, url: URL_ }), null);
});

test('buildStartsAt validates', () => {
  const p = { year: 2027, month: 1, day: 9, hour: 19, minute: 30 };
  assert.equal(buildStartsAt(p, 'America/New_York'), '2027-01-09T19:30:00-05:00');
  assert.equal(buildStartsAt({ ...p, day: 31, month: 2 }, 'America/New_York'), null);
  assert.equal(buildStartsAt({ ...p, year: null }, 'America/New_York'), null);
  assert.equal(buildStartsAt({ ...p, hour: 24 }, 'America/New_York'), null);
  assert.equal(buildStartsAt(p, 'Not/AZone'), null);
  assert.equal(buildStartsAt(null, 'America/New_York'), null);
});

test('withQuantity replaces any existing param', () => {
  assert.equal(withQuantity('https://www.stubhub.com/e/event/1?quantity=2&x=1', 4), 'https://www.stubhub.com/e/event/1?quantity=4&x=1');
  assert.equal(withQuantity('https://www.stubhub.com/e/event/1', 3), 'https://www.stubhub.com/e/event/1?quantity=3');
});

test('formatting', () => {
  assert.equal(formatCents(74561), '$745.61');
  assert.equal(formatCents(123456789), '$1,234,567.89');
  assert.equal(formatDelta(null), 'new');
  assert.equal(formatDelta(0), 'no change');
  assert.equal(formatDelta(1250), '+$12.50');
  assert.equal(formatDelta(-500), '−$5.00');
});

test('detectShow on the Sample Band fixture', () => {
  const d = detectShow(scrape(), '900296317');
  assert.equal(d.name, 'Sample Band');
  assert.equal(d.venue, 'Example Arena');
  assert.equal(d.city, 'New York');
  assert.equal(d.suggestedTimeZone, 'America/New_York');
  assert.equal(d.quantity, 2);
  assert.deepEqual(d.dateParts, { year: 2027, month: 1, day: 9, hour: 19, minute: 30 });
});

test('buildCapture: quantity and quantity-mismatch notice', () => {
  const s = scrape();
  const cap = buildCapture({ show, scrape: s, settings: {} });
  assert.equal(cap.listings.length, s.items.length);
  assert.ok(cap.listings.every((l) => typeof l.zone === 'string' && l.priceCents > 0));
  assert.equal(cap.quantity, 2);
  assert.equal(cap.layout, 'listings');
  assert.ok(cap.rawHtml);
  const diff = buildCapture({ show: { ...show, quantity: 4 }, scrape: s, settings: {} });
  assert.deepEqual(diff.notices, ['This page shows prices for 2 tickets; this show tracks 4']);
});

test('arena scrape: zone is a level, no seat-map notice', () => {
  const cap = buildCapture({ show, scrape: scrape(), settings: {} });
  assert.deepEqual(cap.notices, []);
  assert.ok(cap.seatMap && cap.seatMap.stage);
  const l113 = cap.listings.find((l) => l.section === '113');
  if (l113) assert.equal(l113.zone, 'Lower');
  assert.ok(cap.listings.every((l) => LEVELS.includes(l.zone)));
  const fake = { ...scrape(), items: [{ ...scrape().items[0], section: 'PIT' }, { ...scrape().items[0], section: 'Floor 2' }] };
  assert.deepEqual(buildCapture({ show, scrape: fake, settings: {} }).listings.map((l) => l.zone), ['Floor', 'Floor']);
});

test('groupOverrides for the venue override the level', () => {
  const s = scrape();
  const sec = s.items[0].section;
  const cap = buildCapture({ show, scrape: s, settings: { groupOverrides: { 'Example Arena': { [sec]: { level: 'Balcony', view: 'All' } } } } });
  assert.equal(cap.listings.find((l) => l.section === sec).zone, 'Balcony');
});

test('missing map notice, even with a borrowed map', () => {
  const s = { ...scrape(), seatMap: null };
  const note = "Couldn't read the seat map — grouping by level only";
  assert.deepEqual(buildCapture({ show, scrape: s, settings: {} }).notices, [note]);
  assert.equal(buildCapture({ show, scrape: s, settings: {} }).seatMap, null);
  const borrowed = scrape().seatMap;
  const cap = buildCapture({ show, scrape: s, settings: {}, borrowedSeatMap: borrowed });
  assert.deepEqual(cap.notices, [note]);
  assert.equal(cap.seatMap, null);
  const noStage = { ...scrape(), seatMap: { stage: null, sections: scrape().seatMap.sections } };
  assert.deepEqual(buildCapture({ show, scrape: noStage, settings: {} }).notices, [note]);
});

test('GA scrape: tiers capture', () => {
  const cap = buildCapture({ show: { id: 2, venue: 'Demo Ballroom', quantity: 2 }, scrape: gaScrape(), settings: {} });
  assert.equal(cap.layout, 'tiers');
  assert.equal(cap.listings.length, 5);
  assert.deepEqual(cap.notices, []);
  assert.equal(cap.listings.find((l) => l.section === 'East Balcony').ticketCount, 2);
  assert.equal(cap.listings.find((l) => l.section === 'East Balcony').zone, 'Balcony');
  const none = buildCapture({ show, scrape: { ...gaScrape(), items: [], tierCount: 0 }, settings: {} });
  assert.ok(none.notices.includes('No listings found — the page may have changed'));
});

test('detectShow GA: venue and city from JSON-LD', () => {
  const d = detectShow(gaScrape(), '900554297');
  assert.equal(d.venue, 'Demo Ballroom');
  assert.equal(d.city, 'Denver');
  assert.equal(d.name, 'Test Pattern & The Demo Tapes');
});

test('header fallback ignores a price line (how GA shows got venue "USD")', () => {
  assert.equal(venueNameFromLine('From $185 USD'), '');
  assert.equal(venueNameFromLine('USD'), '');
  assert.equal(cityFromVenueLine('$262, USD'), '');
  assert.equal(venueNameFromLine('Example Arena, New York, New York, USA'), 'Example Arena');
  const noLd = { ...gaScrape(), jsonLdEvent: null, header: { ...gaScrape().header, venueLine: 'From $185 USD' } };
  assert.equal(detectShow(noLd, '1').venue, '');
});

test('venueCorrection: a price check fixes a stored venue from the page\'s JSON-LD', () => {
  const ga = gaScrape();
  assert.deepEqual(venueCorrection({ venue: 'USD', city: '' }, ga), { venue: 'Demo Ballroom', city: 'Denver' });
  assert.deepEqual(venueCorrection({ venue: 'USD', city: 'Denver' }, ga), { venue: 'Demo Ballroom' });
  assert.equal(venueCorrection({ venue: 'Demo Ballroom', city: 'Denver' }, ga), null);
  // Without JSON-LD the stored venue is kept: the header line is not trusted enough to overwrite it.
  assert.equal(venueCorrection({ venue: 'USD', city: '' }, { ...ga, jsonLdEvent: null }), null);
  assert.equal(venueCorrection({ venue: 'USD', city: '' }, { ...ga, jsonLdEvent: { name: 'X' } }), null);
});

test('moveVenueOverrides: Move-to fixes follow a renamed venue', () => {
  const o = { USD: { 'Pit': { level: 'Floor', view: 'All' } }, Arena: { '113': { level: 'Lower', view: 'Side, near' } } };
  assert.deepEqual(moveVenueOverrides(o, 'USD', 'Demo Ballroom'), { Arena: o.Arena, 'Demo Ballroom': o.USD });
  assert.equal(moveVenueOverrides(o, 'Nowhere', 'Demo Ballroom'), null, 'nothing to move');
  assert.equal(moveVenueOverrides({ ...o, 'Demo Ballroom': {} }, 'USD', 'Demo Ballroom'), null, 'never overwrites the new venue\'s own fixes');
  assert.equal(moveVenueOverrides(undefined, 'USD', 'X'), null);
});

test('buildCapture: empty and skipped notices', () => {
  const base = { items: [], skipped: 0, cardCount: 0, quantity: null, listingHtml: '' };
  assert.deepEqual(buildCapture({ show, scrape: base, settings: {} }).notices,
    ['No listings found — the page may have changed', "This page didn't say how many tickets; assumed 2"]);
  const sk = buildCapture({ show, scrape: { ...scrape(), skipped: 3 }, settings: {} });
  assert.deepEqual(sk.notices, ["3 listings couldn't be read"]);
  assert.deepEqual(buildCapture({ show, scrape: { ...scrape(), skipped: 1 }, settings: {} }).notices, ["1 listing couldn't be read"]);
  assert.equal(buildCapture({ show, scrape: base, settings: {} }).quantity, 2);
});

test('buildCapture: partial load and missing quantity notices', () => {
  const s = scrape();
  assert.deepEqual(buildCapture({ show, scrape: s, settings: {}, complete: true }).notices, []);
  assert.deepEqual(buildCapture({ show, scrape: s, settings: {}, complete: false }).notices,
    ['Stopped before all listings loaded — try again']);
  const noQty = buildCapture({ show: { ...show, quantity: 4 }, scrape: { ...s, quantity: null }, settings: {} });
  assert.equal(noQty.quantity, 4);
  assert.deepEqual(noQty.notices, ["This page didn't say how many tickets; assumed 4"]);
});

test('buildRows compares with previous', () => {
  const mk = (p) => ({ status: 'ok', listings: [{ zone: 'Lower', priceCents: p }, { zone: 'Lower', priceCents: p + 500 }] });
  assert.deepEqual(buildRows(mk(10000), mk(11000)).map((r) => [r.zone, r.cheapest, r.change]), [['Lower', '$110.00', '+$10.00']]);
  assert.equal(buildRows(null, mk(10000))[0].change, 'new');
  assert.deepEqual(buildRows(mk(10000), { status: 'empty', listings: [] }), []);
});

test('checkResult: fresh save vs a deduped one', () => {
  const mk = (p, extra = {}) => ({ status: 'ok', quantity: 2, takenAt: 'T', listingCount: 2, listings: [{ zone: 'Lower', priceCents: p }, { zone: 'Lower', priceCents: p + 500 }], ...extra });
  const cap = { quantity: 2, listings: [], notices: ['n1'] };
  const fresh = checkResult({ cap, snap: mk(11000), previous: mk(10000) });
  assert.deepEqual(fresh.rows.map((r) => r.change), ['+$10.00']);
  assert.deepEqual(fresh.notices, ['n1']);
  assert.equal(fresh.listingCount, 2);
  assert.equal(fresh.takenAt, 'T');
  // deduped: the shown snapshot is the existing one, compared with the check before it
  const dup = checkResult({ cap, snap: mk(11000, { deduped: true, takenAt: 'OLD' }), previous: mk(9000) });
  assert.deepEqual(dup.rows.map((r) => r.change), ['+$20.00']);
  assert.deepEqual(dup.notices, ['Already saved a check under a minute ago']);
  assert.equal(dup.takenAt, 'OLD');
  assert.equal(checkResult({ cap, snap: mk(1, { deduped: true }), previous: null }).rows[0].change, 'new');
});

test('checkResult: tiers rows per area in page order, sold out', () => {
  const area = (section, priceCents, soldOut = false) => ({ section, priceCents: soldOut ? null : priceCents, soldOut, zone: 'Other' });
  const mk = (a, b, c) => ({ status: 'ok', layout: 'tiers', quantity: 2, takenAt: 'T', listingCount: 3, listings: [area('GA', a), area('East Balcony', b), area('Right', c, c == null)] });
  const cap = { quantity: 2, layout: 'tiers', listings: [], notices: [] };
  const r = checkResult({ cap, snap: mk(20000, 30000, null), previous: mk(21000, 30000, 5000) });
  assert.equal(r.layout, 'tiers');
  assert.deepEqual(r.rows.map((x) => [x.zone, x.cheapest, x.change, x.soldOut]),
    [['GA', '$200.00', '−$10.00', false], ['East Balcony', '$300.00', 'no change', false], ['Right', 'Sold out', '—', true]]);
  assert.equal(checkResult({ cap, snap: mk(1, 1, 1), previous: null }).rows[0].change, 'new');
  // old snapshots have no layout
  assert.equal(checkResult({ cap: { notices: [] }, snap: { status: 'ok', quantity: 2, takenAt: 'T', listings: [{ zone: 'Lower', priceCents: 1 }] }, previous: null }).layout, 'listings');
});

test('shouldCatchUp', () => {
  const now = new Date(2026, 11, 6, 10, 0);
  const s = { reminderOn: true, reminderTime: '09:00', lastReminderDate: '2026-12-05' };
  assert.equal(shouldCatchUp(s, now), true);
  assert.equal(shouldCatchUp({ ...s, lastReminderDate: '2026-12-06' }, now), false);
  assert.equal(shouldCatchUp({ ...s, reminderTime: '11:00' }, now), false);
  assert.equal(shouldCatchUp({ ...s, reminderOn: false }, now), false);
  assert.equal(shouldCatchUp({ ...s, lastReminderDate: undefined }, now), true);
});

test('reminderNotification', () => {
  const n = reminderNotification([{ name: 'Sample Band' }, { name: 'Sample Band' }, { name: 'Opener' }]);
  assert.equal(n.title, 'Price check: Sample Band, Opener');
  assert.match(n.message, /all 3 shows/);
  assert.match(reminderNotification([{ name: 'A' }]).message, /open it/);
  // Stays on screen until clicked or dismissed, so a reminder isn't lost in a few-second banner.
  assert.equal(n.requireInteraction, true);
  assert.equal(n.type, 'basic');
  assert.equal(n.iconUrl, 'icons/icon128.png');
});

test('isCaptureStale', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const run = (iso) => ({ state: 'running', startedAt: iso });
  assert.equal(isCaptureStale(run('2026-12-06T11:58:00Z'), now), false);
  assert.equal(isCaptureStale(run('2026-12-06T11:54:00Z'), now), true);
  assert.equal(isCaptureStale({ state: 'running' }, now), true);
  assert.equal(isCaptureStale({ state: 'done', startedAt: '2020-01-01T00:00:00Z' }, now), false);
  assert.equal(isCaptureStale(undefined, now), false);
});

test('shouldSaveSeatMap keeps a stored map with a stage over a stageless one (final review 2)', async () => {
  const { shouldSaveSeatMap } = await import('../extension/lib/capture.js');
  const staged = { stage: { x: 1, y: 2 }, sections: { 101: [0, 0] } };
  const stageless = { stage: null, sections: { 101: [0, 0] } };
  assert.equal(shouldSaveSeatMap(null, null), false);
  assert.equal(shouldSaveSeatMap(undefined, stageless), true);
  assert.equal(shouldSaveSeatMap(null, staged), true);
  assert.equal(shouldSaveSeatMap(staged, stageless), false);
  assert.equal(shouldSaveSeatMap(staged, staged), true);
  assert.equal(shouldSaveSeatMap(stageless, stageless), true);
});

test('eventLink: StubHub URL with the show quantity, or null', () => {
  assert.equal(eventLink({ url: 'https://www.stubhub.com/arena/event/900296317', quantity: 2 }), 'https://www.stubhub.com/arena/event/900296317?quantity=2');
  assert.equal(eventLink({ url: 'https://www.stubhub.com/e/event/1?quantity=4', quantity: 2 }), 'https://www.stubhub.com/e/event/1?quantity=2');
  assert.equal(eventLink({ url: 'u', quantity: 2 }), null);
  assert.equal(eventLink({ url: 'javascript:alert(1)', quantity: 2 }), null);
  assert.equal(eventLink({ url: 'https://evil.example/stubhub.com', quantity: 2 }), null);
  assert.equal(eventLink(null), null);
});
