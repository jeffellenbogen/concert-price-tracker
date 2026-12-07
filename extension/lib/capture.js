// Pure helpers for turning a page scrape into a snapshot, plus formatting and URL helpers.
// No Chrome APIs here, so everything is testable in Node.
import { prepareMap, groupFor } from './groups.js';
import { normalizeListing } from './parse.js';
import { parseHeaderDate, toStartsAt, yearFromUrl, guessTimeZone } from './eventinfo.js';
import { summarizeChange } from './series.js';

/** "Example Arena, New York, New York, USA" -> "Example Arena". */
export function venueNameFromLine(line) {
  return looksLikePrice(line) ? '' : String(line || '').split(',')[0].trim();
}

// On general-admission pages the header line beside the name is a price ("From $185 USD"), not a venue.
const looksLikePrice = (line) => /\$|\b(USD|CAD|EUR|GBP|AUD|MXN)\b/.test(String(line || ''));

/** "Example Arena, New York, New York, USA" -> "New York" ('' if there is no city part). */
export function cityFromVenueLine(line) {
  if (looksLikePrice(line)) return '';
  const parts = String(line || '').split(',').map((p) => p.trim());
  return parts.length >= 2 ? parts[1] : '';
}

/**
 * Local wall-clock date parts for the show: JSON-LD startDate first (no offset),
 * else the page header date. `year` is null when it cannot be determined.
 * Returns null if nothing usable was found.
 */
export function dateParts(scrape) {
  const sd = scrape && scrape.jsonLdEvent && scrape.jsonLdEvent.startDate;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(sd || ''));
  if (m) return { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] };
  return parseHeaderDate(scrape && scrape.header && scrape.header.dateText, yearFromUrl(scrape && scrape.url));
}

/** Keep a stored map that has a stage unless the new one has one too (a stageless fallback map must not replace it). */
export function shouldSaveSeatMap(existing, incoming) {
  if (!incoming) return false;
  return !(existing && existing.stage) || !!incoming.stage;
}

/** Everything the watch form needs, from a scrape. */
export function detectShow(scrape, eventId) {
  const ld = scrape.jsonLdEvent || {};
  // JSON-LD venue/city win for every page type: it is the structured source (for Arena it equals the header venue),
  // and on GA pages the header line is junk.
  const line = scrape.header.venueLine;
  const city = (ld.location && ld.location.address && ld.location.address.addressLocality) || cityFromVenueLine(line) || '';
  const venue = (ld.location && ld.location.name) || venueNameFromLine(line) || '';
  return {
    eventId,
    name: ld.name || scrape.header.name || '',
    venue,
    city,
    dateParts: dateParts(scrape),
    suggestedTimeZone: guessTimeZone(city),
    quantity: scrape.quantity ?? 2,
  };
}

/**
 * Venue/city fields to correct on a watched show from the page's JSON-LD (the structured source), or null.
 * Shows watched before v0.2.0 could have a venue read from a GA page's price line ("USD"). The header line
 * is never used here, so a page without JSON-LD leaves the stored venue alone.
 */
export function venueCorrection(show, scrape) {
  const loc = scrape && scrape.jsonLdEvent && scrape.jsonLdEvent.location;
  const venue = loc && typeof loc.name === 'string' ? loc.name.trim() : '';
  if (!venue) return null;
  const city = (loc.address && typeof loc.address.addressLocality === 'string' && loc.address.addressLocality.trim()) || '';
  const out = {};
  if (venue !== show.venue) out.venue = venue;
  if (city && city !== show.city) out.city = city;
  return Object.keys(out).length ? out : null;
}

/** groupOverrides with venue `from`'s Move-to fixes moved to `to`, or null if there is nothing to move (never overwrites `to`'s). */
export function moveVenueOverrides(overrides, from, to) {
  if (!overrides || !overrides[from] || overrides[to] || from === to) return null;
  const { [from]: moved, ...rest } = overrides;
  return { ...rest, [to]: moved };
}

