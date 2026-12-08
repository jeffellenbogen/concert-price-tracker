// Charts page: per-show trends, cross-show comparison, settings, backup. Pure logic lives in lib/dashboard-logic.js.
import { getShows, getSnapshots, updateShow, removeShow, getSettings, saveSettings, exportParts, importAll } from './lib/store.js';
import { zoneSeries, compareLines } from './lib/series.js';
import { localDateKey } from './lib/due.js';
import { LEVELS, SEAT_TYPES, seatTypesFor, prepareMap, groupFor, mapForShow } from './lib/groups.js';
import { eventLink } from './lib/capture.js';
import { isPlaceholder, groupSeries } from './lib/stats.js';
import {
  gapRanges, sortRows, needsExportNudge, groupRuns, splitFinished, showSummary, latestRows, compareLabel, compareDash, compareShowOn, shortDate, checkedStatus, timeUnit, timeOutLabel,
  gridModel, tierModel, tierGroupOf, moveTargets, sectionRows, latestAndPrev, listingsOf,
} from './lib/dashboard-logic.js';

const $ = (id) => document.getElementById(id);
const dollars = (c) => `$${(c / 100).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const ZONE_COLORS = { Floor: '#c792ea', Lower: '#ffc23d', Middle: '#7ee0a0', Upper: '#6ec6ff', Balcony: '#f6a96b', Other: '#9be3e0' };
const COMPARE_METRICS = [['median', 'Median'], ['lowest', 'Lowest']];
const SHOW_COLORS = ['#ffc23d', '#7ee0a0', '#6ec6ff', '#ff8a80', '#c792ea', '#f6a96b', '#9be3e0', '#e0e07e'];

Chart.defaults.color = '#c9a9b9';
Chart.defaults.borderColor = '#5a2a42';

let charts = [];
let settings = null;
let tableSort = {}; // showId -> {key, dir}

const gapPlugin = {
  id: 'gapShade',
  beforeDatasetsDraw(chart, _args, opts) {
    const { ctx, chartArea, scales } = chart;
    if (!opts?.ranges?.length || !scales.x) return;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    for (const r of opts.ranges) {
      const a = scales.x.getPixelForValue(r.from);
      const b = scales.x.getPixelForValue(r.to);
      const left = Math.max(chartArea.left, Math.min(a, b));
      const right = Math.min(chartArea.right, Math.max(a, b));
      if (right > left) ctx.fillRect(left, chartArea.top, right - left, chartArea.height);
    }
    ctx.restore();
  },
};

function baseOptions({ yTitle, yFmt, ranges, xTitle = 'Days until show' }) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    parsing: false,
    interaction: { mode: 'nearest', intersect: false },
    scales: {
      x: { type: 'linear', reverse: true, title: { display: true, text: xTitle }, ticks: { callback: (v) => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : '') } },
      y: { beginAtZero: false, title: { display: true, text: yTitle }, ticks: { callback: yFmt } },
    },
    plugins: {
      // Legend samples drawn as short lines in each line's dash pattern (bars get a box).
      legend: { labels: { boxWidth: 12, font: { size: 11 }, usePointStyle: true, pointStyleWidth: 28, generateLabels: legendLabels } },
      gapShade: { ranges: ranges || [] },
      tooltip: { callbacks: { title: (items) => timeOutLabel(items[0].parsed.x) } },
    },
  };
}

function legendLabels(chart) {
  return Chart.defaults.plugins.legend.labels.generateLabels(chart)
    .map((item) => {
      const ds = chart.data.datasets[item.datasetIndex];
      return ds?.type === 'bar' ? { ...item, pointStyle: 'rect' } : { ...item, pointStyle: 'line', lineWidth: 3, lineDash: ds?.borderDash || [] };
    });
}

const dayHourTick = (v) => {
  const hours = Math.round(v * 24);
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  return h ? `${d}d ${h}h` : `${d}d`;
};

/** Within 2 days of the show, count hours instead of days: points keep x = days out, and the axis is rescaled here. */
function applyTimeAxis(config) {
  const xs = config.data.datasets.flatMap((d) => d.data.map((p) => p.x));
  const { scales, plugins } = config.options;
  if (timeUnit(xs) !== 'hours') {
    // Checks spanning under 3 days, further out: label days and hours ("27d 6h") so the axis isn't a single "27".
    const span = xs.length ? Math.max(...xs) - Math.min(...xs) : 3;
    if (scales.x.max == null && span < 3) scales.x.ticks = { stepSize: (span < 0.5 ? 2 : span < 1.5 ? 6 : 12) / 24, callback: dayHourTick };
    return;
  }
  for (const d of config.data.datasets) d.data = d.data.map((p) => ({ ...p, x: p.x * 24 }));
  scales.x.title.text = 'Hours until show';
  const spanHours = (Math.max(...xs) - Math.min(...xs)) * 24;
  scales.x.ticks = { stepSize: spanHours <= 12 ? 2 : 6, callback: (v) => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : '') };
  if (scales.x.max != null) scales.x.max = 48; // a fixed window (Compare's 30 days) becomes the last 2 days
  if (plugins.gapShade) plugins.gapShade.ranges =plugins.gapShade.ranges.map((r) => ({ from: r.from * 24, to: r.to * 24 }));
  plugins.tooltip.callbacks.title = (items) => timeOutLabel(items[0].parsed.x / 24);
}

function makeChart(canvas, config) {
  Chart.getChart(canvas)?.destroy(); // a canvas can only hold one chart
  applyTimeAxis(config);
  const c = new Chart(canvas, { ...config, plugins: [gapPlugin] });
  charts.push(c);
  return c;
}

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

function chartBox() {
  const canvas = el('canvas');
  return { box: el('div', { class: 'chart-box' }, canvas), canvas };
}

function renderTable(show, snapshots, host) {
  host.replaceChildren();
  const { snap, rows } = latestRows(snapshots, show.quantity);
  if (!snap) { host.append(el('p', { class: 'muted' }, 'No snapshots yet.')); return; }
  host.append(el('p', { class: 'sub' }, `Latest snapshot: ${new Date(snap.takenAt).toLocaleString()} (${snap.status === 'empty' ? 'no listings' : `${rows.length} listings`})`));
  if (!rows.length) return;
  const st = tableSort[show.id] || { key: 'priceCents', dir: 'asc' };
  const cols = [['section', 'Section'], ['zone', 'Level'], ['row', 'Row'], ['priceCents', 'Price']];
  const head = el('tr');
  for (const [key, label] of cols) {
    const sortable = key !== 'row';
    const th = el('th', { class: st.key === key ? 'sorted' : '' });
    if (sortable) {
      th.append(el('button', {
        type: 'button',
        onclick: () => {
          tableSort[show.id] = { key, dir: st.key === key && st.dir === 'asc' ? 'desc' : 'asc' };
          renderTable(show, snapshots, host);
        },
      }, label + (st.key === key ? (st.dir === 'asc' ? ' ▲' : ' ▼') : '')));
    } else th.append(label);
    head.append(th);
  }
  const body = el('tbody');
  for (const r of sortRows(rows, st.key, st.dir)) {
    body.append(el('tr', {}, el('td', {}, r.section ?? ''), el('td', {}, r.zone ?? ''), el('td', {}, r.row ?? ''), el('td', {}, r.soldOut ? 'Sold out' : money(r.priceCents))));
  }
  host.append(el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, head), body)));
}

const money = (c) => (c == null ? '\u2014' : dollars(c));
const deltaEl = (cents) => {
  if (cents == null) return el('span', { class: 'delta' });
  if (cents === 0) return el('span', { class: 'delta flat' }, '=');
  return el('span', { class: `delta ${cents > 0 ? 'up' : 'down'}` }, `${cents > 0 ? '\u25b2' : '\u25bc'}${dollars(Math.abs(cents))}`);
};
const stat = (label, value, delta) => el('div', { class: 'stat' }, el('span', { class: 'k' }, label), el('span', { class: 'v' }, value), ...(delta ? [delta] : []));

/** "Open on StubHub ↗" link to the live listing in a new tab, or nothing if the show has no usable URL. */
function stubhubLink(show, text = 'Open on StubHub \u2197') {
  const href = eventLink(show);
  return href ? [el('a', { class: 'stubhub-link', href, target: '_blank', rel: 'noopener noreferrer' }, text)] : [];
}

function showRow(show, snaps) {
  const s = showSummary(show, snaps);
  const days = s.daysOut < 0 ? 'past' : s.daysOut === 0 ? 'today' : `${s.daysOut} day${s.daysOut === 1 ? '' : 's'} out`;
  const flow = s.goneTotal || s.addedTotal ? ` (${s.goneTotal} gone, ${s.addedTotal} new)` : '';
  const row = el('a', { class: 'show-row', href: `#show=${encodeURIComponent(show.id)}` },
    el('div', { class: 'when' },
      el('strong', {}, fmtDate(show.startsAt)),
      el('span', { class: 'sub' }, `${days}${show.status === 'paused' ? ' \u00b7 paused' : show.status === 'finished' ? ' \u00b7 finished' : ''}`)),
    el('div', { class: 'stats' },
      stat('Low', price(s.lowCents), deltaEl(s.lowDeltaCents)),
      stat('Median', price(s.medianCents), deltaEl(s.medianDeltaCents)),
      stat(s.layout === 'tiers' ? 'Areas' : 'Listings', s.layout === 'tiers' ? String(s.listings) : `${s.listings}${flow}`)),
    checkedEl(show, s.lastTakenAt));
  // The StubHub link and Remove sit beside the row link, not inside it (links can't hold links or buttons).
  return el('div', { class: 'show-item' }, row,
    el('div', { class: 'item-actions' },
      ...stubhubLink(show, 'StubHub \u2197'),
      el('button', { type: 'button', class: 'remove', title: `Stop tracking ${show.name}`, onclick: () => removeWithConfirm(show, (snaps || []).length) }, 'Remove')));
}

