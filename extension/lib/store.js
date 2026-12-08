let dbName = 'ticket-tracker';
let dbPromise = null;
const DB_VERSION = 2;

/** Test-only: switch to a different database (e.g. a fresh one per test). */
export function setDatabaseName(name) {
  if (dbPromise) dbPromise.then(db => db.close()).catch(() => {});
  dbPromise = null;
  dbName = name;
}

// v1: shows, snapshots (with rawHtml), listings, settings.
// v2: rawHtml moves to its own `raw` store ({snapshotId, html}) so snapshot reads stay small;
//     snapshots get a [showId, takenAt] index for cheap "latest" lookups.
function upgrade(db, t, oldVersion) {
  if (oldVersion < 1) {
    const shows = db.createObjectStore('shows', { keyPath: 'id', autoIncrement: true });
    shows.createIndex('siteEvent', ['site', 'eventId'], { unique: true });
    const snaps = db.createObjectStore('snapshots', { keyPath: 'id', autoIncrement: true });
    snaps.createIndex('showId', 'showId');
    const lst = db.createObjectStore('listings', { keyPath: 'id', autoIncrement: true });
    lst.createIndex('snapshotId', 'snapshotId');
    lst.createIndex('showId', 'showId');
    db.createObjectStore('settings', { keyPath: 'key' });
  }
  if (oldVersion < 2) {
    const raw = db.createObjectStore('raw', { keyPath: 'snapshotId' });
    const snaps = t.objectStore('snapshots');
    snaps.createIndex('showTaken', ['showId', 'takenAt']);
    // Move any v1 rawHtml out of the snapshot records.
    snaps.openCursor().onsuccess = (e) => {
      const c = e.target.result;
      if (!c) return;
      if ('rawHtml' in c.value) {
        const { rawHtml, ...rest } = c.value;
        if (typeof rawHtml === 'string' && rawHtml) raw.put({ snapshotId: rest.id, html: rawHtml });
        c.update(rest);
      }
      c.continue();
    };
  }
}

function openDb() {
  if (dbPromise) return dbPromise;
  let failed = false;
  const p = new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(dbName, DB_VERSION);
    req.onupgradeneeded = (e) => upgrade(req.result, req.transaction, e.oldVersion);
    req.onsuccess = () => {
      const db = req.result;
      if (failed) { db.close(); return; } // we already gave up on this request
      // Another page wants to upgrade the database: get out of its way, reopen on next use.
      db.onversionchange = () => {
        db.close();
        if (dbPromise === p) dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => { failed = true; reject(req.error); };
    req.onblocked = () => {
      failed = true;
      reject(new Error('The tracker database is open in an older page. Close other Ticket Tracker tabs and try again.'));
    };
  });
  dbPromise = p;
  p.catch(() => { if (dbPromise === p) dbPromise = null; });
  return p;
}

const wrap = req => new Promise((res, rej) => {
  req.onsuccess = () => res(req.result);
  req.onerror = () => rej(req.error);
});

