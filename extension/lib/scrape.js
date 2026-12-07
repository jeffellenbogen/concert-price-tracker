// Page scraper for StubHub event pages. Both functions are serialized by
// chrome.scripting.executeScript({func}), so each must be fully self-contained.

// Clicks "Show more" until the button is gone or the listing count stops growing.
// No growth after a click gets one extra wait before giving up (slow pages).
// Returns { clicks, complete }: complete means no "Show more" button is left.
// `opts.delayMs` exists for tests only.
export async function loadAllListings(opts) {
  const delayMs = opts && typeof opts.delayMs === 'number' ? opts.delayMs : 1500;
  const MAX_CLICKS = 30;
  const count = () => document.querySelectorAll('a[data-listing-id]').length;
  const findButton = () =>
    Array.from(document.querySelectorAll('button')).find((b) => /^\s*show more/i.test(b.textContent || ''));
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  const stalled = (before) => count() <= before && findButton();
  let clicks = 0;
  while (clicks < MAX_CLICKS) {
    const btn = findButton();
    if (!btn) break;
    const before = count();
    btn.click();
    clicks++;
    await wait();
    if (stalled(before)) {
      await wait();
      if (stalled(before)) break; // still nothing new: stop rather than spin
    }
  }
  return { clicks, complete: !findButton() };
}

