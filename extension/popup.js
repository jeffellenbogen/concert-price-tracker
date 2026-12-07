// Popup UI. Reads the store directly for the shows list; all writes and captures go through the background worker.
import { getShows, lastTakenAtByShow } from './lib/store.js';
import { buildStartsAt, isCaptureStale, eventLink } from './lib/capture.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const show = (id) => {
  for (const v of ['loading', 'list-view', 'watch-view', 'check-view']) $(v).hidden = v !== id;
};
const pad = (n) => String(n).padStart(2, '0');

function fmtWhen(iso) {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function fmtDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

$('open-charts').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('c-charts').addEventListener('click', () => chrome.runtime.openOptionsPage());

async function renderList(hint) {
  show('list-view');
  if (hint) $('list-hint').textContent = hint;
  const [shows, last] = await Promise.all([getShows(), lastTakenAtByShow()]);
  const ul = $('shows');
  ul.replaceChildren();
  const watched = shows.filter((s) => s.status !== 'finished').sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  $('no-shows').hidden = watched.length > 0;
  for (const s of watched) {
    const li = document.createElement('li');
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = s.name;
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = `${fmtDate(s.startsAt)} · last check: ${last[s.id] ? fmtWhen(last[s.id]) : 'never'}`;
    li.append(name, sub);
    const href = eventLink(s);
    if (href) {
      const a = document.createElement('a');
      a.className = 'open-link';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Open on StubHub \u2197';
      li.append(a);
    }
    ul.append(li);
  }
}

function timeZones(suggested) {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* older Chrome */ }
  if (!zones.length) zones = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix'];
  if (!zones.includes(suggested)) zones.unshift(suggested);
  return zones;
}

function renderWatchForm(tab, d) {
  show('watch-view');
  $('w-name').value = d.name;
  $('w-venue').value = d.venue;
  const p = d.dateParts;
  if (p) {
    $('w-time').value = `${pad(p.hour)}:${pad(p.minute)}`;
    if (p.year) $('w-date').value = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  }
  const sel = $('w-tz');
  sel.replaceChildren(...timeZones(d.suggestedTimeZone).map((z) => new Option(z, z)));
  sel.value = d.suggestedTimeZone;
  $('w-qty').value = d.quantity;

  $('watch-view').onsubmit = async (e) => {
    e.preventDefault();
    const err = $('w-error');
    err.hidden = true;
    const [year, month, day] = $('w-date').value.split('-').map(Number);
    const [hour, minute] = $('w-time').value.split(':').map(Number);
    const startsAt = buildStartsAt({ year, month, day, hour, minute }, sel.value);
    if (!startsAt) { err.textContent = 'Enter a valid date and time.'; err.hidden = false; return; }
    const quantity = Number($('w-qty').value);
    if (!Number.isInteger(quantity) || quantity < 1) { err.textContent = 'Tickets must be 1 or more.'; err.hidden = false; return; }
    $('w-submit').disabled = true;
    const res = await send({
      type: 'watch', tabId: tab.id,
      show: {
        eventId: d.eventId, url: tab.url, name: $('w-name').value.trim(), venue: $('w-venue').value.trim(),
        city: d.city, startsAt, quantity, runLabel: $('w-label').value.trim() || null,
      },
    });
    $('w-submit').disabled = false;
    if (!res || res.error) { err.textContent = (res && res.error) || 'Could not save.'; err.hidden = false; return; }
    renderCheck(tab, res.show);
  };
}

function renderCapture(c, watchedShow) {
  if (isCaptureStale(c)) c = { state: 'error', message: 'Interrupted \u2014 try again' };
  const running = c && c.state === 'running';
  $('c-check').disabled = running;
  $('c-progress').hidden = !running;
  if (running) $('c-progress').textContent = c.step || 'Checking prices… you can close this popup.';
  $('c-error').hidden = !(c && c.state === 'error');
  if (c && c.state === 'error') $('c-error').textContent = c.message;
  const done = c && c.state === 'done' && c.showId === watchedShow.id;
  $('c-result').hidden = !done;
  const notices = $('c-notices');
  notices.replaceChildren();
  if (!done) return;
  const noun = c.layout === 'tiers' ? 'areas' : 'listings';
  $('c-summary').textContent = `${c.listingCount} ${noun} for ${c.quantity} tickets · ${fmtWhen(c.takenAt)}`;
  const body = $('c-table').tBodies[0];
  body.replaceChildren();
  for (const r of c.rows) {
    const tr = document.createElement('tr');
    const cells = [r.zone, r.cheapest, r.change].map((t) => {
      const td = document.createElement('td');
      td.textContent = t;
      return td;
    });
    if (r.deltaCents > 0) cells[2].className = 'up';
    if (r.deltaCents < 0) cells[2].className = 'down';
    tr.append(...cells);
    body.append(tr);
  }
  $('c-table').hidden = c.rows.length === 0;
  for (const n of c.notices) {
    const li = document.createElement('li');
    li.textContent = n;
    notices.append(li);
  }
}

async function renderCheck(tab, watchedShow) {
  show('check-view');
  $('c-name').textContent = watchedShow.name;
  $('c-meta').textContent = `${fmtDate(watchedShow.startsAt)} · tracking ${watchedShow.quantity} tickets`;
  const key = `capture:${tab.id}`;
  const stored = (await chrome.storage.session.get(key))[key];
  renderCapture(stored, watchedShow);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[key]) renderCapture(changes[key].newValue, watchedShow);
  });
  $('c-check').onclick = async () => {
    $('c-check').disabled = true;
    const res = await send({ type: 'priceCheck', tabId: tab.id });
    if (res && res.error) renderCapture({ state: 'error', message: res.error }, watchedShow);
    else if (res && res.state === 'running') renderCapture({ ...res, step: res.step }, watchedShow);
  };
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return renderList();
  const info = await send({ type: 'inspect', tabId: tab.id, url: tab.url });
  if (!info || !info.isEvent) return renderList();
  if (info.watched) return renderCheck(tab, info.watched);
  renderWatchForm(tab, info.detected);
}

init().catch((err) => {
  show('list-view');
  $('list-hint').textContent = `Something went wrong: ${err.message}`;
});
