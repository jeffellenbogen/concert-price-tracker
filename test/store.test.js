import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../extension/lib/store.js';

let n = 0;
const fresh = () => store.setDatabaseName('t' + n++);
const meta = (o = {}) => ({ eventId: '100', url: 'u', name: 'N', venue: 'PIT', city: 'C', startsAt: '2027-01-09T19:30:00-05:00', ...o });
const L = (o = {}) => ({ listingId: 'a', section: '101', zone: 'Lower', row: '1', seats: '1-2', ticketCount: 2, priceCents: 10000, previousPriceCents: null, dealScore: null, tags: [], ...o });

test('watch twice -> same id, created false', async () => {
  fresh();
  const a = await store.watchShow(meta());
  const b = await store.watchShow(meta());
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.show.id, b.show.id);
  assert.equal(a.show.status, 'active');
  assert.equal(a.show.quantity, 2);
  assert.equal((await store.getShows()).length, 1);
  assert.equal((await store.getShowByEventId('100')).id, a.show.id);
});

test('updateShow patches', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  await store.updateShow(show.id, { status: 'paused' });
  assert.equal((await store.getShow(show.id)).status, 'paused');
});

test('empty snapshot and ok snapshot with listings', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  const e = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [], rawHtml: '' });
  assert.equal(e.status, 'empty');
  const o = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-02T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '' });
  assert.equal(o.status, 'ok');
  assert.equal(o.listingCount, 1);
  const snaps = await store.getSnapshots(show.id);
  assert.deepEqual(snaps.map(s => s.id), [e.id, o.id]);
  assert.equal(snaps[1].listings[0].priceCents, 10000);
  assert.deepEqual(await store.lastTakenAtByShow(), { [show.id]: '2026-12-02T00:00:00Z' });
});

test('second save within 60s returns existing', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  const a = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '' });
  const b = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:30Z', quantity: 2, listings: [], rawHtml: '' });
  assert.equal(b.id, a.id);
  assert.equal((await store.getSnapshots(show.id)).length, 1);
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:01:30Z', quantity: 2, listings: [], rawHtml: '' });
  assert.equal((await store.getSnapshots(show.id)).length, 2);
});

test('settings defaults and merge', async () => {
  fresh();
  assert.deepEqual(await store.getSettings(), { reminderTime: '09:00', reminderOn: true, compareMetric: 'median', groupOverrides: {}, lastExportAt: null, compareTypes: ['All seats'], compareShowPicks: {} });
  await store.saveSettings({ reminderTime: '10:30' });
  const s = await store.getSettings();
  assert.equal(s.reminderTime, '10:30');
  assert.equal(s.compareMetric, 'median');
});

test('export -> fresh DB import -> same counts; re-import all skipped; bad format throws', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L(), L({ listingId: 'b' })], rawHtml: 'x' });
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-02T00:00:00Z', quantity: 2, listings: [L()], rawHtml: 'y' });
  const data = await store.exportAll({ version: '0.1.0' });
  assert.equal(data.format, 'ticket-tracker');
  assert.equal(data.version, '0.1.0');
  assert.equal(data.shows.length, 1);
  assert.equal(data.snapshots.length, 2);
  assert.equal(data.listings.length, 3);

  fresh();
  const r = await store.importAll(data);
  assert.deepEqual(r, { shows: 1, snapshots: 2, skipped: 0 });
  const [s] = await store.getShows();
  const snaps = await store.getSnapshots(s.id);
  assert.deepEqual(snaps.map(x => x.listings.length), [2, 1]);

  const r2 = await store.importAll(data);
  assert.equal(r2.shows, 0);
  assert.equal(r2.snapshots, 0);
  assert.equal(r2.skipped, 3);
  assert.equal((await store.getSnapshots(s.id)).length, 2);

  await assert.rejects(() => store.importAll({ format: 'other' }));
});

test('saveSnapshot keeps layout; defaults to listings', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  const a = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '', layout: 'tiers' });
  const b = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-02T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '' });
  assert.equal(a.layout, 'tiers');
  assert.equal(b.layout, 'listings');
  assert.deepEqual((await store.getSnapshots(show.id)).map((x) => x.layout), ['tiers', 'listings']);
});

