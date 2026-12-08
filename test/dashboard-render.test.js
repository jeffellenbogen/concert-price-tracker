import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as store from '../extension/lib/store.js';
import { scrapePage } from '../extension/lib/scrape.js';
import { normalizeListing } from '../extension/lib/parse.js';

function scrapeFixture(file, url) {
  const dom = new JSDOM(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'), { url, runScripts: 'outside-only' });
  return dom.window.eval(`(${scrapePage.toString()})()`);
}
const settle = () => new Promise((r) => setTimeout(r, 300));

const storageListeners = [];
const fireStorage = (changes, area) => storageListeners.forEach((fn) => fn(changes, area));

// Each test sets up its own environment (shared and created once), so either can run alone.
let envPromise;
function setupEnv() {
  envPromise ??= (async () => {
    store.setDatabaseName('render-smoke');
    const html = readFileSync(new URL('../extension/dashboard.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/g, '');
    const dom = new JSDOM(html, { url: 'http://localhost/dashboard.html' });
    const w = dom.window;
    class Chart { constructor(canvas, cfg) { this.destroyed = false; Chart.configs.push({ id: canvas && canvas.id, cfg }); } destroy() {} static getChart() { return undefined; } }
    Chart.configs = [];
    Chart.defaults = {};
    Object.assign(globalThis, { window: w, document: w.document, location: w.location, Chart, confirm: () => true });
    globalThis.chrome = {
      runtime: { getManifest: () => ({ version: '0.2.1' }), sendMessage: async () => {} },
      storage: { onChanged: { addListener: (fn) => storageListeners.push(fn) } },
    };
    w.Chart = Chart;
    return w;
  })();
  return envPromise;
}
let loaded;
async function loadDashboard() {
  loaded ??= (async () => {
    await import('../extension/dashboard.js');
    await settle();
  })();
  return loaded;
}

// Smoke test: load the charts page against seeded data and check the home view renders.
test('home page renders run groups, rows and finished section', async () => {
  const w = await setupEnv();
  const day = 86400000;
  const mk = async (name, venue, offsetDays, extra = {}) => {
    const { show } = await store.watchShow({ eventId: `${name}${offsetDays}`, url: `https://www.stubhub.com/x/event/${name.length}${offsetDays}`, name, venue, city: 'C', startsAt: new Date(Date.now() + offsetDays * day).toISOString() });
    if (extra.status) await store.updateShow(show.id, { status: extra.status });
    const L = (id, c) => ({ listingId: id, section: '101', zone: 'Lower', row: '1', seats: '1-2', ticketCount: 2, priceCents: c, tags: [] });
    await store.saveSnapshot({ showId: show.id, takenAt: new Date(Date.now() - 3 * day).toISOString(), quantity: 2, listings: [L('a', 10000), L('b', 20000)] });
    await store.saveSnapshot({ showId: show.id, takenAt: new Date().toISOString(), quantity: 2, listings: [L('b', 20000), L('c', 12000)] });
    return show;
  };
  await mk('Sample Band', 'Arena', 30);
  await mk('Sample Band', 'Arena', 32);
  await mk('Other', 'Fenway', 40);
  await mk('Old', 'Arena', -5, { status: 'finished' });

  const errors = [];
  const origErr = console.error;
  console.error = (...a) => errors.push(a);
  try {
    await loadDashboard();
  } finally { console.error = origErr; }

  const doc = w.document;
  assert.deepEqual(errors, []);
  assert.equal(doc.getElementById('empty').hidden, true);
  const titles = [...doc.querySelectorAll('#shows .group-title')].map((e) => e.textContent);
  assert.deepEqual(titles, ['Sample Band · Arena', 'Other · Fenway', 'Old · Arena']);
  assert.equal(doc.querySelectorAll('#shows a.show-row').length, 4);
  assert.match(doc.querySelector('#shows a.show-row').getAttribute('href'), /^#show=\d+$/);
  const details = doc.querySelector('#shows details.finished');
  assert.ok(details && !details.open);
  assert.equal(details.querySelectorAll('a.show-row').length, 1);
  assert.match(doc.querySelector('#shows .show-row').textContent, /\$100|\$120/);
  const links = [...doc.querySelectorAll('#shows a.stubhub-link')];
  assert.equal(links.length, 4);
  assert.match(links[0].getAttribute('href'), /^https:\/\/www\.stubhub\.com\/x\/event\/[^?]+\?quantity=2$/);
  assert.equal(links[0].getAttribute('target'), '_blank');
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');
  assert.equal(doc.querySelector('#shows a.show-row a'), null); // no nested links
  assert.equal(doc.getElementById('home-extras').hidden, false);
});

// Show page: seated show with its own seat map (grid + group detail + Move to), a show that borrows the map, a GA tiers show.
test('show page renders the arena grid, group detail and GA area list', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  const day = 86400000;
  const arena = scrapeFixture('seated-arena.html', 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2');
  const ga = scrapeFixture('general-admission.html', 'https://www.stubhub.com/test-pattern-denver-tickets/event/999?quantity=2');
  const watch = async (eventId, name, venue, offsetDays) => (await store.watchShow({ eventId, url: `https://www.stubhub.com/x/event/${eventId}`, name, venue, city: 'New York', startsAt: new Date(Date.now() + offsetDays * day).toISOString() })).show;

  const msg = await watch('msg1', 'Sample Band', 'Example Arena', 27);
  await store.updateShow(msg.id, { seatMap: arena.seatMap, seatMapAt: new Date().toISOString() });
  const prev = arena.items.map(normalizeListing);
  const cheaper = new Set(['110', '111', '112', '113']);
  const curr = prev.map((l) => (cheaper.has(l.section) ? { ...l, priceCents: Math.round(l.priceCents * 0.8) } : l));
  await store.saveSnapshot({ showId: msg.id, takenAt: new Date(Date.now() - 2 * day).toISOString(), quantity: 2, listings: prev });
  await store.saveSnapshot({ showId: msg.id, takenAt: new Date().toISOString(), quantity: 2, listings: curr });

  const borrow = await watch('msg2', 'Sample Band', 'Example Arena', 28);
  await store.saveSnapshot({ showId: borrow.id, takenAt: new Date().toISOString(), quantity: 2, listings: prev });

  const kg = await watch('kg1', 'Test Pattern', 'Demo Ballroom', 250);
  const tiers = ga.items.map(normalizeListing);
  await store.saveSnapshot({ showId: kg.id, takenAt: new Date(Date.now() - day).toISOString(), quantity: 2, layout: 'tiers', listings: tiers });
  await store.saveSnapshot({ showId: kg.id, takenAt: new Date().toISOString(), quantity: 2, layout: 'tiers', listings: tiers.map((l) => (l.section === 'East Balcony' ? { ...l, priceCents: 30000 } : l)) });

  const errors = [];
  const origErr = console.error;
  console.error = (...a) => errors.push(a);
  try {
    w.location.hash = `#show=${msg.id}`;
    await settle();

    assert.equal(doc.getElementById('home-extras').hidden, true);
    assert.match(doc.querySelector('#shows .show-head').textContent, /Sample Band.*64 listings/s);
    assert.equal(doc.querySelector('#shows .show-head a.stubhub-link').getAttribute('href'), `https://www.stubhub.com/x/event/${msg.eventId}?quantity=2`);
    assert.deepEqual([...doc.querySelectorAll('#shows .grid .level')].map((e) => e.textContent), ['Floor', 'Lower', 'Middle', 'Upper', 'Other']);
    const cell = (key) => doc.querySelector(`#shows .grid [data-key="${key}"]`);
    const behind = cell('Lower|Beside/behind stage');
    assert.match(behind.textContent, /5 listings/);
    assert.ok(behind.classList.contains('tone-down'));
    assert.ok(cell('Floor|Front').classList.contains('thin'));
    assert.equal(cell('Upper|Side, far').textContent, 'Side, far\u2014');
    assert.equal(doc.querySelector('#shows .notice'), null);
    assert.match(doc.querySelector('#shows .flagged').textContent, /^18 listings look like placeholders \(seats 9000\+\)/);
    assert.ok(doc.querySelector('#shows details.all-listings th:nth-child(2)').textContent.startsWith('Level'));

    // Open the group detail.
    behind.click();
    const detail = doc.querySelector('#shows .detail');
    assert.equal(detail.hidden, false);
    assert.equal(detail.querySelector('h3').textContent, 'Lower \u00b7 Beside/behind stage');
    assert.deepEqual([...detail.querySelectorAll('table.sections tbody tr td:first-child')].map((e) => e.textContent), ['110', '111', '112', '113']);
    const sel = [...detail.querySelectorAll('select.move')].at(-1);
    assert.equal(sel.options.length, 2 + 17);

    // Move 113 to Upper · Facing stage; the same detail stays open without it.
    sel.value = JSON.stringify({ level: 'Upper', view: 'Facing stage' });
    sel.dispatchEvent(new w.Event('change'));
    await settle();
    assert.deepEqual((await store.getSettings()).groupOverrides, { 'Example Arena': { 113: { level: 'Upper', view: 'Facing stage' } } });
    const detail2 = doc.querySelector('#shows .detail');
    assert.equal(detail2.hidden, false);
    assert.deepEqual([...detail2.querySelectorAll('table.sections tbody tr td:first-child')].map((e) => e.textContent), ['110', '111', '112']);
    assert.match(cell('Lower|Beside/behind stage').textContent, /4 listings/);
    assert.match(cell('Upper|Facing stage').textContent, /1 listing/);
    // Automatic removes the override again.
    cell('Upper|Facing stage').click();
    const back = doc.querySelector('#shows .detail select.move');
    back.value = 'auto';
    back.dispatchEvent(new w.Event('change'));
    await settle();
    assert.deepEqual((await store.getSettings()).groupOverrides, { 'Example Arena': {} });
    assert.equal(doc.querySelector('#shows .detail').hidden, true); // that group is gone, so the detail closed
    // Clicking the open cell closes it.
    cell('Lower|Side, far').click();
    assert.equal(doc.querySelector('#shows .detail').hidden, false);
    cell('Lower|Side, far').click();
    assert.equal(doc.querySelector('#shows .detail').hidden, true);

    // A show with no map borrows the venue's map.
    w.location.hash = `#show=${borrow.id}`;
    await settle();
    assert.match(doc.querySelector('#shows .notice').textContent, /^Using the seat map from .+ show/);
    assert.ok(doc.querySelector('#shows .grid'));

    // GA tiers show.
    w.location.hash = `#show=${kg.id}`;
    await settle();
    assert.equal(doc.querySelector('#shows .grid'), null);
    const rows = [...doc.querySelectorAll('#shows .tiers .tier')];
    assert.equal(rows.length, 5);
    assert.match(doc.querySelector('#shows .show-head').textContent, /5 areas/);
    const byArea = Object.fromEntries(rows.map((r) => [r.querySelector('.area').textContent, r]));
    assert.match(byArea['Right Accessible'].textContent, /Sold out/);
    assert.match(byArea['East Balcony'].textContent, /2 left/);
    assert.ok(byArea['East Balcony'].classList.contains('tone-down'));
    byArea['East Balcony'].click();
    const d = doc.querySelector('#shows .detail');
    assert.equal(d.hidden, false);
    assert.equal(d.querySelector('h3').textContent, 'East Balcony');
    assert.equal(d.querySelector('table.sections'), null);

    // Home lists the GA show in its own run.
    w.location.hash = '';
    await settle();
    const titles = [...doc.querySelectorAll('#shows .group-title')].map((e) => e.textContent);
    assert.ok(titles.includes('Test Pattern \u00b7 Demo Ballroom'));
  } finally { console.error = origErr; }
  assert.deepEqual(errors, []);
});

// v0.1.0-shaped data (no layout, no seatMap, zone 'Floor/Other', an empty check), sold-out GA areas, no-venue shows, placeholders.
test('old-shaped data renders cleanly: no $0, no NaN, note shown, sold out and move errors handled', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  const day = 86400000;
  const watch = async (eventId, name, venue, offsetDays) => (await store.watchShow({ eventId, url: 'u', name, venue, city: 'C', startsAt: new Date(Date.now() + offsetDays * day).toISOString() })).show;
  const L = (id, section, c, extra = {}) => ({ listingId: id, section, zone: 'Floor/Other', row: '1', seats: '1-2', ticketCount: 2, priceCents: c, tags: [], ...extra });
  const old = await watch('old1', 'Old Band', 'Old Arena', 60);
  await store.saveSnapshot({ showId: old.id, takenAt: new Date(Date.now() - 3 * day).toISOString(), quantity: 2, listings: [L('a', '101', 10000), L('b', '205', 20000)] });
  await store.saveSnapshot({ showId: old.id, takenAt: new Date(Date.now() - 2 * day).toISOString(), quantity: 2, status: 'empty', listings: [] });
  await store.saveSnapshot({ showId: old.id, takenAt: new Date().toISOString(), quantity: 2, listings: [L('a', '101', 11000), L('c', '205', 21000)] });
  const dead = await watch('dead1', 'Dead Band', 'Old Arena', 61);
  await store.saveSnapshot({ showId: dead.id, takenAt: new Date(Date.now() - 2 * day).toISOString(), quantity: 2, listings: [L('a', '101', 10000), L('b', '205', 20000)] });
  await store.saveSnapshot({ showId: dead.id, takenAt: new Date().toISOString(), quantity: 2, status: 'empty', listings: [] });
  const ga = await watch('ga1', 'GA Band', 'GA Hall', 70);
  const tierL = (id, section, c, extra = {}) => L(id, section, c, { zone: 'Other', ...extra });
  await store.saveSnapshot({ showId: ga.id, takenAt: new Date().toISOString(), quantity: 2, layout: 'tiers',
    listings: [tierL('t1', 'Pit', 5000), tierL('t2', 'Balcony', null, { soldOut: true, ticketCount: null })] });
  const novenue = await watch('nv1', 'Nowhere Band', '', 80);
  await store.saveSnapshot({ showId: novenue.id, takenAt: new Date().toISOString(), quantity: 2, listings: [L('a', '101', 10000)] });
  await store.updateShow(novenue.id, { seatMap: { stage: null, sections: { 101: [0, 0] } }, seatMapAt: new Date().toISOString() });
  const ph = await watch('ph1', 'Placeholder Band', 'PH Arena', 10);
  const phL = (id, section, c, seats) => L(id, section, c, { seats });
  for (const [d, base] of [[3, 10000], [1, 10000]]) {
    await store.saveSnapshot({ showId: ph.id, takenAt: new Date(Date.now() - d * day).toISOString(), quantity: 2,
      listings: [phL('p' + d, '101', base, '1-2'), phL('q' + d, '101', 999999, '9001-9002'), phL('r' + d, '101', null, '3-4')] });
  }

  const errors = [];
  const origErr = console.error;
  console.error = (...a) => errors.push(a);
  const clean = (text) => { assert.doesNotMatch(text, /\$0(?![\d.,])/); assert.doesNotMatch(text, /NaN/); };
  try {
    w.location.hash = '#show=none'; // force a fresh render of the home page below
    await settle();
    w.location.hash = '';
    await settle();
    const home = doc.getElementById('shows').textContent;
    clean(home);
    const rowFor = (show) => [...doc.querySelectorAll('#shows a.show-row')].find((a) => a.getAttribute('href') === `#show=${show.id}`);
    assert.match(rowFor(ga).textContent, /Areas.*2/s);
    assert.doesNotMatch(rowFor(ga).textContent, /Listings/);
    assert.match(rowFor(old).textContent, /\u25b2\$10.*1 gone, 1 new/s); // compares with the check before the empty one
    assert.doesNotMatch(rowFor(dead).textContent, /gone|new\)/); // an empty latest check is not "everything gone"

    // Home compare chart leaves placeholders and unpriced listings out of its medians.
    const compare = Chart.configs.filter((c) => c.id === 'compare-chart').at(-1);
    const phLine = compare.cfg.data.datasets.find((d) => d.label.startsWith('Placeholder Band'));
    assert.ok(phLine && phLine.data.length > 0);
    for (const p of phLine.data) assert.equal(p.y, 100);

    w.location.hash = `#show=${old.id}`;
    await settle();
    assert.match(doc.querySelector('#shows .notice').textContent, /Run a Price check to group sections by view/);
    clean(doc.getElementById('shows').textContent);
    assert.ok(doc.querySelector('#shows .grid'));
    w.location.hash = `#show=${dead.id}`;
    await settle();
    clean(doc.getElementById('shows').textContent);

    // Sold-out GA area: "Sold out", not $0, in the all-listings table.
    w.location.hash = `#show=${ga.id}`;
    await settle();
    const gaTable = doc.querySelector('#shows details.all-listings table').textContent;
    assert.match(gaTable, /Sold out/);
    clean(gaTable);

    // No venue: no hand moves, with a note.
    w.location.hash = `#show=${novenue.id}`;
    await settle();
    doc.querySelector('#shows .grid [data-key]').click();
    const detail = doc.querySelector('#shows .detail');
    assert.equal(detail.querySelector('select.move'), null);
    assert.match(detail.querySelector('table.sections').textContent, /Set a venue/);

    // A failed move shows an error and re-enables the select.
    w.location.hash = `#show=${old.id}`;
    await settle();
    doc.querySelector('#shows .grid [data-key]').click();
    const sel = doc.querySelector('#shows .detail select.move');
    sel.append(Object.assign(doc.createElement('option'), { value: 'not json', textContent: 'broken' }));
    sel.value = 'not json';
    sel.dispatchEvent(new w.Event('change'));
    await settle();
    assert.equal(sel.disabled, false);
    assert.match(doc.querySelector('#shows .detail .move-error').textContent, /Could not move/);
  } finally { console.error = origErr; }
  assert.deepEqual(errors, []);
});

// A price check runs in the popup; the charts page, already open, redraws when it finishes.
test('the page redraws itself when a price check finishes', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  w.location.hash = '';
  await settle();
  const day = 86400000;
  const { show } = await store.watchShow({ eventId: 'live1', url: 'https://www.stubhub.com/x/event/777', name: 'Live', venue: 'Red Rocks', city: 'Morrison', startsAt: new Date(Date.now() + 20 * day).toISOString() });
  const titles = () => [...doc.querySelectorAll('#shows .group-title')].map((e) => e.textContent);

  fireStorage({ 'capture:5': { newValue: { state: 'running' } } }, 'session');
  fireStorage({ 'capture:5': { newValue: { state: 'done', showId: show.id } } }, 'local');
  await settle();
  assert.ok(!titles().includes('Live · Red Rocks'), 'no redraw while running or for other storage');

  fireStorage({ 'capture:5': { newValue: { state: 'done', showId: show.id } } }, 'session');
  await settle();
  assert.ok(titles().includes('Live · Red Rocks'));

  // On the show page, an open "All listings" table stays open and shows the new check.
  const L = (id, c) => ({ listingId: id, section: '101', zone: 'Lower', row: '1', seats: '1-2', ticketCount: 2, priceCents: c, tags: [] });
  await store.saveSnapshot({ showId: show.id, takenAt: new Date(Date.now() - day).toISOString(), quantity: 2, listings: [L('a', 10000)] });
  w.location.hash = `#show=${show.id}`;
  await settle();
  const before = doc.querySelector('#shows details.all-listings');
  before.open = true;
  before.dispatchEvent(new w.Event('toggle'));
  await store.saveSnapshot({ showId: show.id, takenAt: new Date().toISOString(), quantity: 2, listings: [L('a', 10000), L('z', 43210)] });
  fireStorage({ 'capture:5': { newValue: { state: 'done', showId: show.id } } }, 'session');
  await settle();
  const after = doc.querySelector('#shows details.all-listings');
  assert.notEqual(after, before, 'page was redrawn');
  assert.equal(after.open, true);
  assert.match(after.textContent, /\$432/);
  w.location.hash = '';
  await settle();
});

// Rows with different numbers of boxes must not wrap into each other: each level label sits in
// column 1 of its own row, and its boxes sit in that row from column 2 on.
test('grid rows stay aligned when one row has an extra box', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  const arena = scrapeFixture('seated-arena.html', 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2');
  const { show } = await store.watchShow({ eventId: 'align1', url: 'https://www.stubhub.com/x/event/align1', name: 'Sample Band', venue: 'Example Arena', city: 'New York', startsAt: new Date(Date.now() + 25 * 86400000).toISOString() });
  await store.updateShow(show.id, { seatMap: arena.seatMap, seatMapAt: new Date().toISOString() });
  const listings = arena.items.map(normalizeListing);
  listings.push({ ...listings[0], listingId: 'x299', section: '299', priceCents: 50000 }); // Middle, not on the map
  await store.saveSnapshot({ showId: show.id, takenAt: new Date().toISOString(), quantity: 2, listings });
  w.location.hash = `#show=${show.id}`;
  await settle();

  const style = (e) => e.getAttribute('style') || '';
  const kids = [...doc.querySelector('#shows .grid').children];
  const counts = new Map();
  let row = 0, col = 0, level = null;
  for (const e of kids) {
    if (e.classList.contains('level')) {
      row += 1; col = 2; level = e.textContent;
      assert.match(style(e), new RegExp(`grid-row: ${row};.*grid-column: 1;`), `${level} label`);
      counts.set(level, 0);
    } else {
      assert.match(style(e), new RegExp(`grid-row: ${row};`), `${level} box in its row`);
      assert.match(style(e), new RegExp(`grid-column: ${col}( / span \\d+)?;`), `${level} box column`);
      col += 1;
      counts.set(level, counts.get(level) + 1);
    }
  }
  const sizes = new Set([...counts.values()].filter((n) => n > 1));
  assert.ok(sizes.size > 1, `rows differ in length: ${JSON.stringify([...counts])}`);
  w.location.hash = '';
  await settle();
});

// Home rows round to whole dollars like the grid: a median between two prices isn't shown as "$2,417.5".
test('home row prices are whole dollars', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  const { show } = await store.watchShow({ eventId: 'round1', url: 'https://www.stubhub.com/x/event/round1', name: 'Rounding', venue: 'Somewhere', city: 'X', startsAt: new Date(Date.now() + 10 * 86400000).toISOString() });
  const L = (id, c) => ({ listingId: id, section: '101', zone: 'Lower', row: '1', seats: '1-2', ticketCount: 2, priceCents: c, tags: [] });
  await store.saveSnapshot({ showId: show.id, takenAt: new Date().toISOString(), quantity: 2, listings: [L('a', 241700), L('b', 241800)] });
  w.location.hash = '#show=none';
  await settle();
  w.location.hash = '';
  await settle();
  const row = [...doc.querySelectorAll('#shows a.show-row')].find((a) => a.getAttribute('href') === `#show=${show.id}`);
  assert.match(row.textContent, /Median\$2,418/);
  assert.doesNotMatch(row.textContent, /\$2,417\.5/);
});

