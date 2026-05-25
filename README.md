# LA Apartment Radar

A shareable LA apartment-hunting dashboard with:

- filterable listings across neighborhoods and budget ranges
- an `undetected-chromedriver` Apartments.com scrape path
- optional Google Sheets export after each scrape
- pipeline artifacts for `seen`, review queue, favorites, and last-run health
- optional sample seed data for demos and UI testing
- a polished web UI you can publish and share with a friend

## How it works

The app runs a Python `undetected-chromedriver` worker against Apartments.com, parses visible listings into apartment cards, stores the latest results in `data/latest-listings.json` or optional Supabase storage, and can overwrite a Google Sheet tab with the latest scrape rows.

The dashboard follows a resilient monitoring pipeline:

- fetched listings are normalized into one schema
- every listing gets a stable `seen` record
- newly matching listings are added to `data/review_queue.json`
- saved listings are tracked in `data/favorites.json`
- source health and run summaries are written to `data/last_run.json` and `data/logs/*.jsonl`

## Important note

`undetected-chromedriver` can reduce basic webdriver fingerprinting, but it does not guarantee access. Apartments.com may still block automated sessions. This implementation includes:

- a persistent Chrome user-data directory
- optional visible Chrome mode
- manual recovery prompts
- debug snapshots in `data/debug/`

That makes it practical for local use on your Mac, but not something I’d trust in a cheap hosted container.

## Local setup

Install Node dependencies:

```bash
npm install
```

Install Python scraper dependencies:

```bash
python3 -m pip install undetected-chromedriver selenium
```

Start the dashboard:

```bash
npm run dev
```

Open `http://localhost:3000`.

To run a cache refresh manually:

```bash
npm run scrape:uc
```

If Google Sheets is configured, that same scrape command also syncs the current listings into your spreadsheet.

## Required undetected-chromedriver config

Set these variables locally:

- `APARTMENTS_SEARCH_URL`
- `UCD_PYTHON_BIN`
- `UCD_CHROME_BINARY`
- `UCD_USER_DATA_DIR`

Useful optional settings:

- `UCD_PROFILE_DIRECTORY`
- `UCD_HEADLESS=false`
- `UCD_MANUAL_RECOVERY=true`
- `UCD_TIMEOUT_MS=60000`
- `UCD_PAGE_DELAY_MS=3500`
- `UCD_MAX_PAGES=12`
- `UCD_SEARCH_DELAY_MS=4500`
- `UCD_DEBUG_DIR`
- `UCD_SOURCE_LABEL`
- `ALLOWED_ZIP_CODES`
- `ALLOWED_LOCALITIES`
- `APARTMENTS_ZIP_SLUG_OVERRIDES`
- `APARTMENTS_EXTRA_SEARCH_SLUGS`
- `GOOGLE_SHEETS_SPREADSHEET_ID`
- `GOOGLE_SHEETS_SHEET_NAME`
- `GOOGLE_SERVICE_ACCOUNT_KEY_FILE`
- `GOOGLE_SERVICE_ACCOUNT_JSON`

Example `.env` values:

```bash
APARTMENTS_SEARCH_URL=https://www.apartments.com/apartments/los-angeles-ca/min-2-bedrooms-2-bathrooms-under-4000/fitness-center/?bb=zxy-y07gnN2rht4I
ALLOWED_ZIP_CODES=90004,90005,90020,90025,90029,90064,90066,90291,90292
ALLOWED_LOCALITIES=Hollywood
APARTMENTS_ZIP_SLUG_OVERRIDES=90291=venice-ca-90291,90292=marina-del-rey-ca-90292
APARTMENTS_EXTRA_SEARCH_SLUGS=hollywood-ca
UCD_PYTHON_BIN=python3
UCD_CHROME_BINARY=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome
UCD_USER_DATA_DIR=/Users/yourname/Documents/la-apartment-dashboard/.uc-chrome-profile
UCD_PROFILE_DIRECTORY=Default
UCD_HEADLESS=false
UCD_MANUAL_RECOVERY=true
UCD_TIMEOUT_MS=60000
UCD_PAGE_DELAY_MS=3500
UCD_MAX_PAGES=12
UCD_SEARCH_DELAY_MS=4500
GOOGLE_SHEETS_SPREADSHEET_ID=your-spreadsheet-id
GOOGLE_SHEETS_SHEET_NAME=Listings
GOOGLE_SERVICE_ACCOUNT_KEY_FILE=/Users/yourname/Documents/la-apartment-dashboard/google-service-account.json
```

