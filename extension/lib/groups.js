// Pure grouping: maps a listing's section to {level, view} using the seat map.
export const LEVELS = ['Floor', 'Lower', 'Middle', 'Upper', 'Balcony', 'Other'];
export const VIEWS = {
  FACING: 'Facing stage',
  SIDE_FAR: 'Side, far',
  SIDE_NEAR: 'Side, near',
  BEHIND: 'Beside/behind stage',
  FRONT: 'Front',
  MIDDLE: 'Middle',
  BACK: 'Back',
  ALL: 'All',
  NOT_ON_MAP: 'Not on map',
};
export const SEATED_VIEWS = [VIEWS.BEHIND, VIEWS.SIDE_NEAR, VIEWS.SIDE_FAR, VIEWS.FACING];
export const FLOOR_VIEWS = [VIEWS.FRONT, VIEWS.MIDDLE, VIEWS.BACK, VIEWS.NOT_ON_MAP];

export const ANGLE_FACING = 30;
export const ANGLE_SIDE_FAR = 75;
export const ANGLE_SIDE_NEAR = 110;
export const FLOOR_RING_FACTOR = 0.9;

const ALIASES = { 'pitgeneraladmission': 'pit' };
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function levelForName(section) {
  const s = String(section ?? '').trim();
  const m = s.match(/^(\d)\d{2}(?!\d)/);
  if (m) {
    if (m[1] === '1') return 'Lower';
    if (m[1] === '2') return 'Middle';
    if (m[1] !== '0') return 'Upper';
  }
  if (/floor|general admission|\bga\b|\bpit\b/i.test(s)) return 'Floor';
  if (/balcony|mezzanine|upper/i.test(s)) return 'Balcony';
  return 'Other';
}

/** Ticket types for the home compare chart: the whole show, then levels with Floor split into standing and seated. */
export const SEAT_TYPES = ['All seats', 'Floor GA', 'Floor seated', 'Lower', 'Middle', 'Upper', 'Balcony', 'Other'];
const FLOOR_GA = /general admission|\bga\b|\bpit\b|standing|^\s*floor\s*$/i;

/** Compare-chart types a listing counts in: always 'All seats', plus its level (Floor as 'Floor GA' or 'Floor seated'). */
export function seatTypesFor(level, section) {
  if (level !== 'Floor') return ['All seats', level];
  return ['All seats', FLOOR_GA.test(String(section ?? '')) ? 'Floor GA' : 'Floor seated'];
}

// Normalized-label index per sections object, built once (matchLabel runs per listing, per snapshot, per pass).
const indexCache = new WeakMap();
function labelIndex(sections) {
  const key = sections || {};
  let idx = indexCache.get(key);
  if (!idx) {
    const byNorm = new Map(); // normalized label -> labels (in map order)
    for (const l of Object.keys(key)) {
      const n = norm(l);
      if (!byNorm.has(n)) byNorm.set(n, []);
      byNorm.get(n).push(l);
    }
    idx = { byNorm };
    indexCache.set(key, idx);
  }
  return idx;
}

export function matchLabel(section, sections) {
  const { byNorm } = labelIndex(sections);
  const s = String(section ?? '').trim();
  if (!s) return null;
  if (sections && Object.prototype.hasOwnProperty.call(sections, s)) return s;
  const n = norm(s);
  if (byNorm.has(n)) return byNorm.get(n)[0];
  if (ALIASES[n] && byNorm.has(ALIASES[n])) return byNorm.get(ALIASES[n])[0];
  const m = s.match(/^([A-Za-z]{2,})(\d+)$/);
  if (m) {
    const found = new Set();
    for (let i = 0; i < m[1].length; i++) {
      const cand = norm(m[1].slice(0, i) + m[1].slice(i + 1) + m[2]);
      for (const l of byNorm.get(cand) || []) found.add(l);
    }
    if (found.size === 1) return [...found][0];
  }
  return null;
}

