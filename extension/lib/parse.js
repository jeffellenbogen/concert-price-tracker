export function parsePriceCents(text) {
  if (text == null) return null;
  const m = String(text).match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
  if (!m) return null;
  return Math.round(parseFloat(m[1].replace(/,/g, '')) * 100);
}

function firstInt(text) {
  const m = String(text ?? '').match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function parseScore(text) {
  const m = String(text ?? '').match(/\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

export function normalizeListing(raw) {
  return {
    listingId: raw.listingId ?? null,
    section: raw.section ?? null,
    row: raw.row ?? null,
    seats: raw.seats ?? null,
    ticketCount: raw.soldOut ? 0 : firstInt(raw.ticketCountText),
    priceCents: parsePriceCents(raw.priceText),
    previousPriceCents: parsePriceCents(raw.previousPriceText),
    dealScore: parseScore(raw.dealScoreText),
    tags: Array.isArray(raw.tags) ? [...raw.tags] : [],
    soldOut: !!raw.soldOut,
  };
}