test('a throw inside a transaction aborts it: nothing written', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  await assert.rejects(() => store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L(), L({ tags: () => {} })], rawHtml: '' }));
  assert.equal((await store.getSnapshots(show.id)).length, 0);
  assert.deepEqual(await store.lastTakenAtByShow(), {});
});

test('groupOverrides import merge, local wins', async () => {
  fresh();
  const mine = { x: { level: 'Lower', view: 'All' } };
  await store.saveSettings({ groupOverrides: { A: mine }, reminderTime: '07:00' });
  const base = { format: 'ticket-tracker', shows: [], snapshots: [], listings: [] };
  const theirs = { A: { x: { level: 'Upper', view: 'All' } }, B: { y: { level: 'Middle', view: 'All' } } };
  await store.importAll({ ...base, settings: { reminderTime: '12:00', groupOverrides: theirs } });
  const s = await store.getSettings();
  assert.deepEqual(s.groupOverrides, { A: mine, B: theirs.B });
  assert.equal(s.reminderTime, '07:00');
});

test('zoneOverrides in an import file is ignored without error', async () => {
  fresh();
  const base = { format: 'ticket-tracker', shows: [], snapshots: [], listings: [] };
  await store.importAll({ ...base, settings: { zoneOverrides: { A: { x: 'Lower' } } } });
  const s = await store.getSettings();
  assert.equal('zoneOverrides' in s, false);
  assert.deepEqual(s.groupOverrides, {});
});

test('import into non-empty DB with clashing ids attaches rows correctly', async () => {
  fresh();
  const a = (await store.watchShow(meta({ eventId: 'E1' }))).show;
  await store.saveSnapshot({ showId: a.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L({ listingId: 'src1', priceCents: 111 })], rawHtml: '' });
  const data = await store.exportAll({ version: '0.1.0' });

  fresh();
  const z = (await store.watchShow(meta({ eventId: 'OTHER' }))).show;
  await store.saveSnapshot({ showId: z.id, takenAt: '2026-12-05T00:00:00Z', quantity: 2, listings: [L({ listingId: 'loc', priceCents: 999 })], rawHtml: '' });
  assert.equal(z.id, a.id); // ids really clash
  const r = await store.importAll(data);
  assert.deepEqual(r, { shows: 1, snapshots: 1, skipped: 0 });
  const imported = await store.getShowByEventId('E1');
  assert.notEqual(imported.id, z.id);
  const mine = await store.getSnapshots(imported.id);
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].listings.map(l => l.listingId), ['src1']);
  const theirs = await store.getSnapshots(z.id);
  assert.equal(theirs.length, 1);
  assert.deepEqual(theirs[0].listings.map(l => l.listingId), ['loc']);
});

test('removeShow deletes show, snapshots and listings only for that show', async () => {
  fresh();
  const { show: a } = await store.watchShow(meta());
  const { show: b } = await store.watchShow(meta({ eventId: '200' }));
  for (const sh of [a, b]) {
    await store.saveSnapshot({ showId: sh.id, takenAt: '2026-12-01T10:00:00Z', quantity: 2, listings: [L(), L({ listingId: 'b' })] });
  }
  await store.removeShow(a.id);
  assert.deepEqual((await store.getShows()).map(s => s.id), [b.id]);
  assert.equal((await store.getSnapshots(a.id)).length, 0);
  const left = await store.getSnapshots(b.id);
  assert.equal(left.length, 1);
  assert.equal(left[0].listings.length, 2);
  const all = await store.exportAll({ version: 't' });
  assert.equal(all.listings.length, 2);
  assert.equal(all.snapshots.length, 1);
});

// ---- v2: raw HTML in its own store, cheap latest lookups, streamed export ----

const rawReq = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const openRaw = (name, version) => new Promise((res, rej) => {
  const r = indexedDB.open(name, version);
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.onblocked = () => rej(new Error('blocked'));
});