export function prepareMap(seatMap) {
  if (!seatMap || !seatMap.sections) return null;
  const sections = seatMap.sections;
  const entries = Object.entries(sections);
  const stage = seatMap.stage ? [seatMap.stage.x, seatMap.stage.y] : null;
  const ones = entries.filter(([l]) => /^1\d\d$/.test(l));
  const basis = ones.length ? ones : entries;
  const center = basis.length
    ? [basis.reduce((t, [, p]) => t + p[0], 0) / basis.length, basis.reduce((t, [, p]) => t + p[1], 0) / basis.length]
    : null;

  const ang = (p) => Math.atan2(p[1] - center[1], p[0] - center[0]);
  const angDiff = (a, b) => {
    const d = Math.abs(a - b) % (2 * Math.PI);
    return d > Math.PI ? 2 * Math.PI - d : d;
  };
  const ring = new Set();
  if (center && ones.length) {
    for (const [l, p] of entries) {
      const a = ang(p);
      let best = null;
      let bestD = Infinity;
      for (const [, q] of ones) {
        const d = angDiff(a, ang(q));
        if (d < bestD) { bestD = d; best = q; }
      }
      if (dist(p, center) < FLOOR_RING_FACTOR * dist(best, center)) ring.add(l);
    }
  }

  let depth = null;
  if (stage) {
    const ds = [...ring].filter((l) => l !== 'STAGE' && l !== 'MIX').map((l) => dist(sections[l], stage));
    if (ds.length) depth = { min: Math.min(...ds), max: Math.max(...ds) };
  }
  return { sections, stage, center, ring, depth };
}

function seatedView(p, pos) {
  const a = [p.center[0] - p.stage[0], p.center[1] - p.stage[1]];
  const b = [pos[0] - p.stage[0], pos[1] - p.stage[1]];
  const la = Math.hypot(...a);
  const lb = Math.hypot(...b);
  if (!la || !lb) return VIEWS.FACING;
  const cos = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (la * lb)));
  const deg = (Math.acos(cos) * 180) / Math.PI;
  if (deg < ANGLE_FACING) return VIEWS.FACING;
  if (deg < ANGLE_SIDE_FAR) return VIEWS.SIDE_FAR;
  if (deg < ANGLE_SIDE_NEAR) return VIEWS.SIDE_NEAR;
  return VIEWS.BEHIND;
}

function floorView(p, pos) {
  if (!p.stage || !p.depth) return VIEWS.ALL;
  const { min, max } = p.depth;
  if (max === min) return VIEWS.MIDDLE;
  const t = (dist(pos, p.stage) - min) / (max - min);
  if (t < 1 / 3) return VIEWS.FRONT;
  if (t < 2 / 3) return VIEWS.MIDDLE;
  return VIEWS.BACK;
}

export function groupFor(section, prepared, overrides) {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, section)) return overrides[section];
  const label = prepared ? matchLabel(section, prepared.sections) : null;
  if (!label) {
    return { level: levelForName(section), view: prepared ? VIEWS.NOT_ON_MAP : VIEWS.ALL };
  }
  const pos = prepared.sections[label];
  const level = prepared.ring.has(label) ? 'Floor' : levelForName(section);
  if (level === 'Floor') return { level, view: floorView(prepared, pos) };
  return { level, view: prepared.stage && prepared.center ? seatedView(prepared, pos) : VIEWS.ALL };
}

export const groupKey = ({ level, view }) => `${level}|${view}`;

export function mapForShow(show, allShows) {
  if (show && show.seatMap) return { seatMap: show.seatMap, borrowedFrom: null };
  if (!show || !show.venue) return { seatMap: null, borrowedFrom: null }; // no venue: nothing to match on
  let best = null;
  for (const o of allShows || []) {
    if (o === show || !o.seatMap || !show || o.venue !== show.venue) continue;
    if (!best || (o.seatMapAt || 0) > (best.seatMapAt || 0)) best = o;
  }
  return best ? { seatMap: best.seatMap, borrowedFrom: best } : { seatMap: null, borrowedFrom: null };
}
