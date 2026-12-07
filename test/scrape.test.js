import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { scrapePage, loadAllListings } from '../extension/lib/scrape.js';
import { normalizeListing } from '../extension/lib/parse.js';

const html = readFileSync(new URL('./fixtures/seated-arena.html', import.meta.url), 'utf8');
const URL_ = 'https://www.stubhub.com/sample-band-new-york-tickets-1-9-2027/event/900296317?quantity=2';

function run(url = URL_) {
  const dom = new JSDOM(html, { url });
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  try { return scrapePage(); } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
}

test('scrapes every listing card (64)', () => {
  const r = run();
  assert.equal(r.items.length, 64);
  assert.equal(new Set(r.items.map((i) => i.listingId)).size, 64);
  assert.ok(r.listingHtml.length > 1000);
});

test('header and url', () => {
  const r = run();
  assert.equal(r.header.name, 'Sample Band');
  assert.ok(r.header.venueLine.startsWith('Example Arena'));
  assert.equal(r.header.dateText, 'Sat, Jan 9 • 7:30 PM');
  assert.equal(r.url, URL_);
});

test('quantity from URL, null when absent', () => {
  assert.equal(run().quantity, 2);
  assert.equal(run('https://www.stubhub.com/x/event/1').quantity, null);
});

test('jsonLdEvent is the MusicEvent block', () => {
  const r = run();
  assert.equal(r.jsonLdEvent['@type'], 'MusicEvent');
  assert.equal(r.jsonLdEvent.startDate, '2027-01-09T19:30:00');
  assert.equal(r.jsonLdEvent.location.name, 'Example Arena');
});

test('section 419 listing', () => {
  const it = run().items.find((i) => i.section === '419');
  assert.equal(it.listingId, '15108481229');
  assert.equal(it.row, '6');
  assert.equal(it.seats, '9 - 10');
  assert.equal(it.ticketCountText, '2 tickets together');
  assert.equal(it.priceText, '$935');
  assert.equal(it.previousPriceText, null);
  assert.match(it.dealScoreText, /^7\.8/);
  assert.deepEqual(it.tags, ['Instant download', 'Last tickets']);
});

test('struck-through previous price', () => {
  const it = run().items.find((i) => i.previousPriceText === '$1,914');
  assert.equal(it.priceText, '$1,315');
  assert.match(it.dealScoreText, /^8\.8/);
});

test('every item has a price; no seats-less row confusion; normalizes', () => {
  for (const it of run().items) {
    assert.match(it.priceText, /^\$[\d,]+/);
    assert.ok(it.section);
    assert.ok(Array.isArray(it.tags));
    const n = normalizeListing(it);
    assert.ok(n.priceCents > 0);
    assert.ok(n.ticketCount > 0, it.listingId);
  }
});

test('row without seats, and GA listing without row', () => {
  const items = run().items;
  const s110 = items.find((i) => i.section === '110' && i.row === '14');
  assert.equal(s110.seats, null);
  const pit = items.find((i) => i.section === 'Pit General Admission');
  assert.equal(pit.row, null);
  assert.equal(pit.ticketCountText, '2 tickets');
  assert.equal(pit.priceText, '$6,102');
  assert.equal(pit.previousPriceText, '$9,860');
});

test('loadAllListings clicks Show more until it disappears', async () => {
  const dom = new JSDOM(
    '<div id="l"><a data-listing-id="1">incl. fees</a></div><button>Show more</button>',
    { url: URL_ },
  );
  const { document } = dom.window;
  let clicks = 0;
  document.querySelector('button').addEventListener('click', () => {
    clicks++;
    document.getElementById('l').insertAdjacentHTML('beforeend', `<a data-listing-id="${clicks + 1}">incl. fees</a>`);
    if (clicks === 2) document.querySelector('button').remove();
  });
  globalThis.document = document;
  try {
    assert.deepEqual(await loadAllListings({ delayMs: 0 }), { clicks: 2, complete: true });
  } finally { delete globalThis.document; }
});

function showMorePage(onClick) {
  const dom = new JSDOM('<div id="l"><a data-listing-id="0">x</a></div><button>Show more</button>', { url: URL_ });
  const { document } = dom.window;
  let clicks = 0;
  const add = () => document.getElementById('l').insertAdjacentHTML('beforeend', `<a data-listing-id="${document.querySelectorAll('a').length}">x</a>`);
  document.querySelector('button').addEventListener('click', () => onClick(++clicks, { add, document }));
  return document;
}

async function withDocument(document, fn) {
  globalThis.document = document;
  try { return await fn(); } finally { delete globalThis.document; }
}

test('loadAllListings: no growth after a second wait -> stops, not complete', async () => {
  const document = showMorePage(() => {});
  assert.deepEqual(await withDocument(document, () => loadAllListings({ delayMs: 0 })), { clicks: 1, complete: false });
});

test('loadAllListings: slow page gets a second wait before giving up', async () => {
  // Listings arrive after the first wait (40 ms) but before the second ends (80 ms).
  const document = showMorePage((n, { add, document: d }) => {
    setTimeout(() => { add(); d.querySelector('button').remove(); }, 60);
  });
  assert.deepEqual(await withDocument(document, () => loadAllListings({ delayMs: 40 })), { clicks: 1, complete: true });
});

