# Ticket Price Tracker

A Chrome extension that tracks StubHub resale prices for shows you're thinking about, so you can see how prices move as the date gets closer and pick a good time to buy.

- **Price check:** on a StubHub event page, click the toolbar button. It saves every listing and shows what changed since your last check.
- **Daily reminder:** at a time you choose, a notification lists the shows you haven't checked today. Click it to open them.
- **Charts:** your shows at a glance, and for each show a grid of prices by seating area (level and view of the stage), with history.

Everything stays in your own Chrome. No account, no server, and the extension never visits StubHub on its own.

> Not affiliated with StubHub. It reads the page you're looking at, the way you would. StubHub can change its pages at any time, which may break price checks until the extension is updated.

## Install

You need Google Chrome on a computer (Mac, Windows or Linux). It doesn't work on phones.

1. **Download.** On this GitHub page, click the green **Code** button, then **Download ZIP**.
2. **Unzip it somewhere permanent**, like your Documents folder. Chrome runs the extension from this folder, so don't delete or move it later.
3. In Chrome, go to **`chrome://extensions`** (type it into the address bar).
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and choose the **`extension`** folder inside the folder you unzipped. Choose `extension` itself, not the folder around it.
6. Click the puzzle-piece icon in Chrome's toolbar and pin **Ticket Price Tracker**.

Chrome may warn you about developer-mode extensions. That's expected for extensions that aren't installed from the Chrome Web Store.

**Mac users:** for reminders to show up, allow Chrome notifications in System Settings → Notifications → Google Chrome. To keep the daily reminder on screen until you dismiss it, set its Alert Style to **Persistent**. There are usually two "Google Chrome" entries; the second one handles notifications that should stay on screen, so change that one and your other Chrome notifications can stay temporary. See the [user guide](docs/user-guide.md#daily-reminder) for how to check which entry it is.

### Updating to a new version

1. On the charts page, click **Export data** to save a backup first.
2. Download the new ZIP and replace the old files **in the same folder** you installed from.
3. Go to `chrome://extensions` and click the reload icon on the Ticket Price Tracker card.

Keep the same folder. Chrome treats a copy loaded from a different folder as a new extension that starts with no data. If that happens, use **Import a backup file** on the charts page to bring your data back.

## Quick start

1. Open a show's event page on stubhub.com.
2. Click the extension button, then **Watch this show**. Check the date, time and **time zone**, set how many tickets you want (default 2), and click **Watch this show**.
3. Come back each day (the reminder helps) and click **Price check**.
4. Click **Open charts** to see the trends.

The full guide is in **[docs/user-guide.md](docs/user-guide.md)**.

## Privacy

- Your data is stored only in this Chrome profile on this computer. Nothing is sent anywhere.
- The extension asks for no website access. It can only read a StubHub tab when you click its button on that tab.
- Permissions: `activeTab` and `scripting` (read the current tab when you click), `storage` and `unlimitedStorage` (save your history), `alarms` and `notifications` (the daily reminder).

## For developers

No build step. The extension is plain JavaScript in `extension/`, with Chart.js included in `extension/vendor/`.

```sh
npm install
npm test                  # Node 24 or newer
node tools/make-icon.js   # regenerate extension/icons/
```

`docs/notes/stubhub-page.md` describes what the page reader looks for. The version is in `extension/manifest.json` (currently 0.4.0) and shows at the bottom of the charts page.

## License

MIT. See [LICENSE](LICENSE). Chart.js is MIT-licensed by the Chart.js contributors.
