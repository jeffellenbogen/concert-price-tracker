// Pure helpers for the charts page (dashboard.js keeps only DOM/Chart glue).
import { LEVELS, SEAT_TYPES, VIEWS, SEATED_VIEWS, FLOOR_VIEWS, prepareMap, groupFor, groupKey, levelForName } from './groups.js';
import { isPlaceholder, comparisonSnapshot, goneNew, groupStats, cellDelta } from './stats.js';
import { median, DAY_MS } from './series.js';
import { localDateKey } from './due.js';
export const EXPORT_NUDGE_DAYS = 14;

/** Gap day-ranges ({fromDay,toDay} local date keys) to days-out x-ranges [{from,to}] with from <= to. */
export function gapRanges(gaps, startsAt) {
  const start = new Date(startsAt).getTime();
  const dayStart = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  return (gaps || []).map((g) => {
    const a = (start - dayStart(g.fromDay)) / DAY_MS;
    const b = (start - (dayStart(g.toDay) + DAY_MS)) / DAY_MS;
    return { from: Math.min(a, b), to: Math.max(a, b) };
  });
}

/** Sort table rows by key ('section'|'zone'|'priceCents'); returns a new array. */
export function sortRows(rows, key, dir = 'asc') {
  const m = dir === 'desc' ? -1 : 1;
  return [...rows].sort((x, y) => {
    const a = x[key], b = y[key];
    const c = typeof a === 'number' && typeof b === 'number'
      ? a - b
      : String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true });
    return m * (c || (x.priceCents - y.priceCents) || 0);
  });
}

/** Banner decision: has data and never exported, or last export over 14 days ago. */
export function needsExportNudge(lastExportAt, hasData, now = Date.now()) {
  if (!hasData) return false;
  if (!lastExportAt) return true;
  const t = Date.parse(lastExportAt);
  if (Number.isNaN(t)) return true;
  return now - t > EXPORT_NUDGE_DAYS * DAY_MS;
}

export const RUN_GAP_DAYS = 14;

/** Split shows into {active (incl. paused), finished}. */
export function splitFinished(shows) {
  return { active: shows.filter((s) => s.status !== 'finished'), finished: shows.filter((s) => s.status === 'finished') };
}

/**
 * Group shows into runs: same runLabel together; unlabeled shows chain when same name + venue and each
 * date is within RUN_GAP_DAYS of the previous one. Groups sorted by first date. Does not drop finished shows.
 */
export function groupRuns(shows) {
  const byDate = [...shows].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const labeled = new Map();
  const chains = []; // {key, last, group}
  const out = [];
  for (const s of byDate) {
    if (s.runLabel) {
      if (!labeled.has(s.runLabel)) { const g = { title: s.runLabel, shows: [] }; labeled.set(s.runLabel, g); out.push(g); }
      labeled.get(s.runLabel).shows.push(s);
      continue;
    }
    const t = new Date(s.startsAt).getTime();
    const chain = chains.find((c) => c.name === s.name && c.venue === s.venue && t - c.last <= RUN_GAP_DAYS * DAY_MS);
    if (chain) { chain.group.shows.push(s); chain.last = t; continue; }
    const group = { title: `${s.name} \u00b7 ${s.venue}`, shows: [s] };
    chains.push({ name: s.name, venue: s.venue, last: t, group });
    out.push(group);
  }
  return out.sort((a, b) => a.shows[0].startsAt.localeCompare(b.shows[0].startsAt));
}

const ANY_GROUP = () => ({ level: 'All', view: 'All' });
function priceStats(listings) {
  const prices = (listings || []).filter((l) => !isPlaceholder(l) && l.priceCents != null).map((l) => l.priceCents).sort((a, b) => a - b);
  return prices.length ? { low: prices[0], median: median(prices) } : { low: null, median: null };
}

/** One home-page row's numbers: latest check at the show's quantity vs its comparison check. */
export function showSummary(show, snapshots, now = Date.now()) {
  const daysOut = Math.floor((new Date(show.startsAt).getTime() - now) / DAY_MS);
  const base = { lastTakenAt: null, daysOut, lowCents: null, medianCents: null, listings: 0, lowDeltaCents: null, medianDeltaCents: null, goneTotal: 0, addedTotal: 0, layout: 'listings' };
  const mine = (snapshots || []).filter((s) => s.quantity === show.quantity);
  const latest = mine.reduce((best, s) => (!best || new Date(s.takenAt) >= new Date(best.takenAt) ? s : best), null);
  if (!latest) return base;
  // Counts and gone/new include placeholders and sold-out areas (they are listings on the page); only prices exclude them.
  const curr = latest.status === 'empty' ? [] : latest.listings || [];
  const cur = priceStats(curr);
  const out = { ...base, lastTakenAt: latest.takenAt, lowCents: cur.low, medianCents: cur.median, listings: curr.length, layout: latest.layout || 'listings' };
  const prevSnap = latest.status === 'empty' ? null : comparisonSnapshot(mine, latest); // a failed latest check compares to nothing
  if (prevSnap) {
    const prevListings = prevSnap.status === 'empty' ? [] : prevSnap.listings || [];
    const prev = priceStats(prevListings);
    if (cur.low != null && prev.low != null) out.lowDeltaCents = cur.low - prev.low;
    if (cur.median != null && prev.median != null) out.medianDeltaCents = cur.median - prev.median;
    const gn = goneNew(prevListings, curr, ANY_GROUP);
    out.goneTotal = gn.goneTotal;
    out.addedTotal = gn.addedTotal;
  }
  return out;
}

