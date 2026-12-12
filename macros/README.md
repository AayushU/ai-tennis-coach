# Macros

A personal nutrition, weight-trend and energy-expenditure tracker that runs entirely in the browser.
It is a static web app (no server, no build step, no account): everything you log is stored on your
own device in the browser's IndexedDB.

- **Dashboard** – weekly nutrition grid, expenditure, weight trend, energy balance, goal progress, habits
- **Food log** – hour-by-hour timeline, day pills with macro progress, copy/clear day, partly-logged days
- **Strategy** – weekly check-in, coached or manual program, goals and goal history
- **Detail screens** – weight trend and expenditure charts (1W–All, scrubbable), insights, per-month data lists,
  energy balance, goal progress, habits, nutrient overview with micronutrients
- **Food search** – your own history, bundled USDA foods (offline), Open Food Facts (online), quick add,
  custom foods
- **Barcode scanner** – camera scanning, photo fallback and typed numbers
- **Import / backup** – brings in MacroFactor export files; one-file JSON backup and restore
- **Weight sync** – optional: pulls your daily scale weight from Google Health

## Running it

Any static file host works. From this folder:

```sh
python3 -m http.server 8000      # then open http://localhost:8000/
```

On GitHub Pages the app lives under `/macros/` of the site that serves this repository
(for example `https://<user>.github.io/<repo>/macros/`) once this folder is on the published branch.

The camera (barcode scanning) and the offline service worker need **HTTPS** or `localhost`.

### Installing on an iPhone

1. Open the app's URL in **Safari**.
2. Share → **Add to Home Screen**.
3. Open it from the home screen and import your data there. The home-screen app has its own storage,
   separate from the Safari tab.

The first time you scan a barcode, iOS asks for camera permission.

## Bringing in your data

More → **Import data**, then choose both export files together:

| File | Where it comes from | What it provides |
| --- | --- | --- |
| "All data" workbook (`.xlsx`) | MacroFactor → More → Data Management → Data Export | scale weights, trend weight, expenditure, programs, goals, profile, daily totals, custom foods and recipes |
| Granular food log (`.csv`) | same screen | every logged food; also builds your personal food library with serving sizes |

Importing again replaces the earlier import and keeps whatever you logged in this app.
The files are read on the device; nothing is uploaded anywhere.

**Your data is not part of this repository.** Nothing personal is bundled with the app, so it is safe to host
publicly; each device gets its data through Import or Restore.

### Backups

Browsers can evict site data (and deleting the home-screen app removes it). Use More → **Back up** regularly;
it downloads one JSON file that More → Import data can restore on any device.

## Weight sync from Google Health

Optional. Once connected, the app asks Google Health for your recent weigh-ins every time it is opened or
brought back to the foreground (at most once a minute while today has no weight yet, every half hour after
that), so a weight logged in Google Health shows up here the same day without typing it again.

Apple Health cannot be read by a web app — Apple only lets native apps use HealthKit — so Google Health is
the route this app supports. Weigh-ins have to reach Google Health: logged in its app, or sent there by a
connected scale or app.

### One-time setup

Google only hands health data to an app registered in a Google Cloud project, so you register this one under
your own Google account (free; easiest on a computer). More → Settings → Google Health → **How to set this
up** shows the same steps with copy buttons for the exact values.

1. Open <https://console.cloud.google.com> and pick a project, or create one.
2. **APIs & Services → Library** → **Google Health API** → **Enable**.
3. **Google Auth Platform → Audience**: user type **External**, then **Publish app**. While the app stays in
   "Testing", Google ends the sign-in every 7 days.
4. **Data Access → Add or remove scopes** → add
   `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`.
5. **Clients → Create client** → **Web application**, with the app's origin under *Authorized JavaScript
   origins* (for GitHub Pages `https://<user>.github.io`) and the app's address, ending in a slash, under
   *Authorized redirect URIs* (`https://<user>.github.io/<repo>/macros/`).
6. In the app: More → Settings → Google Health. Paste the **Client ID** and **Client secret**, tap
   **Connect Google Health**, and allow the health-measurements permission. Google's "hasn't verified this
   app" warning is expected for a personal project (Advanced → Go to …).

Connect in the copy of the app you actually use: the home-screen app and the Safari tab keep separate
settings. If the sign-in page does not come back to the home-screen app, use *Sign-in did not return to the
app?* in the same section: copy the sign-in link, sign in from Safari, and paste the code it shows.