/** "Checked …" line colored by age: green today, yellow yesterday, red older or never (paused/finished: plain). */
function checkedEl(show, lastTakenAt) {
  const { tone, text } = checkedStatus(show, lastTakenAt);
  return el('div', { class: `sub checked fresh-${tone}`, title: tone === 'off' ? text : `${text} (${new Date(lastTakenAt || Date.now()).toLocaleString()})` },
    el('span', { class: 'dot', 'aria-hidden': 'true' }), text);
}

/** Remove a show and its history after the user confirms, then show the home page. */
async function removeWithConfirm(show, checkCount) {
  if (!confirm(`Remove "${show.name}" (${fmtDate(show.startsAt)}) and all ${plural(checkCount, 'saved check')}? This can't be undone. Export first if you want a copy.`)) return;
  await removeShow(show.id);
  if (location.hash) location.hash = ''; // the hashchange redraws the home page
  else await render();
}

function renderHome(shows, snapsByShow) {
  const host = $('shows');
  host.replaceChildren();
  const groupsEl = (list) => groupRuns(list).flatMap((g) => [
    el('h2', { class: 'group-title' }, g.title),
    el('div', { class: 'card show-list' }, ...g.shows.map((s) => showRow(s, snapsByShow.get(s.id)))),
  ]);
  const { active, finished } = splitFinished(shows);
  host.append(...groupsEl(active));
  if (finished.length) host.append(el('details', { class: 'finished' }, el('summary', {}, `Finished shows (${finished.length})`), ...groupsEl(finished)));
}