test('loadAllListings: click cap reached with Show more still there -> not complete', async () => {
  const document = showMorePage((n, { add }) => add());
  assert.deepEqual(await withDocument(document, () => loadAllListings({ delayMs: 0 })), { clicks: 30, complete: false });
});

test('loadAllListings is self-contained (runs from its source text)', async () => {
  const dom = new JSDOM('<button>Show more</button>', { url: URL_, runScripts: 'outside-only' });
  dom.window.document.querySelector('button').addEventListener('click', (e) => e.target.remove());
  const r = await dom.window.eval(`(${loadAllListings.toString()})({ delayMs: 0 })`);
  assert.equal(r.clicks, 1);
  assert.equal(r.complete, true);
});

test('cards missing a price are dropped and counted', () => {
  const dom = new JSDOM(html, { url: URL_ });
  const d = dom.window.document;
  const cards = Array.from(d.querySelectorAll('a[data-listing-id]')).filter((c) => /incl\. fees/.test(c.textContent));
  const good = cards[0].outerHTML;
  const bad = cards[1].cloneNode(true);
  const fee = Array.from(bad.querySelectorAll('p')).find((p) => /^incl\. fees$/.test(p.textContent.trim()));
  fee.previousElementSibling.remove();
  const page = new JSDOM(`<h1>X</h1><div>${good}${bad.outerHTML}</div>`, { url: URL_ }).window;
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = page.document;
  globalThis.location = page.location;
  try {
    const r = scrapePage();
    assert.equal(r.items.length, 1);
    assert.equal(r.skipped, 1);
    assert.equal(r.cardCount, 2);
  } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
});

test('full fixture: nothing skipped', () => {
  const r = run();
  assert.equal(r.skipped, 0);
  assert.equal(r.cardCount, 64);
});

const gaHtml = readFileSync(new URL('./fixtures/general-admission.html', import.meta.url), 'utf8');
const GA_URL = 'https://www.stubhub.com/test-pattern-and-the-demo-tapes-denver-tickets-8-21-2027/event/900554297/';

function runGa() {
  const dom = new JSDOM(gaHtml, { url: GA_URL });
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  try { return scrapePage(); } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
}

test('arena: layout listings, seat map read', () => {
  const r = run();
  assert.equal(r.layout, 'listings');
  assert.equal(r.tierCount, 0);
  assert.equal(r.items.length, 64);
  assert.ok(r.items.every((i) => i.soldOut === false));
  assert.ok(r.seatMap.stage);
  const labels = Object.keys(r.seatMap.sections);
  assert.ok(labels.length >= 100);
  for (const l of ['113', '419', 'A', '1']) assert.ok(l in r.seatMap.sections, l);
  assert.ok(!('STAGE' in r.seatMap.sections));
});

test('arena: STAGE rotate(-90) is applied', () => {
  const r = run();
  assert.equal(Math.round(r.seatMap.stage.x), 2738);
  assert.equal(Math.round(r.seatMap.stage.y), 3324);
});

test('seat map: ancestor transforms and first occurrence', () => {
  const svgHtml = `<html><body><svg><g transform="translate(10,20) scale(2)">
    <text x="5" y="6" transform="rotate(90)"> A  B </text>
    <text x="1" y="1">STAGE</text></g>
    <text x="9" y="9">A B</text>
    ${'<text x="0" y="0">n</text>'.repeat(3)}<text x="1" y="1">  </text></svg></body></html>`;
  const dom = new JSDOM(svgHtml, { url: GA_URL });
  const saved = { document: globalThis.document, location: globalThis.location };
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  let r;
  try { r = scrapePage(); } finally {
    globalThis.document = saved.document;
    globalThis.location = saved.location;
  }
  // rotate(90) of (5,6) = (-6,5); scale 2 -> (-12,10); translate -> (-2,30)
  assert.deepEqual(r.seatMap.sections['A B'].map(Math.round), [-2, 30]);
  assert.deepEqual(r.seatMap.stage, { x: 12, y: 22 });
  assert.ok(!('' in r.seatMap.sections));
});

test('GA: five areas', () => {
  const r = runGa();
  assert.equal(r.layout, 'tiers');
  assert.equal(r.items.length, 5);
  assert.equal(r.tierCount, 5);
  assert.equal(r.seatMap, null);
  assert.equal(r.cardCount, 0);
  assert.ok(r.listingHtml.length > 100);
});

test('GA: area fields', () => {
  const r = runGa();
  const by = (n) => r.items.find((i) => i.section === n);
  const eb = by('East Balcony');
  assert.ok(eb.priceText.includes('$315'));
  assert.equal(eb.ticketCountText, 'Only 2 left');
  assert.equal(eb.soldOut, false);
  assert.equal(eb.listingId, null);
  assert.equal(eb.previousPriceText, null);
  const ga1 = by('General Admission 1');
  assert.equal(ga1.ticketCountText, null);
  assert.ok(ga1.tags.includes('Fan favorite'));
  const ra = by('Right Accessible');
  assert.equal(ra.soldOut, true);
  assert.equal(ra.priceText, null);
});

test('GA: header falls back to JSON-LD', () => {
  const r = runGa();
  assert.equal(r.jsonLdEvent.location.name, 'Demo Ballroom');
});