### What it does with your data

- The app talks to Google directly from your device (sign-in with the authorization-code flow and PKCE,
  read-only scope). There is no server in between, and nothing is written to Google Health.
- The client ID, client secret and sign-in tokens are stored only in the browser's local storage on that
  device. They are not part of backup files and never belong in this repository.
- A weight typed into the app, or brought in by an import, is never replaced. A day that was filled from
  Google Health follows Google if the reading changes there. When a day has several weigh-ins, the first of
  the day is used. Deleting a synced weigh-in in the app keeps it deleted.
- Each check asks for the last 30 days (further back after a long gap, up to a year).

The sync was built from Google's published description of the Health API (v4) and is covered by tests
against simulated responses (`tests/ghealth.test.js`).

## Food data

| Source | Used for | Licence |
| --- | --- | --- |
| Your own log | recent / frequent foods, serving sizes you actually use | yours |
| USDA National Nutrient Database for Standard Reference, Release 28 (`data/usda.json`, 8,257 foods) | offline "common foods" search with household measures and micronutrients | US Government work, public domain |
| USDA FNDDS 2021–2023 survey foods (`data/fndds.json`, 5,225 foods) | offline search for prepared and restaurant-style dishes | US Government work, public domain |
| [Open Food Facts](https://world.openfoodfacts.org) | barcode lookups and branded-product search (online) | Open Database License (ODbL); the data is © Open Food Facts contributors |
| [USDA FoodData Central](https://fdc.nal.usda.gov) branded foods | optional extra online search and barcode source; needs a free API key entered in Settings | public domain |

Notes:

- Open Food Facts limits anonymous text search when it is busy. When that happens the app says so and offers a
  retry; barcode lookups and the bundled foods keep working. Scanned products are saved to your library, so
  they work offline afterwards.
- Only the search text or the barcode number is sent to these services.
- `tools/build-usda.py` and `tools/build-fndds.py` regenerate the bundled data files from the USDA downloads.

## Barcode scanning

Browsers with a native `BarcodeDetector` use it; everywhere else (including iPhone Safari) the app loads a
vendored WebAssembly build of ZXing on first use. EAN-13, EAN-8, UPC-A and UPC-E are recognised. If the
camera is unavailable you can take or choose a photo of the barcode, or type the number.

## How the numbers are calculated

All of this lives in `js/lib/algo/` as small dependency-free modules with unit tests.

- **Trend weight** – exponential moving average (α = 0.1 per day) over scale weights, with missing days
  filled by linear interpolation between weigh-ins.
- **Expenditure** – a causal estimate from daily intake and the day-to-day change in trend weight
  (see the header of `expenditure.js` for the exact update rule). Days marked as partly logged, days without
  food and today's incomplete day are left out; with fewer than three logged days in a week the estimate
  holds still.
- **Coached program** – calories = expenditure − goal rate × 3500 kcal/lb ÷ 7; protein ≈ 1.06 g per lb of body
  weight; fat = 30 % of calories; carbohydrate gets the rest. Check-ins are weekly.

Imported history keeps the trend-weight and expenditure values from the export; the app's own calculation
continues from the last imported day. The constants were fitted to one real export, so the expenditure
estimate is an approximation of the original app's behaviour, not a copy of it: expect it to track within a
few tens of kcal, and to differ more after long stretches of sparse logging.

## Development

```sh
cd macros
node --test            # unit tests (Node 20+), no dependencies to install
```

- `index.html`, `css/app.css`, `js/main.js` – entry points
- `js/lib/` – storage (`db.js`, `store.js`), import (`files.js`, `importer.js`), food model and search,
  online lookups, barcode scanning, Google Health sync (`ghealth.js`, `healthsync.js`), algorithms
- `js/ui/` – screens and components (Preact + htm, vendored in `js/vendor/`, no bundler)
- `sw.js` – offline cache. Bump `CACHE` (and `APP_VERSION` in `js/lib/version.js`) with each release: installed copies then
  download the new version and reload themselves once it is ready. More → **Check for updates** does the same on demand.
- Append `?now=2026-12-05T13:41:00` to the URL to freeze the clock when testing

Third-party code and assets shipped in this folder: Preact and htm (MIT / Apache-2.0), `barcode-detector`
(MIT) with `zxing-wasm` / ZXing-C++ (MIT / Apache-2.0), Material Symbols icons (Apache-2.0), DM Sans and
Archivo typefaces (SIL Open Font License).
