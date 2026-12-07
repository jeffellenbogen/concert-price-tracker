// Service worker: all capture work runs here so the popup can close mid-capture.
import { loadAllListings, scrapePage } from './lib/scrape.js';
import { eventIdFromUrl } from './lib/eventinfo.js';
import { mapForShow } from './lib/groups.js';
import { detectShow, buildCapture, checkResult, withQuantity, shouldSaveSeatMap, venueCorrection, moveVenueOverrides } from './lib/capture.js';
import { localDateKey, dueShows, showsToFinish, nextReminderAt } from './lib/due.js';
import { shouldCatchUp, reminderNotification } from './lib/reminder.js';
import {
  getSettings, saveSettings, getShows, getShowByEventId, updateShow, watchShow,
  getLatestSnapshot, saveSnapshot, lastTakenAtByShow,
} from './lib/store.js';

const ALARM = 'daily-reminder';
const NOTIFICATION_ID = 'due-shows';
const captureKey = (tabId) => `capture:${tabId}`;
const inflight = new Map(); // tabId -> promise (this worker's own running captures)

async function runScript(tabId, func) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func });
  return res && res.result;
}

// ---- inspect -------------------------------------------------------------
async function inspect(tabId, url) {
  const eventId = eventIdFromUrl(url);
  if (!eventId || !/(^|\.)stubhub\.com$/.test(new URL(url).hostname)) return { isEvent: false };
  let scrape;
  try {
    scrape = await runScript(tabId, scrapePage);
  } catch (err) {
    return { isEvent: false, error: String(err && err.message || err) };
  }
  if (!scrape || (!scrape.header.name && !scrape.cardCount && !scrape.tierCount)) return { isEvent: false };
  const watched = (await getShowByEventId(eventId)) || null;
  return { isEvent: true, watched, detected: detectShow(scrape, eventId) };
}

// ---- price check ---------------------------------------------------------
async function setCapture(tabId, value) {
  await chrome.storage.session.set({ [captureKey(tabId)]: value });
  return value;
}

async function doPriceCheck(tabId) {
  const startedAt = new Date().toISOString();
  await setCapture(tabId, { state: 'running', startedAt, step: 'Loading all listings…' });
  try {
    const load = await runScript(tabId, loadAllListings);
    await setCapture(tabId, { state: 'running', startedAt, step: 'Reading listings…' });
    const scrape = await runScript(tabId, scrapePage);
    const eventId = scrape && eventIdFromUrl(scrape.url);
    let show = eventId && (await getShowByEventId(eventId));
    if (!show) return setCapture(tabId, { state: 'error', message: 'This show is not being watched yet.' });

    let settings = await getSettings();
    // Correct a venue saved wrong when the show was watched (e.g. "USD" from a GA page's price line), before
    // grouping, so this check uses the right venue's seat map and Move-to fixes.
    const fix = venueCorrection(show, scrape);
    if (fix) {
      if (fix.venue) {
        const moved = moveVenueOverrides(settings.groupOverrides, show.venue, fix.venue);
        if (moved) { await saveSettings({ groupOverrides: moved }); settings = { ...settings, groupOverrides: moved }; }
      }
      await updateShow(show.id, fix);
      show = { ...show, ...fix };
    }
    const borrowed = scrape.seatMap ? null : mapForShow(show, await getShows()).seatMap;
    const cap = buildCapture({ show, scrape, settings, complete: !!(load && load.complete), borrowedSeatMap: borrowed });
    const snap = await saveSnapshot({
      showId: show.id, takenAt: new Date().toISOString(), quantity: cap.quantity,
      listings: cap.listings, rawHtml: cap.rawHtml, layout: cap.layout,
    });
    if (!snap.deduped && shouldSaveSeatMap(show.seatMap, cap.seatMap)) await updateShow(show.id, { seatMap: cap.seatMap, seatMapAt: snap.takenAt });
    // Compare with the check before the one being shown (which is an older one if the save was deduped).
    const previous = await getLatestSnapshot(show.id, snap.quantity, { before: snap.takenAt });
    return setCapture(tabId, { state: 'done', showId: show.id, ...checkResult({ cap, snap, previous }) });
  } catch (err) {
    return setCapture(tabId, { state: 'error', message: String(err && err.message || err) });
  }
}

async function priceCheck(tabId) {
  // Checked and set synchronously (no await in between) so a second request can't start a duplicate.
  // A stored 'running' record with no live promise is left over from a killed worker: start over.
  if (inflight.has(tabId)) {
    const key = captureKey(tabId);
    return (await chrome.storage.session.get(key))[key] || { state: 'running' };
  }
  const p = doPriceCheck(tabId).finally(() => inflight.delete(tabId));
  inflight.set(tabId, p);
  return { state: 'running', startedAt: new Date().toISOString() };
}

// ---- reminders -----------------------------------------------------------
async function armAlarm() {
  const { reminderTime } = await getSettings();
  await chrome.alarms.create(ALARM, { when: nextReminderAt(reminderTime, new Date()).getTime() });
}

async function runReminder() {
  const now = new Date();
  for (const s of showsToFinish(await getShows(), now)) await updateShow(s.id, { status: 'finished' });
  const settings = await getSettings();
  await chrome.storage.local.set({ lastReminderDate: localDateKey(now) });
  if (!settings.reminderOn) return;
  const due = dueShows(await getShows(), await lastTakenAtByShow(), now);
  if (!due.length) return;
  await chrome.notifications.create(NOTIFICATION_ID, reminderNotification(due));
}

async function startup() {
  await armAlarm();
  const settings = await getSettings();
  const { lastReminderDate } = await chrome.storage.local.get('lastReminderDate');
  if (shouldCatchUp({ ...settings, lastReminderDate }, new Date())) await runReminder();
}

const logError = (where) => (err) => console.error(`Ticket Tracker: ${where} failed`, err);

chrome.runtime.onInstalled.addListener(() => { startup().catch(logError('startup')); });
chrome.runtime.onStartup.addListener(() => { startup().catch(logError('startup')); });

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM) return;
  await runReminder().catch(logError('reminder'));
  await armAlarm().catch(logError('re-arming the reminder'));
});

chrome.notifications.onClicked.addListener((id) => {
  if (id !== NOTIFICATION_ID) return;
  (async () => {
    const due = dueShows(await getShows(), await lastTakenAtByShow(), new Date());
    for (const s of due) await chrome.tabs.create({ url: withQuantity(s.url, s.quantity) });
    await chrome.notifications.clear(NOTIFICATION_ID);
  })().catch(logError('opening due shows'));
});

// A freshly started worker has no live captures, so any stored 'running' record is orphaned.
(async () => {
  const all = await chrome.storage.session.get(null);
  const fix = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('capture:') && v && v.state === 'running') fix[k] = { state: 'error', message: 'Interrupted \u2014 try again' };
  }
  if (Object.keys(fix).length) await chrome.storage.session.set(fix);
})().catch(logError('clearing interrupted captures'));

// ---- messages ------------------------------------------------------------
async function handle(msg) {
  switch (msg && msg.type) {
    case 'inspect': return inspect(msg.tabId, msg.url);
    case 'watch': return watchShow(msg.show);
    case 'priceCheck': return priceCheck(msg.tabId);
    case 'rescheduleReminder': await armAlarm(); return { ok: true };
    default: return { error: 'unknown message' };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handle(msg).then(sendResponse, (err) => sendResponse({ error: String(err && err.message || err) }));
  return true; // async response
});