test('raw HTML is kept out of snapshot reads but comes back in export', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '<div>big</div>' });
  const [snap] = await store.getSnapshots(show.id);
  assert.equal('rawHtml' in snap, false);
  const latest = await store.getLatestSnapshot(show.id, 2);
  assert.equal('rawHtml' in latest, false);
  const data = await store.exportAll({ version: 't' });
  assert.equal(data.snapshots[0].rawHtml, '<div>big</div>');
});

test('export parts join into the same JSON; import puts raw HTML back', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L(), L({ listingId: 'b' })], rawHtml: 'x' });
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-02T00:00:00Z', quantity: 2, listings: [], rawHtml: 'y' });
  const parts = await store.exportParts({ version: '0.1.0' });
  assert.ok(Array.isArray(parts) && parts.length > 3 && parts.every((p) => typeof p === 'string'));
  const data = JSON.parse(parts.join(''));
  assert.equal(data.format, 'ticket-tracker');
  assert.deepEqual(data.snapshots.map((s) => s.rawHtml), ['x', 'y']);
  assert.equal(data.listings.length, 2);
  assert.equal(data.settings.compareMetric, 'median');

  fresh();
  assert.deepEqual(await store.importAll(data), { shows: 1, snapshots: 2, skipped: 0 });
  const again = JSON.parse((await store.exportParts({ version: '0.1.0' })).join(''));
  assert.deepEqual(again.snapshots.map((s) => s.rawHtml), ['x', 'y']);
});

test('import skips duplicates inside the same file too', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '' });
  const data = await store.exportAll({ version: 't' });
  data.snapshots.push({ ...data.snapshots[0], id: 999 });
  fresh();
  assert.deepEqual(await store.importAll(data), { shows: 1, snapshots: 1, skipped: 1 });
});

test('getLatestSnapshot: latest at that quantity, with listings, optional before', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  const { show: other } = await store.watchShow(meta({ eventId: '200' }));
  const save = (showId, takenAt, quantity, price) =>
    store.saveSnapshot({ showId, takenAt, quantity, listings: [L({ priceCents: price })], rawHtml: 'r' });
  await save(show.id, '2026-12-01T00:00:00Z', 2, 100);
  await save(show.id, '2026-12-03T00:00:00Z', 2, 300);
  await save(show.id, '2026-12-04T00:00:00Z', 4, 400);
  await save(other.id, '2026-12-05T00:00:00Z', 2, 500);
  assert.equal((await store.getLatestSnapshot(show.id, 2)).listings[0].priceCents, 300);
  assert.equal((await store.getLatestSnapshot(show.id, 4)).listings[0].priceCents, 400);
  assert.equal(await store.getLatestSnapshot(show.id, 3), null);
  assert.equal((await store.getLatestSnapshot(show.id, 2, { before: '2026-12-03T00:00:00Z' })).listings[0].priceCents, 100);
  assert.equal(await store.getLatestSnapshot(show.id, 2, { before: '2026-12-01T00:00:00Z' }), null);
  assert.deepEqual(await store.lastTakenAtByShow(), { [show.id]: '2026-12-04T00:00:00Z', [other.id]: '2026-12-05T00:00:00Z' });
});

test('dedupe compares with the latest by time and flags the result', async () => {
  fresh();
  const { show } = await store.watchShow(meta());
  // saved out of order: the latest by takenAt is not the last inserted
  await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-05T00:00:00Z', quantity: 2, listings: [L()], rawHtml: '' });
  const old = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [], rawHtml: '' });
  assert.equal(old.deduped, undefined);
  const d = await store.saveSnapshot({ showId: show.id, takenAt: '2026-12-05T00:00:20Z', quantity: 2, listings: [], rawHtml: '' });
  assert.equal(d.deduped, true);
  assert.equal(d.takenAt, '2026-12-05T00:00:00Z');
  assert.equal(d.listings.length, 1);
});