/** Show page prices: whole dollars, '\u2014' when there is no price. */
const price = (c) => (c == null ? '\u2014' : `$${Math.round(c / 100).toLocaleString()}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const daysText = (d) => (d < 0 ? 'past' : d === 0 ? 'today' : `${plural(d, 'day')} out`);
const changeEl = (cents, tone) => {
  if (cents == null) return el('span', { class: 'delta' });
  if (cents === 0) return el('span', { class: `delta ${tone}` }, 'no change');
  const abs = Math.abs(cents);
  return el('span', { class: `delta ${tone}` }, `${cents > 0 ? '▲' : '▼'}${abs < 100 ? dollars(abs) : price(abs)}`);
};

let openDetail = null; // {showId, key}: the group detail open on the show page
let listingsOpenFor = null; // show id whose "All listings" table is open, kept open across redraws

/** Destroy any charts drawn inside host (the detail panel is redrawn without a full render). */
function destroyChartsIn(host) {
  for (const canvas of host.querySelectorAll('canvas')) {
    const c = Chart.getChart(canvas);
    if (c) { c.destroy(); charts = charts.filter((x) => x !== c); }
  }
}

function showActions(show, snaps) {
  const paused = show.status === 'paused';
  const actions = el('div', { class: 'actions' });
  if (show.status !== 'finished') {
    actions.append(el('button', {
      type: 'button', class: 'secondary',
      onclick: async () => { await updateShow(show.id, { status: paused ? 'active' : 'paused' }); await render(); },
    }, paused ? 'Resume' : 'Pause'));
  }
  actions.append(el('button', {
    type: 'button', class: 'danger',
    onclick: () => removeWithConfirm(show, snaps.length),
  }, 'Remove'));
  return actions;
}

function gridCellEl(c, onOpen) {
  const kids = [el('span', { class: 'view' }, c.view)];
  if (!c.cell) {
    kids.push(el('span', { class: 'median' }, '—'));
    return el('div', { class: 'cell empty', 'data-key': c.key }, ...kids);
  }
  const { cell } = c;
  kids.push(
    el('span', { class: 'median' }, price(cell.medianCents)),
    el('span', { class: 'low' }, `low ${price(cell.lowCents)} · ${plural(cell.count, 'listing')}`),
    changeEl(c.delta ? c.delta.medianDeltaCents : null, c.tone),
  );
  return el('button', {
    type: 'button',
    class: `cell tone-${c.tone}${c.thin ? ' thin' : ''}`,
    'data-key': c.key,
    title: c.thin ? 'Thin data: 1–2 listings' : `Sections: ${cell.sections.join(', ')}`,
    onclick: () => onOpen(c.key),
  }, ...kids);
}

function renderGrid(model, onOpen) {
  const cols = Math.max(1, ...model.rows.map((r) => r.cells.length));
  const grid = el('div', { class: 'grid', style: `grid-template-columns: minmax(56px, auto) repeat(${cols}, minmax(96px, 1fr))` });
  // Place every label and box explicitly: rows have different numbers of boxes, and auto-placement
  // would wrap a long row's last box into the next row and push its label out of column 1.
  model.rows.forEach((row, i) => {
    const r = i + 1;
    grid.append(el('div', { class: 'level', style: `grid-row: ${r}; grid-column: 1;` }, row.level));
    const merged = row.cells.length === 1 && row.cells[0].view === 'All';
    row.cells.forEach((c, j) => {
      const e = gridCellEl(c, onOpen);
      e.setAttribute('style', `grid-row: ${r}; grid-column: ${j + 2}${merged ? ` / span ${cols}` : ''};`);
      grid.append(e);
    });
  });
  return el('div', { class: 'grid-wrap' }, grid);
}

function renderTierList(rows, onOpen) {
  return el('div', { class: 'tiers' }, ...rows.map((r) => el('button', {
    type: 'button', class: `tier tone-${r.tone}${r.soldOut ? ' sold-out' : ''}`, 'data-key': r.key, onclick: () => onOpen(r.key),
  },
  el('span', { class: 'area' }, r.area),
  el('span', { class: 'median' }, r.soldOut ? 'Sold out' : `from ${price(r.lowCents)}`),
  el('span', { class: 'low' }, r.ticketsLeft == null || r.soldOut ? '' : `${r.ticketsLeft} left`),
  changeEl(r.lowDeltaCents, r.tone))));
}

function detailChart(show, snaps, groupOf, key, ranges, isTiers) {
  const pts = groupSeries(snaps, show.startsAt, show.quantity, groupOf, key);
  if (!pts.length) return el('p', { class: 'muted' }, 'No priced checks for this group yet.');
  const y = (c) => (c == null ? null : c / 100);
  const datasets = [
    { label: isTiers ? 'Price (from)' : 'Low', data: pts.map((p) => ({ x: p.daysOut, y: y(p.lowCents) })), borderColor: '#ffc23d', backgroundColor: '#ffc23d', pointRadius: 3, tension: 0, yAxisID: 'y' },
  ];
  if (!isTiers) {
    datasets.push(
      { label: 'Median', data: pts.map((p) => ({ x: p.daysOut, y: y(p.medianCents) })), borderColor: '#f6ecf1', backgroundColor: '#f6ecf1', borderDash: [2, 3], borderWidth: 2, pointRadius: 2, tension: 0, yAxisID: 'y' },
      { type: 'bar', label: 'Listings at each check', data: pts.map((p) => ({ x: p.daysOut, y: p.count })), backgroundColor: 'rgba(201,169,185,0.28)', barThickness: 8, yAxisID: 'y2', order: 10 },
    );
  }
  const options = baseOptions({ yTitle: 'Price ($)', yFmt: (v) => `$${v}`, ranges });
  if (!isTiers) options.scales.y2 = { position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'Listings' }, ticks: { precision: 0 } };
  const box = chartBox();
  makeChart(box.canvas, { type: 'line', data: { datasets }, options });
  if (isTiers) return box.box;
  const wrap = el('div');
  wrap.append(box.box, el('p', { class: 'sub' }, 'Bars: how many listings were in this area at each check (not tickets sold).'));
  return wrap;
}

function moveSelect(show, section) {
  // Overrides are stored per venue, so a show with no venue can't be moved by hand.
  if (!show.venue) return el('span', { class: 'muted' }, 'Set a venue to move sections');
  const wrap = el('span', { class: 'move-wrap' });
  const venueOverrides = (show.venue ? settings.groupOverrides?.[show.venue] : undefined) || {};
  const current = venueOverrides[section];
  const sel = el('select', { class: 'move', 'aria-label': `Move section ${section} to` },
    el('option', { value: '' }, 'Move to…'),
    el('option', { value: 'auto' }, current ? 'Automatic (undo move)' : 'Automatic'));
  for (const t of moveTargets()) {
    const label = `${t.level}${t.view === 'All' ? '' : ` · ${t.view}`}`;
    const o = el('option', { value: JSON.stringify(t) }, current && current.level === t.level && current.view === t.view ? `${label} (moved here)` : label);
    sel.append(o);
  }
  sel.addEventListener('change', async () => {
    if (!sel.value) return;
    sel.disabled = true;
    try {
      const fresh = await getSettings();
      const all = fresh.groupOverrides || {};
      const mine = { ...(all[show.venue] || {}) };
      if (sel.value === 'auto') delete mine[section];
      else { const t = JSON.parse(sel.value); mine[section] = { level: t.level, view: t.view }; }
      await saveSettings({ groupOverrides: { ...all, [show.venue]: mine } });
      await render();
    } catch (err) {
      sel.value = '';
      wrap.querySelector('.move-error')?.remove();
      wrap.append(el('span', { class: 'move-error', role: 'alert' }, `Could not move: ${err && err.message || err}`));
    } finally {
      sel.disabled = false;
    }
  });
  wrap.prepend(sel);
  return wrap;
}

function sectionTable(show, rows) {
  const head = el('tr', {}, ...['Section', 'Listings', 'Low', 'Median', 'Change', ''].map((t) => el('th', {}, t)));
  const body = el('tbody');
  for (const r of rows) {
    body.append(el('tr', {},
      el('td', {}, r.section),
      el('td', {}, r.flagged ? `${r.count} (${r.flagged} placeholder)` : String(r.count)),
      el('td', {}, price(r.lowCents)),
      el('td', {}, price(r.medianCents)),
      el('td', {}, changeEl(r.medianDeltaCents, r.medianDeltaCents == null ? 'none' : r.medianDeltaCents < 0 ? 'down' : r.medianDeltaCents > 0 ? 'up' : 'flat')),
      el('td', {}, moveSelect(show, r.section))));
  }
  return el('div', { class: 'table-wrap' }, el('table', { class: 'sections' }, el('thead', {}, head), body));
}

function renderDetail(host, ctx) {
  destroyChartsIn(host);
  host.replaceChildren();
  const key = openDetail && openDetail.showId === ctx.show.id ? openDetail.key : null;
  for (const b of ctx.container.querySelectorAll('[data-key]')) b.classList.toggle('open', b.getAttribute('data-key') === key);
  if (!key) { host.hidden = true; return; }
  host.hidden = false;
  const title = ctx.titles.get(key) || key;
  host.append(
    el('div', { class: 'detail-head' }, el('h3', {}, title),
      el('button', { type: 'button', class: 'secondary small', onclick: () => { openDetail = null; renderDetail(host, ctx); } }, 'Close')),
    detailChart(ctx.show, ctx.snaps, ctx.groupOf, key, ctx.ranges, ctx.isTiers));
  if (!ctx.isTiers) {
    const cell = ctx.cells.get(key);
    if (cell) host.append(sectionTable(ctx.show, sectionRows(listingsOf(ctx.latest), listingsOf(ctx.prev), cell.sections)));
  }
}

function renderShow(show, snaps, allShows) {
  const host = $('shows');
  host.replaceChildren();
  host.append(el('p', {}, el('a', { href: '#' }, '← All shows')));
  if (!show) { host.append(el('p', { class: 'muted' }, 'That show is no longer tracked.')); return; }

  const s = showSummary(show, snaps);
  const isTiers = s.layout === 'tiers';
  const status = show.status === 'paused' ? ' · paused' : show.status === 'finished' ? ' · finished' : '';
  const flow = !isTiers && (s.goneTotal || s.addedTotal) ? ` (${s.goneTotal} gone, ${s.addedTotal} new)` : '';
  const count = isTiers ? plural(s.listings, 'area') : `${plural(s.listings, 'listing')}${flow}`;
  host.append(el('section', { class: 'card show-head' },
    el('h2', {}, show.name),
    el('p', { class: 'sub' }, `${fmtDate(show.startsAt)} · ${[show.venue, show.city].filter(Boolean).join(', ')} · ${show.quantity} tickets`),
    ...stubhubLink(show),
    el('p', { class: 'sub' }, `${daysText(s.daysOut)}${status} · ${s.lastTakenAt ? `checked ${new Date(s.lastTakenAt).toLocaleString()}` : 'not checked yet'}${s.lastTakenAt ? ` · ${count}` : ''}`),
    showActions(show, snaps)));

  if (!s.lastTakenAt) {
    host.append(el('p', { class: 'muted' }, 'No checks yet. Open the StubHub page and run a Price check.'));
    return;
  }

  const series = levelSeries(show, snaps, allShows);
  const ranges = gapRanges(series.gaps, show.startsAt);
  const { latest, prev } = latestAndPrev(show, snaps);
  const groupCard = el('section', { class: 'card' });
  const detailHost = el('div', { class: 'detail', hidden: '' });
  const ctx = { show, snaps, ranges, isTiers, latest, prev, container: groupCard, titles: new Map(), cells: new Map() };
  const onOpen = (key) => {
    openDetail = openDetail && openDetail.showId === show.id && openDetail.key === key ? null : { showId: show.id, key };
    renderDetail(detailHost, ctx);
  };

  if (isTiers) {
    const rows = tierModel(show, snaps);
    ctx.groupOf = tierGroupOf;
    for (const r of rows) ctx.titles.set(r.key, r.area);
    groupCard.append(el('h2', {}, 'Areas'), rows.length ? renderTierList(rows, onOpen) : el('p', { class: 'muted' }, 'The latest check found no areas.'));
  } else {
    const { seatMap, borrowedFrom } = mapForShow(show, allShows);
    const model = gridModel(show, snaps, seatMap, (show.venue ? settings.groupOverrides?.[show.venue] : undefined));
    ctx.groupOf = model.groupOf;
    for (const r of model.rows) for (const c of r.cells) if (c.cell) { ctx.titles.set(c.key, c.view === 'All' ? r.level : `${r.level} · ${c.view}`); ctx.cells.set(c.key, c.cell); }
    groupCard.append(el('h2', {}, 'Prices by area'));
    if (!seatMap) groupCard.append(el('p', { class: 'notice' }, 'Run a Price check to group sections by view.'));
    else if (borrowedFrom) groupCard.append(el('p', { class: 'notice' }, `Using the seat map from ${fmtDate(borrowedFrom.startsAt)} show.`));
    else if (!model.hasViews) groupCard.append(el('p', { class: 'notice' }, 'The seat map has no stage marked, so sections are grouped by level only.'));
    if (model.rows.length) {
      groupCard.append(el('p', { class: 'sub' }, 'Median (large), lowest price and listing count per area. Green: median fell since the comparison check; red: it rose. Click an area for its trend.'));
      groupCard.append(renderGrid(model, onOpen));
    } else groupCard.append(el('p', { class: 'muted' }, 'The latest check found no listings.'));
    if (model.flagged) {
      groupCard.append(el('p', { class: 'sub flagged' }, model.flagged === 1
        ? '1 listing looks like a placeholder (seats 9000+) and is left out of prices.'
        : `${model.flagged} listings look like placeholders (seats 9000+) and are left out of prices.`));
    }
  }
  groupCard.append(detailHost);
  host.append(groupCard);
  if (openDetail && openDetail.showId === show.id && !ctx.titles.has(openDetail.key)) openDetail = null;
  renderDetail(detailHost, ctx);

  const chartCard = el('section', { class: 'card' }, el('h2', {}, 'Median price by level'));
  const levels = LEVELS.filter((z) => series.zones[z]?.length);
  if (!levels.length) chartCard.append(el('p', { class: 'muted' }, 'No priced listings yet, so there is nothing to chart.'));
  else {
    const box = chartBox();
    chartCard.append(box.box);
    const datasets = levels.map((z) => ({ label: z, data: series.zones[z].map((p) => ({ x: p.daysOut, y: p.medianCents / 100 })), borderColor: ZONE_COLORS[z], backgroundColor: ZONE_COLORS[z], pointRadius: 3, tension: 0 }));
    makeChart(box.canvas, { type: 'line', data: { datasets }, options: baseOptions({ yTitle: 'Median price ($)', yFmt: (v) => `$${v}`, ranges }) });
  }
  host.append(chartCard);

  const tableHost = el('div');
  const listingsOpen = listingsOpenFor === show.id ? { open: '' } : {};
  host.append(el('details', {
    class: 'card all-listings', ...listingsOpen,
    ontoggle: (ev) => { if (ev.target.open) listingsOpenFor = show.id; else if (listingsOpenFor === show.id) listingsOpenFor = null; },
  }, el('summary', {}, 'All listings (latest check)'), tableHost));
  renderTable(show, withLevels(show, snaps, allShows), tableHost);
}

/** Snapshots with each listing's zone replaced by its computed level, so old and new captures line up. */
function withLevels(show, snaps, allShows) {
  const prepared = prepareMap(mapForShow(show, allShows).seatMap);
  const overrides = (show.venue ? settings.groupOverrides?.[show.venue] : undefined);
  return snaps.map((sn) => ({ ...sn, listings: (sn.listings || []).map((l) => ({ ...l, zone: groupFor(l.section, prepared, overrides).level })) }));
}

/** Per-show level series (show page and home compare): placeholder and unpriced listings are left out of prices. */
function levelSeries(show, snaps, allShows) {
  const mapped = withLevels(show, snaps, allShows)
    .map((sn) => ({ ...sn, listings: sn.listings.filter((l) => !isPlaceholder(l) && l.priceCents != null) }));
  return zoneSeries(mapped, show.startsAt, show.quantity);
}

/** Per-show series by ticket type for the home compare chart ('All seats' plus Floor GA/seated and levels). */
function typeSeries(show, snaps, allShows) {
  const mapped = withLevels(show, snaps, allShows)
    .map((sn) => ({ ...sn, listings: sn.listings.filter((l) => !isPlaceholder(l) && l.priceCents != null) }));
  return zoneSeries(mapped, show.startsAt, show.quantity, (l) => seatTypesFor(l.zone, l.section));
}

let compareItems = [];

function chip(text, on, onclick, color) {
  return el('button', {
    type: 'button', class: `chip${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick,
    ...(color ? { style: `--chip: ${color}` } : {}),
  }, ...(color ? [el('span', { class: 'swatch' })] : []), text);
}