// Run fn(stores) inside one transaction; resolves with fn's result after commit.
async function tx(names, mode, fn) {
  const db = await openDb();
  const t = db.transaction(names, mode);
  const done = new Promise((res, rej) => {
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
  let out;
  try {
    out = await fn(Object.fromEntries(names.map(n => [n, t.objectStore(n)])));
  } catch (err) {
    done.catch(() => {});
    try { t.abort(); } catch { /* already finished */ }
    throw err;
  }
  await done;
  return out;
}

const DEFAULT_SETTINGS = { reminderTime: '09:00', reminderOn: true, compareMetric: 'median', groupOverrides: {}, lastExportAt: null, compareTypes: ['All seats'], compareShowPicks: {} };

export async function watchShow({ site = 'stubhub', eventId, url, name, venue, city, startsAt, quantity = 2, runLabel = null }) {
  return tx(['shows'], 'readwrite', async ({ shows }) => {
    const existing = await wrap(shows.index('siteEvent').get([site, eventId]));
    if (existing) return { show: existing, created: false };
    const show = { site, eventId, url, name, venue, city, startsAt, quantity, status: 'active', runLabel, addedAt: new Date().toISOString() };
    show.id = await wrap(shows.add(show));
    return { show, created: true };
  });
}

export const getShows = () => tx(['shows'], 'readonly', ({ shows }) => wrap(shows.getAll()));
export const getShow = id => tx(['shows'], 'readonly', ({ shows }) => wrap(shows.get(id)));
export const getShowByEventId = eventId =>
  tx(['shows'], 'readonly', async ({ shows }) => (await wrap(shows.getAll())).find(s => s.eventId === eventId));

export function updateShow(id, patch) {
  return tx(['shows'], 'readwrite', async ({ shows }) => {
    const cur = await wrap(shows.get(id));
    if (!cur) return undefined;
    const next = { ...cur, ...patch, id: cur.id };
    await wrap(shows.put(next));
    return next;
  });
}

/** Delete a show with all its snapshots, raw HTML and listings, atomically. */
export function removeShow(id) {
  return tx(['shows', 'snapshots', 'listings', 'raw'], 'readwrite', async ({ shows, snapshots, listings, raw }) => {
    for (const l of await wrap(listings.index('showId').getAll(id))) await wrap(listings.delete(l.id));
    for (const sn of await wrap(snapshots.index('showId').getAll(id))) {
      await wrap(raw.delete(sn.id));
      await wrap(snapshots.delete(sn.id));
    }
    await wrap(shows.delete(id));
  });
}

// Key range over one show's [showId, takenAt] index entries, optionally only those strictly before `before`.
const showRange = (showId, before) => before == null
  ? globalThis.IDBKeyRange.bound([showId], [showId, []])
  : globalThis.IDBKeyRange.bound([showId], [showId, before], false, true);

/** Walk one show's snapshots newest-first; resolve with the first record that matches (or null). */
function newest(snapshots, showId, { before, match } = {}) {
  return new Promise((resolve, reject) => {
    const req = snapshots.index('showTaken').openCursor(showRange(showId, before), 'prev');
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve(null);
      if (!match || match(c.value)) return resolve(c.value);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

const stripListing = ({ id, snapshotId, showId, ...rest }) => rest;
const withListings = async (listings, snap) =>
  snap && { ...snap, listings: (await wrap(listings.index('snapshotId').getAll(snap.id))).map(stripListing) };

/**
 * Save a snapshot. If the show's latest snapshot is under 60 s from takenAt, nothing is written and
 * that existing snapshot is returned with `deduped: true`.
 */
export function saveSnapshot({ showId, takenAt, quantity, listings, rawHtml, layout = 'listings' }) {
  return tx(['snapshots', 'listings', 'raw'], 'readwrite', async ({ snapshots, listings: ls, raw }) => {
    const latest = await newest(snapshots, showId);
    if (latest && Math.abs(Date.parse(takenAt) - Date.parse(latest.takenAt)) < 60000) {
      return { ...(await withListings(ls, latest)), deduped: true };
    }
    const snap = { showId, takenAt, quantity, status: listings.length ? 'ok' : 'empty', layout, listingCount: listings.length };
    snap.id = await wrap(snapshots.add(snap));
    if (typeof rawHtml === 'string' && rawHtml) await wrap(raw.put({ snapshotId: snap.id, html: rawHtml }));
    for (const l of listings) await wrap(ls.add({ ...l, snapshotId: snap.id, showId }));
    return { ...snap, listings: listings.map(l => ({ ...l })) };
  });
}

/** All of a show's snapshots (oldest first) with their listings; no raw HTML. */
export function getSnapshots(showId) {
  return tx(['snapshots', 'listings'], 'readonly', async ({ snapshots, listings }) => {
    const snaps = await wrap(snapshots.index('showTaken').getAll(showRange(showId)));
    for (const s of snaps) s.listings = (await wrap(listings.index('snapshotId').getAll(s.id))).map(stripListing);
    return snaps;
  });
}

/** The show's newest snapshot at this quantity (optionally strictly before an ISO time), with listings; or null. */
export function getLatestSnapshot(showId, quantity, { before } = {}) {
  return tx(['snapshots', 'listings'], 'readonly', async ({ snapshots, listings }) =>
    (await withListings(listings, await newest(snapshots, showId, { before, match: (s) => s.quantity === quantity }))) ?? null);
}

/** { showId: takenAt of its newest snapshot } for every show that has one. */
export function lastTakenAtByShow() {
  return tx(['shows', 'snapshots'], 'readonly', async ({ shows, snapshots }) => {
    const out = {};
    for (const id of await wrap(shows.getAllKeys())) {
      const s = await newest(snapshots, id);
      if (s) out[id] = s.takenAt;
    }
    return out;
  });
}

export function getSettings() {
  return tx(['settings'], 'readonly', async ({ settings }) => {
    const out = { ...DEFAULT_SETTINGS, groupOverrides: {} };
    for (const r of await wrap(settings.getAll())) out[r.key] = r.value;
    return out;
  });
}

export function saveSettings(patch) {
  return tx(['settings'], 'readwrite', async ({ settings }) => {
    for (const [key, value] of Object.entries(patch)) await wrap(settings.put({ key, value }));
  }).then(getSettings);
}

/**
 * The export file as a list of string pieces (join them, or hand them to `new Blob(parts)`), so no
 * single giant string is ever built. Format: { format, version, exportedAt, shows, snapshots
 * (each with its rawHtml), listings, settings }.
 */
export function exportParts({ version }) {
  return tx(['shows', 'snapshots', 'listings', 'settings', 'raw'], 'readonly', async s => {
    const settings = { ...DEFAULT_SETTINGS };
    for (const r of await wrap(s.settings.getAll())) settings[r.key] = r.value;
    const parts = [
      `{"format":"ticket-tracker","version":${JSON.stringify(version)},"exportedAt":${JSON.stringify(new Date().toISOString())},"shows":`,
      JSON.stringify(await wrap(s.shows.getAll())),
      ',"snapshots":[',
    ];
    const snaps = await wrap(s.snapshots.getAll());
    for (let i = 0; i < snaps.length; i++) {
      const raw = await wrap(s.raw.get(snaps[i].id));
      parts.push((i ? ',' : '') + JSON.stringify({ ...snaps[i], rawHtml: raw ? raw.html : '' }));
    }
    parts.push('],"listings":[');
    const listings = await wrap(s.listings.getAll());
    for (let i = 0; i < listings.length; i += 1000) {
      parts.push((i ? ',' : '') + listings.slice(i, i + 1000).map(l => JSON.stringify(l)).join(','));
    }
    parts.push(`],"settings":${JSON.stringify(settings)}}`);
    return parts;
  });
}

/** The export as a parsed object (tests and small data). */
export async function exportAll({ version }) {
  return JSON.parse((await exportParts({ version })).join(''));
}

export async function importAll(data) {
  if (!data || data.format !== 'ticket-tracker') throw new Error('Not a ticket-tracker export file');
  return tx(['shows', 'snapshots', 'listings', 'settings', 'raw'], 'readwrite', async s => {
    let addedShows = 0, addedSnaps = 0, skipped = 0;
    const showMap = new Map();
    for (const { id, ...show } of data.shows ?? []) {
      const existing = await wrap(s.shows.index('siteEvent').get([show.site, show.eventId]));
      if (existing) { showMap.set(id, existing.id); skipped++; continue; }
      showMap.set(id, await wrap(s.shows.add(show)));
      addedShows++;
    }
    const byOldSnap = new Map();
    for (const l of data.listings ?? []) {
      if (!byOldSnap.has(l.snapshotId)) byOldSnap.set(l.snapshotId, []);
      byOldSnap.get(l.snapshotId).push(l);
    }
    const takenByShow = new Map(); // showId -> Set of takenAt already present (read once per show)
    for (const { id, rawHtml, ...snap } of data.snapshots ?? []) {
      const showId = showMap.get(snap.showId);
      if (showId === undefined) { skipped++; continue; }
      if (!takenByShow.has(showId)) {
        takenByShow.set(showId, new Set((await wrap(s.snapshots.index('showId').getAll(showId))).map(x => x.takenAt)));
      }
      const taken = takenByShow.get(showId);
      if (taken.has(snap.takenAt)) { skipped++; continue; }
      const newId = await wrap(s.snapshots.add({ ...snap, showId }));
      taken.add(snap.takenAt);
      if (typeof rawHtml === 'string' && rawHtml) await wrap(s.raw.put({ snapshotId: newId, html: rawHtml }));
      for (const { id: _i, ...l } of byOldSnap.get(id) ?? []) await wrap(s.listings.add({ ...l, snapshotId: newId, showId }));
      addedSnaps++;
    }
    const incoming = data.settings?.groupOverrides;
    if (incoming && typeof incoming === 'object') {
      const row = await wrap(s.settings.get('groupOverrides'));
      const local = row?.value ?? {};
      const merged = { ...incoming, ...local }; // local venues win
      await wrap(s.settings.put({ key: 'groupOverrides', value: merged }));
    }
    return { shows: addedShows, snapshots: addedSnaps, skipped };
  });
}