test('removeShow also removes its raw HTML', async () => {
  fresh();
  const { show: a } = await store.watchShow(meta());
  const { show: b } = await store.watchShow(meta({ eventId: '200' }));
  await store.saveSnapshot({ showId: a.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [], rawHtml: 'A' });
  await store.saveSnapshot({ showId: b.id, takenAt: '2026-12-01T00:00:00Z', quantity: 2, listings: [], rawHtml: 'B' });
  await store.removeShow(a.id);
  const data = await store.exportAll({ version: 't' });
  assert.deepEqual(data.snapshots.map((s) => s.rawHtml), ['B']);
  const name = 'raw-check-' + n;
  store.setDatabaseName(name);
  await store.getShows();
  const db = await openRaw(name);
  assert.ok(db.objectStoreNames.contains('raw'));
  db.close();
});

test('v1 database migrates: rawHtml moves out of snapshots into the raw store', async () => {
  const name = 'v1-migrate';
  const v1 = await new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      const shows = db.createObjectStore('shows', { keyPath: 'id', autoIncrement: true });
      shows.createIndex('siteEvent', ['site', 'eventId'], { unique: true });
      const snaps = db.createObjectStore('snapshots', { keyPath: 'id', autoIncrement: true });
      snaps.createIndex('showId', 'showId');
      const lst = db.createObjectStore('listings', { keyPath: 'id', autoIncrement: true });
      lst.createIndex('snapshotId', 'snapshotId');
      lst.createIndex('showId', 'showId');
      db.createObjectStore('settings', { keyPath: 'key' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const t = v1.transaction(['shows', 'snapshots', 'listings'], 'readwrite');
  const showId = await rawReq(t.objectStore('shows').add({ site: 'stubhub', eventId: '1', name: 'Old', startsAt: '2027-01-01T00:00:00Z', quantity: 2, status: 'active' }));
  const s1 = await rawReq(t.objectStore('snapshots').add({ showId, takenAt: '2026-12-01T00:00:00Z', quantity: 2, status: 'ok', listingCount: 1, rawHtml: '<old-1>' }));
  await rawReq(t.objectStore('snapshots').add({ showId, takenAt: '2026-12-02T00:00:00Z', quantity: 2, status: 'empty', listingCount: 0, rawHtml: '' }));
  await rawReq(t.objectStore('listings').add({ ...L({ priceCents: 777 }), snapshotId: s1, showId }));
  await new Promise((res) => { t.oncomplete = res; });
  v1.close();

  store.setDatabaseName(name);
  const snaps = await store.getSnapshots(showId);
  assert.equal(snaps.length, 2);
  assert.ok(snaps.every((s) => !('rawHtml' in s)));
  assert.equal(snaps[0].listings[0].priceCents, 777);
  assert.equal((await store.getLatestSnapshot(showId, 2)).takenAt, '2026-12-02T00:00:00Z');
  assert.deepEqual(await store.lastTakenAtByShow(), { [showId]: '2026-12-02T00:00:00Z' });

  const db = await openRaw(name);
  assert.equal(db.version, 2);
  const rt = db.transaction(['snapshots', 'raw'], 'readonly');
  const stored = await rawReq(rt.objectStore('snapshots').getAll());
  assert.ok(stored.every((s) => !('rawHtml' in s)));
  assert.deepEqual(await rawReq(rt.objectStore('raw').getAll()), [{ snapshotId: s1, html: '<old-1>' }]);
  db.close();

  const data = await store.exportAll({ version: 't' });
  assert.deepEqual(data.snapshots.map((s) => s.rawHtml), ['<old-1>', '']);
});

test('an open connection closes itself when another opener upgrades', async () => {
  const name = 'vc-' + n++;
  store.setDatabaseName(name);
  await store.getShows();
  const db = await openRaw(name, 3); // rejects with 'blocked' if the module kept its connection open
  assert.equal(db.version, 3);
  db.close();
});

test('a failed open is not cached forever', async () => {
  const name = 'fail-' + n++;
  const newer = await openRaw(name, 5);
  newer.close();
  store.setDatabaseName(name);
  await assert.rejects(() => store.getShows()); // VersionError: DB is newer than the module
  await rawReq(indexedDB.deleteDatabase(name));
  assert.deepEqual(await store.getShows(), []);
});