The dashboard defaults are aligned to that Apartments.com search URL:

- apartments only
- minimum `2` bedrooms
- minimum `2` bathrooms
- maximum rent `$4000`
- minimum `1000` sq ft
- `fitness center`
- the map boundary encoded by the `bb=` query parameter

The scraper now walks paginated results one page at a time with a built-in delay between page loads. By default it waits `3500` ms between pages, waits `4500` ms between different ZIP searches, and stops after `12` pages per ZIP as a safety guard; you can tune those with `UCD_PAGE_DELAY_MS`, `UCD_SEARCH_DELAY_MS`, and `UCD_MAX_PAGES`.

Instead of relying on one broad map-bounded search, the default scrape strategy now hits one Apartments.com ZIP page at a time for your allowed ZIP codes, plus any extra locality pages you specify such as `hollywood-ca`, and then dedupes the combined results. That is a much better fit for your Westside + central LA target area.

## Google Sheets setup

1. In Google Cloud, enable the Google Sheets API.
2. Create a service account and download its JSON key.
3. Create a Google Sheet and share it with the service account email as an editor.
4. Set `GOOGLE_SHEETS_SPREADSHEET_ID` and either `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` or `GOOGLE_SERVICE_ACCOUNT_JSON`.
5. Run `npm run scrape:selenium`.

Each scrape overwrites the `Listings` tab with one row per apartment. The exported columns include scrape timestamp, listing title, price, beds, baths, square footage, availability date, address, contact info, pet/parking flags, description, and source metadata.

## ZIP allowlist

The scraper can keep only listings whose parsed address ZIP is in your selected set. Set `ALLOWED_ZIP_CODES` as a comma-separated list.

The current default allowlist is:

- `90004`
- `90005`
- `90020`
- `90025`
- `90029`
- `90064`
- `90066`
- `90291`
- `90292`

The default locality allowlist also includes:

- `Hollywood`

## Cheapest recommended setup

1. Run the undetected Chrome scrape on your Mac.
2. Keep the dashboard deployed separately on Render.
3. Sync scraped results from your Mac to the deployed dashboard.

This is cheaper and more reliable than trying to run browser automation inside a low-cost hosted container.

## Render setup

The included [render.yaml](/Users/kellenriley/Documents/la-apartment-dashboard/render.yaml) is configured for the dashboard-only setup.

Set these env vars in Render:

- `NODE_ENV=production`
- `ALLOW_SERVER_REFRESH=false`
- `SYNC_SECRET=<a long random string>`

Optional:

- `SUPABASE_URL=<your project URL>`
- `SUPABASE_SERVICE_ROLE_KEY=<service role key>`
- `SUPABASE_LISTING_CACHE_TABLE=listing_cache`

With this setup, Render serves the dashboard and stored data, while your Mac handles scraping.

## Local scrape and sync

Run a local scrape only:

```bash
npm run scrape:uc
```

Run scrape plus sync to your deployed dashboard:

```bash
npm run scrape:sync
```

## If scraping gets blocked

The scraper saves debug snapshots to `data/debug/` and can pause for manual recovery.

Typical recovery flow:

1. Quit Chrome completely.
2. Reuse a stable undetected Chrome profile directory.
3. Run `npm run scrape:uc`.
4. If the browser lands on an access-denied page, manually navigate until listings are visible.
5. Return to Terminal and press Enter when prompted.

## Useful commands

```bash
npm run dev
npm run scrape:uc
npm run scrape:selenium
npm run scrape:apartments
npm run sync:remote
npm run scrape:sync
```

`scrape:selenium` and `scrape:apartments` are kept as compatibility aliases and now use the same undetected-chromedriver path.

## Pipeline artifacts

The app maintains these local files:

- `data/latest-listings.json`
- `data/seen.json`
- `data/review_queue.json`
- `data/favorites.json`
- `data/last_run.json`
- `data/logs/*.jsonl`

## Project structure

```text
public/
  app.js
  index.html
  styles.css
src/
  adapters/
    apartments.js
    seed.js
  python/
    uc_scrape.py
  scripts/
    scrape-apartments.js
    scrape-and-sync.js
    sync-remote-cache.js
  server.js
  storage.js
data/
  latest-listings.json
  seed-listings.json
render.yaml
supabase/
  schema.sql
```

## Notes

- This scraper is local-first.
- If Apartments.com changes page text or layout, the parser in [apartments.js](/Users/kellenriley/Documents/la-apartment-dashboard/src/adapters/apartments.js) may need a small refresh.
