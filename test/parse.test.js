import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePriceCents, normalizeListing } from '../extension/lib/parse.js';

test('parsePriceCents', () => {
  assert.equal(parsePriceCents('$1,300'), 130000);
  assert.equal(parsePriceCents('$12,345'), 1234500);
  assert.equal(parsePriceCents(''), null);
  assert.equal(parsePriceCents(null), null);
});

test('normalizeListing', () => {
  const l = normalizeListing({
    section: '222', row: '16', seats: '17 - 19',
    ticketCountText: '2 tickets together', priceText: '$1,315',
    previousPriceText: '$1,914', dealScoreText: '9.2', tags: ['Clear view'],
  });
  assert.equal(l.ticketCount, 2);
  assert.equal(l.priceCents, 131500);
  assert.equal(l.previousPriceCents, 191400);
  assert.equal(l.dealScore, 9.2);
  assert.equal(l.section, '222');
  assert.deepEqual(l.tags, ['Clear view']);
});

test('normalizeListing: tier rows and sold out', () => {
  const a = normalizeListing({ section: 'East Balcony', priceText: '$315', ticketCountText: 'Only 2 left', soldOut: false });
  assert.equal(a.ticketCount, 2);
  assert.equal(a.priceCents, 31500);
  assert.equal(a.soldOut, false);
  const b = normalizeListing({ section: 'Right Accessible', priceText: null, ticketCountText: null, soldOut: true });
  assert.equal(b.ticketCount, 0);
  assert.equal(b.priceCents, null);
  assert.equal(b.soldOut, true);
  assert.equal(normalizeListing({ section: 'x', priceText: '$1' }).soldOut, false);
});