// Home compare chart: chips pick the shows and ticket types; picks are saved.
test('compare chart: show and ticket-type chips pick the lines', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  w.location.hash = '#show=none';
  await settle();
  w.location.hash = '';
  await settle();
  const labels = () => Chart.configs.filter((c) => c.id === 'compare-chart').at(-1).cfg.data.datasets.map((d) => d.label);
  const chips = (group) => [...doc.querySelectorAll(`#compare-picks [aria-label="${group}"] .chip`)];
  const onText = (group) => chips(group).filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent);

  assert.deepEqual(onText('Tickets'), ['All seats']);
  assert.ok(chips('Tickets').some((c) => c.textContent === 'Floor GA'), 'Pit General Admission shows up as Floor GA');
  assert.ok(labels().length > 0 && labels().every((l) => l.endsWith(' · All seats')));

  chips('Tickets').find((c) => c.textContent === 'Lower').click();
  await settle();
  assert.deepEqual(onText('Tickets'), ['All seats', 'Lower']);
  assert.ok(labels().some((l) => l.endsWith(' · Lower')));
  assert.deepEqual((await store.getSettings()).compareTypes, ['All seats', 'Lower']);

  // Price switch: median by default, lowest on click (saved); the chart is in dollars.
  const yTitle = () => Chart.configs.filter((c) => c.id === 'compare-chart').at(-1).cfg.options.scales.y.title.text;
  assert.deepEqual(onText('Price'), ['Median']);
  assert.equal(yTitle(), 'Median price ($)');
  const x = Chart.configs.filter((c) => c.id === 'compare-chart').at(-1).cfg.options.scales.x;
  assert.deepEqual([x.min, x.max, x.title.text], [0, 30, 'Days until show']);
  chips('Price').find((c) => c.textContent === 'Lowest').click();
  await settle();
  assert.deepEqual(onText('Price'), ['Lowest']);
  assert.equal(yTitle(), 'Lowest price ($)');
  assert.equal((await store.getSettings()).compareMetric, 'lowest');
  chips('Price').find((c) => c.textContent === 'Lowest').click(); // clicking the current choice keeps it
  await settle();
  assert.deepEqual(onText('Price'), ['Lowest']);
  assert.equal(doc.getElementById('baseline'), null);

  // Finished shows start off; turning every show off leaves a hint instead of a chart.
  assert.ok(chips('Shows').some((c) => c.getAttribute('aria-pressed') === 'false'));
  let on;
  while ((on = chips('Shows').find((c) => c.getAttribute('aria-pressed') === 'true'))) { on.click(); await settle(); }
  assert.equal(doc.getElementById('compare-empty').hidden, false);
  assert.match(doc.getElementById('compare-empty').textContent, /Pick at least one show/);
  assert.equal(doc.getElementById('compare-chart').parentElement.hidden, true);
  assert.ok(Object.values((await store.getSettings()).compareShowPicks).every((v) => v === false));
});

