# StubHub event page (saved fixture: test/fixtures/seated-arena.html)

Fixture: Sample Band, Arena, 2027-01-09. "Showing 64 of 64"; 64 listing cards.

## Selectors (extension/lib/scrape.js)
- Card: `a[data-listing-id]` containing "incl. fees" (data-listing-id also appears on 64 image wrappers; ignored). `listingId` = that attribute.
- Section: first `h3` in card ("Section 419" -> "419"; GA cards keep full text, e.g. "Pit General Admission"; 2 such cards).
- Row/seats: the `p` beside the h3: "Row 6 · Seats 9 - 10" or "Row 14" (none for GA).
- Left column = h3's grandparent. Its leaf `p`/`span` texts: ticket count (`/^\d+ tickets?( together)?$/`) else tags.
- Price: the sibling element before the `p` "incl. fees" (data-testid="all-in-pricing-fee-disclosure"); `<s>` inside = previous price, other `$` leaf = current.
- Deal score: leaf `div` with a bare number, plus its next sibling label -> "7.8 Great".
- Header: `h1` = name; `[data-testid="event-detail-header-date-button"]` = date ("Sat, Jan 9 • 7:30 PM"); venue = next leaf text in h1's grandparent ("Example Arena, New York, New York, USA").
- No hashed `bway-*` classes used. No `ensemble_*` classes used either (text/structure/data attributes only).
- Show more: any `button` whose text starts "Show more".

## JSON-LD
3 blocks: MusicEvent, WebSite, Organization. MusicEvent has name, startDate "2027-01-09T19:30:00" (local venue time, NO offset), doorTime same, location {name "Example Arena", address {streetAddress, addressLocality "New York", addressRegion "New York", postalCode, addressCountry "USA"}}, offers.lowPrice (745.61, USD, excludes nothing guaranteed), performer[].name, url.

## Quantity
Read from `quantity=` in location.search. No selected-quantity control was detectable in the saved page, so null when absent.

## Oddities
- One card says "2 tickets" (no "together") - the Pit GA listing; 63 say "tickets together".
- Tags also include "Only 4 left", "Fan favorite", "Club access", "Exclusive entry", "...Row of Section" variants.
- 9 cards have a struck-through previous price.

## Unreadable cards
Cards whose price or section can't be read are dropped from `items`; `scrapePage` also returns `cardCount` (cards found) and `skipped` (dropped). Caller: report "N listings couldn't be read"; `cardCount > 0 && items.length === 0` means the layout changed.