/** Show and ticket-type chips above the compare chart; each click saves the pick and redraws only the chart. */
function renderComparePicks(items, picks, available, types, metric) {
  const pickShow = (id, on) => async () => {
    settings.compareShowPicks = { ...picks, [id]: !on };
    renderCompare();
    await saveSettings({ compareShowPicks: settings.compareShowPicks });
  };
  const pickType = (t, on) => async () => {
    settings.compareTypes = SEAT_TYPES.filter((x) => (x === t ? !on : types.includes(x)));
    renderCompare();
    await saveSettings({ compareTypes: settings.compareTypes });
  };
  const pickMetric = (m) => async () => {
    if (m === metric) return; // one choice is always on
    settings.compareMetric = m;
    renderCompare();
    await saveSettings({ compareMetric: m });
  };
  $('compare-picks').replaceChildren(
    el('div', { class: 'chips', role: 'group', 'aria-label': 'Shows' }, el('span', { class: 'chips-label' }, 'Shows'),
      ...items.map(({ show }, i) => {
        const on = compareShowOn(show, picks);
        return chip(`${show.name} · ${shortDate(String(show.startsAt).slice(0, 10))}`, on, pickShow(show.id, on), SHOW_COLORS[i % SHOW_COLORS.length]);
      })),
    el('div', { class: 'chips', role: 'group', 'aria-label': 'Tickets' }, el('span', { class: 'chips-label' }, 'Tickets'),
      ...available.map((t) => { const on = types.includes(t); return chip(t, on, pickType(t, on)); })),
    el('div', { class: 'chips', role: 'group', 'aria-label': 'Price' }, el('span', { class: 'chips-label' }, 'Price'),
      ...COMPARE_METRICS.map(([m, text]) => chip(text, m === metric, pickMetric(m)))),
  );
}

