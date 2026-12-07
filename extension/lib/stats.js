// Per-group price stats, gone/new and comparison check. Pure functions.
import { localDateKey } from './due.js';
import { groupKey, VIEWS } from './groups.js';
import { median, DAY_MS } from './series.js';

const PLACEHOLDER_SEAT = 9000;

export function isPlaceholder(listing) {
  const nums = String((listing && listing.seats) ?? '').match(/\d+/g) || [];
  return nums.some((n) => Number(n) >= PLACEHOLDER_SEAT);
}

export function comparisonSnapshot(snapshots, current) {
  const t = new Date(current.takenAt).getTime();
  const earlier = snapshots
    .filter((s) => s.quantity === current.quantity && s.status !== 'empty' && new Date(s.takenAt).getTime() < t)
    .sort((a, b) => new Date(b.takenAt) - new Date(a.takenAt));
  if (!earlier.length) return null;
  const today = localDateKey(new Date(current.takenAt));
  return earlier.find((s) => localDateKey(new Date(s.takenAt)) < today) || earlier[0];
}

function priced(listings) {
  return listings
    .filter((l) => !isPlaceholder(l) && l.priceCents != null)
    .map((l) => l.priceCents)
    .sort((a, b) => a - b);
}

export function groupStats(listings, groupOf, opts = {}) {
  const buckets = new Map();
  for (const l of listings || []) {
    const g = groupOf(l.section);
    const key = groupKey(g);
    if (!buckets.has(key)) buckets.set(key, { level: g.level, view: g.view, items: [] });
    buckets.get(key).items.push(l);
  }
  const out = new Map();
  for (const [key, { level, view, items }] of buckets) {
    const prices = priced(items);
    const known = items.filter((l) => l.ticketCount != null);
    out.set(key, {
      level,
      view,
      count: items.length,
      lowCents: prices.length ? prices[0] : null,
      medianCents: prices.length ? median(prices) : null,
      highCents: prices.length ? prices[prices.length - 1] : null,
      flagged: items.filter(isPlaceholder).length,
      soldOut: items.every((l) => l.soldOut === true),
      ticketsLeft: opts.layout === 'tiers' ? known.reduce((s, l) => s + l.ticketCount, 0) : null,
      sections: [...new Set(items.map((l) => l.section))],
    });
  }
  return out;
}

export function goneNew(prevListings, currListings, groupOf) {
  const r = { gone: new Map(), added: new Map(), goneTotal: 0, addedTotal: 0 };
  if (!prevListings || !prevListings.length) return r;
  const ids = (ls) => new Map(ls.filter((l) => l.listingId != null).map((l) => [l.listingId, l]));
  const prev = ids(prevListings);
  const curr = ids(currListings || []);
  const bump = (map, l, field) => {
    const k = groupKey(groupOf(l.section));
    map.set(k, (map.get(k) || 0) + 1);
    r[field]++;
  };
  for (const [id, l] of prev) if (!curr.has(id)) bump(r.gone, l, 'goneTotal');
  for (const [id, l] of curr) if (!prev.has(id)) bump(r.added, l, 'addedTotal');
  return r;
}

export function cellDelta(curr, prev) {
  if (!curr || !prev || curr.medianCents == null || prev.medianCents == null) return null;
  return {
    medianDeltaCents: curr.medianCents - prev.medianCents,
    lowDeltaCents: curr.lowCents == null || prev.lowCents == null ? null : curr.lowCents - prev.lowCents,
    medianPct: ((curr.medianCents - prev.medianCents) / prev.medianCents) * 100,
  };
}

export function groupSeries(snapshots, startsAt, quantity, groupOf, key) {
  const start = new Date(startsAt).getTime();
  const out = [];
  for (const s of snapshots) {
    if (s.quantity !== quantity || s.status === 'empty') continue;
    const cell = groupStats(s.listings, groupOf).get(key);
    if (!cell) continue;
    out.push({
      takenAt: s.takenAt,
      daysOut: (start - new Date(s.takenAt).getTime()) / DAY_MS,
      lowCents: cell.lowCents,
      medianCents: cell.medianCents,
      count: cell.count,
    });
  }
  return out;
}

export const levelOnly = (groupOf) => (section) => ({ level: groupOf(section).level, view: VIEWS.ALL });