export function scrapePage() {
  const text = (el) => (el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const isLeaf = (el) => el.children.length === 0;

  // quantity: URL param only (no selected-quantity control found in the saved page)
  let quantity = null;
  const qm = String(location.search || '').match(/[?&]quantity=(\d+)/);
  if (qm) quantity = parseInt(qm[1], 10);

  // JSON-LD Event
  let jsonLdEvent = null;
  const isEventType = (t) =>
    (Array.isArray(t) ? t : [t]).some((x) => typeof x === 'string' && /Event$/.test(x));
  for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data = JSON.parse(s.textContent);
      const found = (Array.isArray(data) ? data : [data]).find((o) => o && isEventType(o['@type']));
      if (found) { jsonLdEvent = found; break; }
    } catch (e) { /* ignore malformed block */ }
  }

  // Header: h1 = name; date button by data-testid; venue = other leaf text in the header block
  const h1 = document.querySelector('h1');
  const name = text(h1);
  let dateText = text(document.querySelector('[data-testid="event-detail-header-date-button"]'));
  let venueLine = '';
  const block = h1 && h1.parentElement && h1.parentElement.parentElement;
  if (block) {
    const leaves = Array.from(block.querySelectorAll('span,p,div'))
      .filter((e) => isLeaf(e) && !h1.contains(e) && text(e));
    if (!dateText && leaves[0]) dateText = text(leaves[0]);
    const v = leaves.find((e) => text(e) !== dateText && !/^\s*$/.test(text(e)));
    if (v) venueLine = text(v);
  }
  if (!venueLine && jsonLdEvent && jsonLdEvent.location && jsonLdEvent.location.name) {
    venueLine = jsonLdEvent.location.name;
  }

  // Listing cards: <a data-listing-id> (the clickable card). The "incl. fees"
  // disclosure (data-testid="all-in-pricing-fee-disclosure") anchors price parsing.
  const countRe = /^\d+ tickets?( together)?$/i;
  const items = [];
  let skipped = 0;
  let layout = 'listings';
  let tierCount = 0;
  const cards = Array.from(document.querySelectorAll('a[data-listing-id]'))
    .filter((c) => /incl\. fees/.test(c.textContent || ''));
  for (const card of cards) {
    const h3 = card.querySelector('h3');
    const secText = text(h3);
    const section = secText.replace(/^Section\s+/i, '') || null;

    // row/seats: the <p> next to the section heading: "Row 6 · Seats 9 - 10" or "Row 14"
    let row = null;
    let seats = null;
    const rowP = h3 && h3.parentElement ? h3.parentElement.querySelector('p') : null;
    if (rowP) {
      const t = text(rowP);
      const rm = t.match(/Row\s+([^·]+?)\s*(?:·|$)/i);
      const sm = t.match(/Seats?\s+(.+)$/i);
      row = rm ? rm[1].trim() : null;
      seats = sm ? sm[1].trim() : null;
    }

    // left column = everything under the heading's grandparent except the heading block
    const left = h3 && h3.parentElement ? h3.parentElement.parentElement : null;
    let ticketCountText = null;
    const tags = [];
    if (left) {
      for (const e of Array.from(left.querySelectorAll('p,span'))) {
        if (!isLeaf(e) || (h3.parentElement && h3.parentElement.contains(e))) continue;
        const t = text(e);
        if (!t) continue;
        if (countRe.test(t)) { if (!ticketCountText) ticketCountText = t; continue; }
        if (!tags.includes(t)) tags.push(t);
      }
    }

    // price block: the sibling just before the "incl. fees" line
    let priceText = null;
    let previousPriceText = null;
    const fee = Array.from(card.querySelectorAll('p')).find((p) => /^incl\. fees$/i.test(text(p)));
    const priceRow = fee ? fee.previousElementSibling : null;
    if (priceRow) {
      const s = priceRow.querySelector('s,del');
      if (s) previousPriceText = text(s);
      const cur = Array.from(priceRow.querySelectorAll('h3,p,span'))
        .find((e) => isLeaf(e) && !(s && s.contains(e)) && /\$/.test(text(e)));
      priceText = cur ? text(cur) : null;
    }

    // deal score: numeric leaf div (e.g. "7.8") followed by its label ("Great")
    let dealScoreText = null;
    const scoreEl = Array.from(card.querySelectorAll('div'))
      .find((d) => isLeaf(d) && /^\d+(\.\d+)?$/.test(text(d)));
    if (scoreEl) {
      const label = text(scoreEl.nextElementSibling);
      dealScoreText = label ? `${text(scoreEl)} ${label}` : text(scoreEl);
    }

    // Unreadable card (layout change): drop it, caller sees `skipped`
    if (!priceText || !priceText.trim() || !section || !section.trim()) { skipped++; continue; }

    items.push({
      listingId: card.getAttribute('data-listing-id'),
      section,
      row,
      seats,
      ticketCountText,
      priceText,
      previousPriceText,
      dealScoreText,
      tags,
      soldOut: false,
    });
  }

  // GA tier layout: no listing cards, one row per area
  const gaGrid = document.querySelector('[data-component="GAListingGrid"]');
  if (!cards.length && gaGrid) {
    layout = 'tiers';
    const skipText = /^(incl\. fees|continue|sold out|from)$/i;
    for (const group of Array.from(document.querySelectorAll('[data-testid="ga-listing-tier-group"]'))) {
      tierCount++;
      const labeled = group.hasAttribute('aria-label') ? group : group.querySelector('[aria-label]');
      const label = labeled ? labeled.getAttribute('aria-label').replace(/\s+/g, ' ').trim() : '';
      const m = label.match(/^(.*?),\s*(?:(From\s+(\$[\d,.]+))|(Sold out))\s*$/i);
      if (!m || !m[1]) { skipped++; continue; }
      const area = m[1].trim();
      const soldOut = !!m[4];
      const priceText = soldOut ? null : m[3];
      let ticketCountText = null;
      const tags = [];
      for (const e of Array.from(group.querySelectorAll('*'))) {
        if (!isLeaf(e)) continue;
        const t = text(e);
        if (!t || t === area || t === priceText || skipText.test(t)) continue;
        if (/^Only \d+ left$/i.test(t)) { if (!ticketCountText) ticketCountText = t; continue; }
        if (!tags.includes(t)) tags.push(t);
      }
      items.push({
        listingId: null,
        section: area,
        row: null,
        seats: null,
        ticketCountText,
        priceText,
        previousPriceText: null,
        dealScoreText: null,
        tags,
        soldOut,
      });
    }
  }

  // Seat map: label positions from <text> x/y plus transforms (no getBBox/getCTM)
  let seatMap = null;
  {
    const svgs = Array.from(document.querySelectorAll('svg'));
    const textsOf = (svg) => Array.from(svg.querySelectorAll('text'));
    let svg = svgs.find((sv) => textsOf(sv).some((t) => text(t).toUpperCase() === 'STAGE')) || null;
    if (!svg) {
      let best = 0;
      for (const sv of svgs) {
        const n = textsOf(sv).length;
        if (n >= 20 && n > best) { best = n; svg = sv; }
      }
    }
    if (svg) {
      // 2D affine as [a,b,c,d,e,f]; mul(m, n) applies n first, then m
      const mul = (m, n) => [
        m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
      ];
      const parseTransform = (str) => {
        let m = [1, 0, 0, 1, 0, 0];
        const re = /(\w+)\s*\(([^)]*)\)/g;
        let f;
        while ((f = re.exec(str || ''))) {
          const a = f[2].split(/[\s,]+/).filter(Boolean).map(Number);
          if (a.some((v) => !Number.isFinite(v))) continue;
          let t = null;
          if (f[1] === 'translate' && a.length >= 1) t = [1, 0, 0, 1, a[0], a[1] || 0];
          else if (f[1] === 'scale' && a.length >= 1) t = [a[0], 0, 0, a.length > 1 ? a[1] : a[0], 0, 0];
          else if (f[1] === 'rotate' && a.length >= 1) {
            const r = (a[0] * Math.PI) / 180;
            const c = Math.cos(r);
            const s = Math.sin(r);
            t = [c, s, -s, c, 0, 0];
            if (a.length >= 3) t = mul(mul([1, 0, 0, 1, a[1], a[2]], t), [1, 0, 0, 1, -a[1], -a[2]]);
          } else if (f[1] === 'matrix' && a.length === 6) t = a;
          if (t) m = mul(m, t);
        }
        return m;
      };
      const pointOf = (el) => {
        let x = parseFloat(el.getAttribute('x'));
        let y = parseFloat(el.getAttribute('y'));
        for (let n = el; n && n !== svg; n = n.parentElement) {
          if (!n.hasAttribute || !n.hasAttribute('transform')) continue;
          const m = parseTransform(n.getAttribute('transform'));
          [x, y] = [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
        }
        return [x, y];
      };
      let stage = null;
      const sections = {};
      for (const t of textsOf(svg)) {
        const label = text(t);
        if (!label) continue;
        const [x, y] = pointOf(t);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (label.toUpperCase() === 'STAGE') { if (!stage) stage = { x, y }; continue; }
        if (!(label in sections)) sections[label] = [x, y];
      }
      seatMap = { stage, sections };
    }
  }

  // listingHtml: the smallest element containing every card (for debugging/fixtures)
  let listingHtml = '';
  if (layout === 'tiers') {
    listingHtml = gaGrid.outerHTML;
  } else if (cards.length) {
    let anc = cards[0].parentElement;
    while (anc && !cards.every((c) => anc.contains(c))) anc = anc.parentElement;
    listingHtml = anc ? anc.outerHTML : '';
  }

  return {
    url: String(location.href),
    quantity,
    header: { name, dateText, venueLine },
    jsonLdEvent,
    items,
    skipped,
    cardCount: cards.length,
    listingHtml,
    layout,
    seatMap,
    tierCount,
  };
}
