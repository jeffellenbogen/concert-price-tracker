// Trend series, show comparison and change summary. Pure functions.
import { localDateKey } from './due.js';
import { LEVELS } from './groups.js';

export const DAY_MS = 86400000;

export function median(sorted) {
  const n = sorted.length;
  const mid = n >> 1;
  return n % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function zoneStats(listings, keysOf = (l) => [l.zone]) {
  const by = {};
  for (const l of listings || []) if (l.priceCents != null) for (const k of keysOf(l)) (by[k] ||= []).push(l.priceCents);
  const out = {};
  for (const [zone, prices] of Object.entries(by)) {
    prices.sort((a, b) => a - b);
    out[zone] = { minCents: prices[0], medianCents: median(prices), count: prices.length };
  }
  return out;
}

function findGaps(snaps) {
  if (snaps.length < 2) return [];
  const have = new Set(snaps.map((s) => localDateKey(new Date(s.takenAt))));
  const first = new Date(snaps[0].takenAt);
  const lastKey = localDateKey(new Date(snaps[snaps.length - 1].takenAt));
  const gaps = [];
  let run = null;
  for (let d = new Date(first.getFullYear(), first.getMonth(), first.getDate(), 12); ; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) {
    const key = localDateKey(d);
    if (key > lastKey) break;
    if (have.has(key)) {
      if (run) gaps.push(run);
      run = null;
    } else if (run) run.toDay = key;
    else run = { fromDay: key, toDay: key };
  }
  return gaps;
}

/** Median/min/count per group over time. keysOf(listing) names the groups a listing counts in (default: its zone). */
export function zoneSeries(snapshots, startsAt, quantity, keysOf) {
  const start = new Date(startsAt).getTime();
  const snaps = snapshots.filter((s) => s.quantity === quantity);
  const zones = {};
  const totals = [];
  for (const s of snaps) {
    const daysOut = (start - new Date(s.takenAt).getTime()) / DAY_MS;
    if (s.status === 'empty') {
      totals.push({ takenAt: s.takenAt, daysOut, count: 0 });
      continue;
    }
    const stats = zoneStats(s.listings, keysOf);
    for (const [zone, st] of Object.entries(stats)) (zones[zone] ||= []).push({ takenAt: s.takenAt, daysOut, ...st });
    const count = (s.listings || []).filter((l) => l.priceCents != null).length;
    totals.push({ takenAt: s.takenAt, daysOut, count });
  }
  return { zones, totals, gaps: findGaps(snaps) };
}

export function compareShows(items, baselineDays) {
  const out = [];
  for (const { show, series } of items) {
    const label = `${show.name} · ${String(show.startsAt).slice(0, 10)}`;
    for (const zone of Object.keys(series.zones)) {
      const pts = series.zones[zone];
      if (!pts.length) continue;
      let base = null;
      let baselineFrom = 'fixed';
      for (const p of pts) {
        const dist = Math.abs(p.daysOut - baselineDays);
        if (dist <= 1 && (!base || dist < Math.abs(base.daysOut - baselineDays))) base = p;
      }
      if (!base) {
        if (pts[0].daysOut > baselineDays) continue; // show still far away: no baseline yet
        base = pts[0];
        baselineFrom = 'first';
      }
      out.push({
        showId: show.id,
        label,
        name: show.name,
        date: String(show.startsAt).slice(0, 10),
        zone,
        baselineFrom,
        points: pts.map((p) => ({ daysOut: p.daysOut, pct: (p.medianCents / base.medianCents) * 100 })),
      });
    }
  }
  return out;
}

export function summarizeChange(prevSnapshot, currSnapshot) {
  const curr = currSnapshot.status === 'empty' ? {} : zoneStats(currSnapshot.listings);
  const prev = prevSnapshot && prevSnapshot.status !== 'empty' ? zoneStats(prevSnapshot.listings) : {};
  return Object.keys(curr)
    .sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b))
    .map((zone) => ({
      zone,
      minCents: curr[zone].minCents,
      deltaCents: prev[zone] ? curr[zone].minCents - prev[zone].minCents : null,
    }));
}