// Home rows: the checked time is colored by age, and Remove deletes only after the user confirms.
test('home rows: checked-time color and Remove with confirmation', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  const day = 86400000;
  const mk = async (id) => (await store.watchShow({ eventId: id, url: `https://www.stubhub.com/x/event/${id}`, name: `Band ${id}`, venue: `Hall ${id}`, city: 'X', startsAt: new Date(Date.now() + 40 * day).toISOString() })).show;
  const L = { listingId: 'a', section: '101', zone: 'Lower', row: '1', seats: '1-2', ticketCount: 2, priceCents: 10000, tags: [] };
  const fresh = await mk('fresh');
  await store.saveSnapshot({ showId: fresh.id, takenAt: new Date().toISOString(), quantity: 2, listings: [L] });
  const old = await mk('old');
  await store.saveSnapshot({ showId: old.id, takenAt: new Date(Date.now() - 3 * day).toISOString(), quantity: 2, listings: [L] });
  const never = await mk('never');

  const home = async () => { w.location.hash = '#show=none'; await settle(); w.location.hash = ''; await settle(); };
  await home();
  const item = (show) => doc.querySelector(`#shows a.show-row[href="#show=${show.id}"]`)?.closest('.show-item');
  const checked = (show) => item(show).querySelector('.checked');
  assert.ok(checked(fresh).classList.contains('fresh-today'));
  assert.match(checked(fresh).textContent, /^Checked today, /);
  assert.ok(checked(old).classList.contains('fresh-stale'));
  assert.match(checked(old).textContent, /3 days ago$/);
  assert.ok(checked(never).classList.contains('fresh-never'));
  assert.equal(item(fresh).querySelector('a.show-row button'), null, 'Remove is not inside the row link');

  const asked = [];
  const origConfirm = globalThis.confirm;
  try {
    globalThis.confirm = (msg) => { asked.push(msg); return false; };
    item(never).querySelector('button.remove').click();
    await settle();
    assert.match(asked[0], /Remove "Band never"/);
    assert.ok(item(never), 'cancel keeps the show');
    assert.ok((await store.getShows()).some((s) => s.id === never.id));

    globalThis.confirm = (msg) => { asked.push(msg); return true; };
    item(never).querySelector('button.remove').click();
    await settle();
    assert.ok(!item(never), "removed from the list");
    assert.ok(!(await store.getShows()).some((s) => s.id === never.id));
    assert.equal(w.location.hash, '', 'stays on the home page');
  } finally { globalThis.confirm = origConfirm; }
});