/** ISO startsAt with offset, or null if the parts are not a real date/time. */
export function buildStartsAt(parts, timeZone) {
  if (!parts || !timeZone) return null;
  const { year, month, day, hour, minute } = parts;
  const ints = [year, month, day, hour, minute];
  if (!ints.every((n) => Number.isInteger(n))) return null;
  if (year < 2000 || year > 2100 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  let iso;
  try { iso = toStartsAt(parts, timeZone); } catch { return null; }
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/**
 * Link to the show's live StubHub page at its tracked quantity, or null if the stored URL
 * isn't an https StubHub address (so no other kind of link is ever rendered).
 */
export function eventLink(show) {
  if (!show || !show.url) return null;
  let u;
  try { u = new URL(show.url); } catch { return null; }
  if (u.protocol !== 'https:' || !/(^|\.)stubhub\.com$/.test(u.hostname)) return null;
  return withQuantity(u.toString(), show.quantity ?? 2);
}

/** Replace any quantity param on the URL. */
export function withQuantity(url, quantity) {
  const u = new URL(url);
  u.searchParams.set('quantity', String(quantity));
  return u.toString();
}

export function formatCents(cents) {
  if (cents == null) return '';
  return '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Change vs previous check, as display text. */
export function formatDelta(deltaCents) {
  if (deltaCents == null) return 'new';
  if (deltaCents === 0) return 'no change';
  return (deltaCents > 0 ? '+' : '−') + formatCents(Math.abs(deltaCents));
}

export const PARTIAL_NOTICE = 'Stopped before all listings loaded — try again';

export const NO_MAP_NOTICE = "Couldn't read the seat map — grouping by level only";

/**
 * Build the snapshot payload and user-facing notices from a scrape.
 * `complete` is loadAllListings' verdict (false: "Show more" was still there).
 * `borrowedSeatMap` is another show's map at the same venue, used for grouping only when this
 * scrape has none. Returns { quantity, layout, listings, rawHtml, seatMap, notices }, where
 * `seatMap` is this scrape's own map (never the borrowed one).
 */
export function buildCapture({ show, scrape, settings, complete = true, borrowedSeatMap = null }) {
  const overrides = (settings && settings.groupOverrides && settings.groupOverrides[show.venue]) || undefined;
  const layout = scrape.layout === 'tiers' ? 'tiers' : 'listings';
  const ownMap = scrape.seatMap || null;
  const prepared = prepareMap(ownMap ?? borrowedSeatMap);
  const listings = (scrape.items || []).map((raw) => {
    const l = normalizeListing(raw);
    return { ...l, zone: groupFor(l.section, prepared, overrides).level };
  });
  const quantity = scrape.quantity ?? show.quantity;
  const notices = [];
  if (!complete) notices.push(PARTIAL_NOTICE);
  if (listings.length === 0) notices.push('No listings found — the page may have changed');
  if (layout === 'listings' && listings.length > 0 && !(ownMap && ownMap.stage)) notices.push(NO_MAP_NOTICE);
  if (scrape.skipped > 0) {
    notices.push(scrape.skipped === 1 ? "1 listing couldn't be read" : `${scrape.skipped} listings couldn't be read`);
  }
  if (scrape.quantity == null) {
    notices.push(`This page didn't say how many tickets; assumed ${quantity}`);
  } else if (quantity !== show.quantity) {
    notices.push(`This page shows prices for ${quantity} tickets; this show tracks ${show.quantity}`);
  }
  return { quantity, layout, listings, rawHtml: scrape.listingHtml, seatMap: ownMap, notices };
}

/** Result rows (zone, cheapest, change) for the popup. `prev` may be null. */
export function buildRows(prev, curr) {
  return summarizeChange(prev, curr).map((r) => ({
    zone: r.zone,
    minCents: r.minCents,
    cheapest: formatCents(r.minCents),
    change: formatDelta(r.deltaCents),
    deltaCents: r.deltaCents,
  }));
}

/** Tiers layout: one row per area in page order, compared with the same area name before. */
export function buildTierRows(prev, curr) {
  const before = new Map();
  if (prev && prev.status !== 'empty') for (const l of prev.listings || []) before.set(l.section, l);
  if (curr.status === 'empty') return [];
  return (curr.listings || []).map((l) => {
    const old = before.get(l.section);
    const soldOut = !!l.soldOut || l.priceCents == null;
    const deltaCents = !soldOut && old && old.priceCents != null ? l.priceCents - old.priceCents : null;
    return {
      zone: l.section,
      minCents: soldOut ? null : l.priceCents,
      cheapest: soldOut ? 'Sold out' : formatCents(l.priceCents),
      change: soldOut ? '—' : formatDelta(deltaCents),
      deltaCents,
      soldOut,
    };
  });
}

export const DEDUPE_NOTICE = 'Already saved a check under a minute ago';

/**
 * What the popup shows after a price check. `snap` is what saveSnapshot returned (`deduped: true`
 * when it handed back an existing snapshot instead of saving); `previous` is the check before
 * `snap` at the same quantity, or null. A deduped result shows the existing snapshot, and the
 * fresh capture's notices are replaced because that capture was not saved.
 */
export function checkResult({ cap, snap, previous }) {
  const layout = (cap && cap.layout) || snap.layout || 'listings';
  return {
    layout,
    takenAt: snap.takenAt,
    quantity: snap.quantity,
    listingCount: snap.listingCount ?? snap.listings.length,
    rows: layout === 'tiers' ? buildTierRows(previous, snap) : buildRows(previous, snap),
    notices: snap.deduped ? [DEDUPE_NOTICE] : cap.notices,
  };
}

export const CAPTURE_STALE_MS = 5 * 60 * 1000;

/** A 'running' capture record older than ~5 minutes (or without a start time) is considered dead. */
export function isCaptureStale(record, now = new Date(), maxAgeMs = CAPTURE_STALE_MS) {
  if (!record || record.state !== 'running') return false;
  const t = Date.parse(record.startedAt);
  return Number.isNaN(t) || now.getTime() - t > maxAgeMs;
}