/** Rows for the latest-snapshot table. */
export function latestRows(snapshots, quantity) {
  const snap = [...snapshots].reverse().find((s) => s.quantity === quantity) ?? null;
  if (!snap) return { snap: null, rows: [] };
  return { snap, rows: snap.status === 'empty' ? [] : snap.listings.map((l) => ({ section: l.section, zone: l.zone, row: l.row, priceCents: l.priceCents, soldOut: l.soldOut === true })) };
}

/** Distinct venue names across shows, sorted. */
export function venueNames(shows) {
  return [...new Set(shows.map((s) => s.venue).filter(Boolean))].sort();
}

const SEAT_DASH = [[], [2, 3], [6, 3], [10, 3, 2, 3], [1, 3], [8, 3, 1, 3], [12, 4], [3, 3, 1, 3, 1, 3]];
export const shortDate = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** Legend label for a compare line: "Dec 31 · Lower", with the artist first when the chart mixes artists. */
export function compareLabel(line, { withName = false } = {}) {
  return `${withName ? `${line.name} ` : ''}${shortDate(line.date)} · ${line.zone}`;
}
/** Dash pattern for a compare line: one per seat type (colour is per show). */
export function compareDash(line) {
  return SEAT_DASH[SEAT_TYPES.indexOf(line.zone)] ?? [];
}
/** Time axis unit for a chart: hours when every point is within 2 days of the show, else days. */
export function timeUnit(daysOutValues) {
  return daysOutValues.length > 0 && daysOutValues.every((d) => d <= 2) ? 'hours' : 'days';
}
/** Tooltip time for a point: "3.4 days out", "5 h out" in the last day, "45 min out" in the last hour. */
export function timeOutLabel(daysOut) {
  if (daysOut < 0) return 'started';
  const hours = daysOut * 24;
  if (hours < 1) return `${Math.round(hours * 60)} min out`;
  if (daysOut < 1) return `${Math.round(hours)} h out`;
  return `${daysOut.toFixed(1)} days out`;
}
/** Whether a show is on the compare chart: its saved pick, else on unless finished. */
export function compareShowOn(show, picks) {
  const pick = picks ? picks[show.id] : undefined;
  return typeof pick === 'boolean' ? pick : show.status !== 'finished';
}

/**
 * When a show was last checked, for the home list: tone 'today' (green), 'yesterday' (yellow), 'stale' (red, 2+ days),
 * 'never' (red, no check yet), or 'off' (paused or finished: no color). Days are calendar days on this computer,
 * the same "today" the daily reminder uses.
 */
export function checkedStatus(show, lastTakenAt, now = new Date()) {
  const off = show.status !== 'active';
  if (!lastTakenAt) return { tone: off ? 'off' : 'never', text: 'Not checked yet' };
  const t = new Date(lastTakenAt);
  const time = t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const noon = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
  const days = Math.round((noon(now) - noon(t)) / DAY_MS);
  let tone, text;
  if (localDateKey(t) === localDateKey(now)) { tone = 'today'; text = `Checked today, ${time}`; }
  else if (days === 1) { tone = 'yesterday'; text = `Checked yesterday, ${time}`; }
  else {
    tone = 'stale';
    text = `Checked ${t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time} · ${days} days ago`;
  }
  return { tone: off ? 'off' : tone, text };
}

/** Latest snapshot at the show's quantity and its comparison snapshot (or nulls). */
export function latestAndPrev(show, snapshots) {
  const mine = (snapshots || []).filter((s) => s.quantity === show.quantity);
  const latest = mine.reduce((best, s) => (!best || new Date(s.takenAt) >= new Date(best.takenAt) ? s : best), null);
  return { latest, prev: latest && latest.status !== 'empty' ? comparisonSnapshot(mine, latest) : null };
}
export const listingsOf = (snap) => (!snap || snap.status === 'empty' ? [] : snap.listings || []);

export const TONE_PCT = 1;
const toneFor = (pct) => (pct == null || Number.isNaN(pct) ? 'none' : pct < -TONE_PCT ? 'down' : pct > TONE_PCT ? 'up' : 'flat');
const MERGED_LEVELS = new Set(['Balcony', 'Other']);
const VIEW_ORDER = [...SEATED_VIEWS, VIEWS.FRONT, VIEWS.MIDDLE, VIEWS.BACK, VIEWS.ALL, VIEWS.NOT_ON_MAP];

/**
 * The grouping the grid uses: section -> {level, view}. Balcony/Other (and every level when the map has
 * no stage) collapse to view 'All'. Returns {groupOf, hasViews}.
 */