// Charts: hours near the show, straight lines, legends that draw each line's style, and labeled Listings bars.
test('charts: hours axis near the show, straight lines, line-style legends, labeled listings bars', async () => {
  const w = await setupEnv();
  await loadDashboard();
  const doc = w.document;
  const day = 86400000;
  const arena = scrapeFixture('seated-arena.html', 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2');
  const { show } = await store.watchShow({ eventId: 'soon1', url: 'https://www.stubhub.com/x/event/soon1', name: 'Soon Band', venue: 'Example Arena', city: 'New York', startsAt: new Date(Date.now() + day / 2).toISOString() });
  await store.updateShow(show.id, { seatMap: arena.seatMap, seatMapAt: new Date().toISOString() });
  const listings = arena.items.map(normalizeListing);
  await store.saveSnapshot({ showId: show.id, takenAt: new Date(Date.now() - day).toISOString(), quantity: 2, listings });
  await store.saveSnapshot({ showId: show.id, takenAt: new Date().toISOString(), quantity: 2, listings });

  Chart.configs.length = 0;
  w.location.hash = `#show=${show.id}`;
  await settle();
  const level = Chart.configs.find((c) => c.cfg.data.datasets.some((d) => d.label === 'Lower'));
  assert.equal(level.cfg.options.scales.x.title.text, 'Hours until show');
  const xs = level.cfg.data.datasets.find((d) => d.label === 'Lower').data.map((p) => Math.round(p.x));
  assert.deepEqual(xs, [36, 12]); // 1.5 and 0.5 days out
  assert.equal(level.cfg.options.plugins.legend.labels.usePointStyle, true);

  doc.querySelector('#shows .grid [data-key="Floor|Front"]').click();
  await settle();
  const detail = Chart.configs.find((c) => c.cfg.data.datasets.some((d) => d.label === 'Listings at each check'));
  assert.ok(detail, 'listings bars are labeled');
  assert.deepEqual(detail.cfg.data.datasets.find((d) => d.label === 'Median').borderDash, [2, 3]);
  assert.match(doc.getElementById('shows').textContent, /Bars: how many listings were in this area at each check \(not tickets sold\)\./);

  for (const c of Chart.configs) for (const d of c.cfg.data.datasets) if (d.type !== 'bar') assert.equal(d.tension, 0, `${d.label} is a straight line`);
});