function renderCompare(items = compareItems) {
  compareItems = items;
  $('compare-section').hidden = items.length === 0;
  if (!items.length) return;
  const picks = settings.compareShowPicks || {};
  const types = settings.compareTypes || ['All seats'];
  const metric = settings.compareMetric === 'lowest' ? 'lowest' : 'median';
  const available = SEAT_TYPES.filter((t) => items.some((i) => i.series.zones[t]?.length));
  renderComparePicks(items, picks, available, types, metric);

  const shown = items.filter((i) => compareShowOn(i.show, picks));
  const lines = compareLines(shown, { metric }).filter((l) => types.includes(l.zone));
  const box = $('compare-chart').parentElement;
  Chart.getChart($('compare-chart'))?.destroy();
  $('compare-empty').textContent = !shown.length || !types.length
    ? 'Pick at least one show and one ticket type.'
    : 'No checks in the last 30 days before these shows yet.';
  $('compare-empty').hidden = lines.length > 0;
  box.hidden = lines.length === 0;
  if (!lines.length) return;

  const withName = new Set(shown.map((i) => i.show.name)).size > 1;
  const datasets = lines.map((l) => {
    const color = SHOW_COLORS[items.findIndex((i) => i.show.id === l.showId) % SHOW_COLORS.length];
    return {
      label: compareLabel(l, { withName }),
      data: l.points.map((p) => ({ x: p.daysOut, y: Math.round(p.cents) / 100 })),
      borderColor: color, backgroundColor: color,
      borderDash: compareDash(l),
      pointRadius: 2, tension: 0,
    };
  });
  const yTitle = metric === 'lowest' ? 'Lowest price ($)' : 'Median price ($)';
  const options = baseOptions({ yTitle, yFmt: (v) => `$${v}` });
  Object.assign(options.scales.x, { min: 0, max: 30 }); // always the whole final month
  makeChart($('compare-chart'), { type: 'line', data: { datasets }, options });
}