export function gridGrouping(seatMap, overrides) {
  const prepared = prepareMap(seatMap);
  const hasViews = !!(prepared && prepared.stage);
  const groupOf = (section) => {
    const g = groupFor(section, prepared, overrides);
    return !hasViews || MERGED_LEVELS.has(g.level) ? { level: g.level, view: VIEWS.ALL } : g;
  };
  return { groupOf, hasViews };
}

/**
 * Arena grid for the latest check at the show's quantity: rows in LEVELS order (only levels present),
 * each with cells {view, key, cell, delta, tone, thin}. Floor: Front/Middle/Back, seated: SEATED_VIEWS,
 * Balcony/Other or no stage: one 'All' cell. Views outside those (e.g. 'Not on map') trail, only when non-empty.
 */
export function gridModel(show, snapshots, seatMap, overrides) {
  const { groupOf, hasViews } = gridGrouping(seatMap, overrides);
  const { latest, prev } = latestAndPrev(show, snapshots);
  const curr = listingsOf(latest);
  const stats = groupStats(curr, groupOf);
  const prevStats = prev ? groupStats(listingsOf(prev), groupOf) : null;
  const rows = [];
  for (const level of LEVELS) {
    const present = [...stats.values()].filter((c) => c.level === level);
    if (!present.length) continue;
    const base = !hasViews || MERGED_LEVELS.has(level) ? [VIEWS.ALL]
      : level === 'Floor' ? FLOOR_VIEWS.filter((v) => v !== VIEWS.NOT_ON_MAP) : SEATED_VIEWS;
    const extra = present.map((c) => c.view).filter((v) => !base.includes(v))
      .sort((a, b) => VIEW_ORDER.indexOf(a) - VIEW_ORDER.indexOf(b));
    const cells = [...base, ...extra].map((view) => {
      const key = groupKey({ level, view });
      const cell = stats.get(key) || null;
      const delta = cell && prevStats ? cellDelta(cell, prevStats.get(key)) : null;
      return { view, key, cell, delta, tone: toneFor(delta ? delta.medianPct : null), thin: !!cell && cell.count <= 2 };
    });
    rows.push({ level, cells });
  }
  return { rows, flagged: curr.filter(isPlaceholder).length, hasViews, groupOf };
}

/** Tier shows: each area is its own group, keyed by name (two balconies stay apart). */
export const tierGroupOf = (section) => ({ level: levelForName(section), view: String(section ?? '') });

/** One row per GA area in page order: {area, key, lowCents, ticketsLeft (null = unknown), soldOut, lowDeltaCents, tone}. */
export function tierModel(show, snapshots) {
  const { latest, prev } = latestAndPrev(show, snapshots);
  const curr = listingsOf(latest);
  const stats = groupStats(curr, tierGroupOf, { layout: 'tiers' });
  const prevStats = prev ? groupStats(listingsOf(prev), tierGroupOf, { layout: 'tiers' }) : null;
  const out = [];
  const seen = new Set();
  for (const l of curr) {
    const key = groupKey(tierGroupOf(l.section));
    if (seen.has(key)) continue;
    seen.add(key);
    const c = stats.get(key);
    const items = curr.filter((x) => x.section === l.section);
    const p = prevStats?.get(key);
    const lowDeltaCents = c.lowCents != null && p && p.lowCents != null ? c.lowCents - p.lowCents : null;
    out.push({
      area: l.section,
      key,
      lowCents: c.lowCents,
      ticketsLeft: items.some((x) => x.ticketCount != null) ? c.ticketsLeft : null,
      soldOut: c.soldOut,
      lowDeltaCents,
      tone: toneFor(lowDeltaCents == null ? null : (lowDeltaCents / p.lowCents) * 100),
    });
  }
  return out;
}

/** Every {level, view} a section can be moved to by hand. */
export function moveTargets() {
  return LEVELS.flatMap((level) => (level === 'Floor' ? FLOOR_VIEWS.filter((v) => v !== VIEWS.NOT_ON_MAP)
    : MERGED_LEVELS.has(level) ? [VIEWS.ALL] : SEATED_VIEWS).map((view) => ({ level, view })));
}

/** Per-section rows for a group's detail table, sorted by section: {section, count, lowCents, medianCents, medianDeltaCents, flagged}. */
export function sectionRows(currListings, prevListings, sections) {
  const want = new Set(sections);
  const bySection = (s) => ({ level: s, view: '' });
  const curr = groupStats((currListings || []).filter((l) => want.has(l.section)), bySection);
  const prev = groupStats((prevListings || []).filter((l) => want.has(l.section)), bySection);
  return [...curr.values()]
    .map((c) => ({
      section: c.level,
      count: c.count,
      lowCents: c.lowCents,
      medianCents: c.medianCents,
      medianDeltaCents: cellDelta(c, prev.get(groupKey({ level: c.level, view: '' })))?.medianDeltaCents ?? null,
      flagged: c.flagged,
    }))
    .sort((a, b) => String(a.section).localeCompare(String(b.section), undefined, { numeric: true }));
}
