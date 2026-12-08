# User guide

How to use Ticket Price Tracker once it's installed. For installing and updating, see the [README](../README.md).

## The idea

Resale prices move as a show gets closer. They might climb, sag, or crash in the last day or two. The tracker records what's for sale each time you check, so you can see the pattern for a show and compare it with others.

The more often you check, the better the picture. Once a day is plenty.

## Watch a show

1. Open the show's event page on stubhub.com.
2. Click the Ticket Price Tracker button in the toolbar. It shows **Not watched yet** with the details it found.
3. Check them:
   - **Date** and **Time** of the show.
   - **Time zone** of the venue, not yours. It's guessed from the page and the venue's city, and the guess is best for US venues, so check it. This decides when the show counts as over.
   - **Tickets:** how many you'd buy together (default 2). Prices are for that many seats together.
   - **Run label** (optional): a name for a set of nights, like "NYE run". Shows by the same artist at the same venue on nearby dates are grouped anyway.
4. Click **Watch this show**.

## Do a price check

On the show's StubHub page, click the extension button, then **Price check**. It clicks "Show more" until every listing is loaded, then saves them all. This takes a few seconds. You can close the popup while it works.

When it's done, the popup shows how many listings it saved, the cheapest price per seating area, and the change since your last check.

If it says no listings were found or the page layout changed, nothing bad was saved. StubHub may have changed its page. Try again later, or check for an update to the extension.

Prices always include StubHub's fees.

## Get back to a show quickly

Every watched show has an **Open on StubHub ↗** link: in the popup (when you're not on a StubHub page), on the charts home page, and at the top of each show's page. It opens the live listing at your ticket count, so you don't need bookmarks.

## Daily reminder

On the charts page, under **Reminder**, choose a time and click **Save reminder**. At that time, if any watched show hasn't been checked today, Chrome shows a notification that stays on screen until you click or dismiss it. Click it to open those shows.

- Reminders only fire while Chrome is open. A missed one appears the next time Chrome starts.
- No notification means you're all caught up.
- Shows drop off on their own once their start time passes.
- On a Mac, allow Chrome notifications in System Settings → Notifications → Google Chrome.
- On a Mac, the reminder stays on screen only if Chrome's alert style is **Persistent**. With **Temporary**, it disappears after a few seconds into Notification Center. There are usually two "Google Chrome" entries in Notifications: one for ordinary Chrome notifications and one for notifications that should stay on screen, usually the second. Set that one to **Persistent** so the reminder stays and other Chrome notifications don't. To check which entry it is, open the charts page, right-click → **Inspect** → **Console**, paste this line, and press Return. If it disappears, try the other entry.

  ```js
  chrome.notifications.create('stay-test', { type: 'basic', iconUrl: 'icons/icon128.png', requireInteraction: true, title: 'Ticket Price Tracker test', message: 'This should stay until you dismiss it.' })
  ```

## Reading the charts

Click **Open charts** in the popup.

### Home

Your shows, grouped by run. Finished shows are tucked into a collapsed section at the bottom. Click a show to open it.

Under each show, the last-checked time is colored so you can see what needs a check:

- **Green:** checked today.
- **Yellow:** last checked yesterday.
- **Red:** last checked two or more days ago, or never checked.

"Today" means since midnight on your computer, the same as the daily reminder. Paused and finished shows aren't colored.

To stop tracking a show, click **Remove** under its StubHub link, or on the show's own page. You'll be asked to confirm first, because removing deletes the show and all its saved checks. Export first if you want a copy. **Pause** on the show's page stops reminders but keeps the history.

**Compare shows** plots each show's price over its final 30 days, lined up by days until the show. Use it to see how prices moved as each show got closer, for example whether they dropped in the last week.

Click the chips above the chart to choose what it shows:

- **Shows:** each show you watch. Upcoming shows start on and finished ones start off. Each show keeps one color.
- **Tickets:** **All seats** (the whole show) plus ticket types: **Floor GA** (standing: pit, general admission), **Floor seated**, **Lower**, **Middle**, **Upper**, **Balcony** and **Other**. Each type has its own line style. Only **All seats** is on at first.
- **Price:** **Median** (the typical price) or **Lowest** (the cheapest ticket to get in the door).

Your picks are saved. Checks from more than 30 days before a show aren't on this chart.

**Time on the charts:** the bottom of each chart counts days until the show. When everything on a chart is within 2 days of the show, it counts hours instead. Point at a dot to see its exact time, like "5 h out".

### A show with assigned seats

The show page is a grid:

- **Rows** are levels: Floor, Lower, Middle, Upper, Balcony.
- **Columns** are the view of the stage: Facing stage, Side far, Side near, Beside/behind stage. Floor is split into Front, Middle and Back.
- Each box shows the **median price** big, then the **lowest price** and **how many listings**.
- The arrow and color show the change since your last check on an earlier day. **Green** is cheaper, **red** is pricier.
- A faded box has only one or two listings, so its price can jump around.

Click a box to see its price history and the sections in it. The solid line is the lowest price, the dotted line is the median, and the bars count how many listings were in that area at each check (not tickets sold).

The grouping comes from StubHub's seat map. If a section lands in the wrong box, click **Move to…** next to it and pick the right level and view. **Automatic** puts it back. Your fix applies to every show at that venue.

### A general-admission show

Venues without assigned seats show one row per area (for example General Admission, Balcony), with the lowest price and tickets left, or **Sold out**.

### Other things to know

- **Placeholder listings** (seat numbers 9000 and up) are sellers holding a spot without real seats. They're left out of the prices, and the page says how many were skipped.
- **Gone** listings sold or were pulled since the last check. **New** listings appeared since then. That's a rough sign of how fast tickets are moving.
- **One check per venue** is enough to learn its seat map. Other shows you watch at the same venue use it too.

## Back up your data

Your history lives only in this Chrome profile. If Chrome is reinstalled or the profile is removed, it's gone.

- Click **Export data** on the charts page now and then. It saves one file with everything. The page nudges you after 14 days.
- **Import a backup file** restores a backup, or merges one into what you have. Nothing is duplicated.

## Troubleshooting

- **The button says to open a StubHub event page:** you're on a different site or a StubHub page that isn't a single event. Open the event itself.
- **"Interrupted — try again":** the tab was closed or reloaded during the check. Click **Price check** again.
- **No reminder:** Chrome was closed at that time, notifications are blocked for Chrome, or every show was already checked today. Also check Notification Center: on a Mac with the Temporary alert style, the reminder only shows for a few seconds.
- **My data disappeared after updating:** you probably loaded the new version from a different folder. Load it from the original folder, or import your latest backup.