let renderGen = 0;

async function render() {
  // Load everything first; only the newest render() may touch the page, and it does so without awaiting.
  const gen = ++renderGen;
  const [loadedSettings, shows] = await Promise.all([getSettings(), getShows()]);
  const snapsByShow = new Map(await Promise.all(shows.map(async (s) => [s.id, await getSnapshots(s.id)])));
  if (gen !== renderGen) return;

  settings = loadedSettings;
  charts.forEach((c) => c.destroy());
  charts = [];
  $('empty').hidden = shows.length > 0;
  const hasData = [...snapsByShow.values()].some((snaps) => snaps.length > 0);
  const m = /^#show=(.+)$/.exec(location.hash);
  const showId = m ? decodeURIComponent(m[1]) : null;
  $('home-extras').hidden = showId != null;
  $('nudge').hidden = showId != null || !needsExportNudge(settings.lastExportAt, hasData || shows.length > 0, Date.now());

  if (showId != null) {
    const show = shows.find((s) => String(s.id) === showId) || null;
    renderShow(show, show ? snapsByShow.get(show.id) : [], shows);
    return;
  }
  renderHome(shows, snapsByShow);
  const items = [...shows].sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt)))
    .map((s) => ({ show: s, series: typeSeries(s, snapsByShow.get(s.id), shows) }));

  renderCompare(items);

  $('reminder-on').checked = !!settings.reminderOn;
  if (document.activeElement !== $('reminder-time')) $('reminder-time').value = settings.reminderTime; // don't undo an edit in progress
  $('last-export').textContent = settings.lastExportAt ? `Last export: ${new Date(settings.lastExportAt).toLocaleString()}` : 'You have not exported yet.';
}

function flash(id, text, isError = false) {
  const e = $(id);
  e.textContent = text;
  e.hidden = !text;
  if (!isError) e.classList.add('ok');
}

$('reminder-save').addEventListener('click', async () => {
  const time = $('reminder-time').value;
  if (!/^\d\d:\d\d$/.test(time)) { flash('reminder-status', 'Pick a time first.'); return; }
  await saveSettings({ reminderOn: $('reminder-on').checked, reminderTime: time });
  try { await chrome.runtime.sendMessage({ type: 'rescheduleReminder' }); } catch (e) { flash('reminder-status', `Saved, but the reminder could not be re-armed: ${e.message}`); return; }
  flash('reminder-status', $('reminder-on').checked ? `Reminder set for ${time} daily.` : 'Reminder turned off.');
});

async function doExport() {
  flash('export-error', '', true);
  let url = null;
  try {
    const parts = await exportParts({ version: chrome.runtime.getManifest().version });
    url = URL.createObjectURL(new Blob(parts, { type: 'application/json' }));
    const a = el('a', { href: url, download: `ticket-tracker-${localDateKey(new Date())}.json` });
    document.body.append(a);
    a.click();
    a.remove();
  } catch (e) {
    if (url) URL.revokeObjectURL(url);
    flash('export-error', `Export failed: ${e.message}`, true);
    $('export-error').scrollIntoView({ block: 'center' });
    return;
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  try {
    await saveSettings({ lastExportAt: new Date().toISOString() });
    await render();
  } catch (e) {
    flash('export-error', `Exported, but could not record the export time: ${e.message}`, true);
  }
}
$('export').addEventListener('click', doExport);
$('nudge-export').addEventListener('click', doExport);

$('import-file').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  flash('import-status', '');
  flash('import-error', '', true);
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const r = await importAll(data);
    flash('import-status', `Imported ${r.shows} show${r.shows === 1 ? '' : 's'} and ${r.snapshots} snapshot${r.snapshots === 1 ? '' : 's'}; ${r.skipped} already present or skipped.`);
    await render();
  } catch (e) {
    flash('import-error', `Import failed: ${e.message}`, true);
  }
  ev.target.value = '';
});

window.addEventListener('hashchange', () => render().catch(console.error));
// Redraw when a price check finishes (the popup's check reports through session storage).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  const done = Object.entries(changes).some(([k, c]) => k.startsWith('capture:') && c.newValue && c.newValue.state === 'done');
  if (done) render().catch(console.error);
});
$('version').textContent = chrome.runtime.getManifest().version;
render().catch((e) => { console.error(e); $('empty').hidden = false; $('empty').textContent = `Could not load data: ${e.message}`; });
