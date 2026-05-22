# LA Apartment Radar

A shareable apartment-hunting dashboard for Los Angeles with:

- filterable listings across neighborhoods and budget ranges
- an Apartments.com browser-scraper path plus cached results
- a polished web UI you can publish and send to a friend
- optional sample seed data for demos and UI testing
- a local scrape-to-cloud sync path that keeps your deployed dashboard updated

## What this is good for

This project gives you a practical base for apartment discovery without juggling many tabs. It is designed so you can:

- tune filters for neighborhoods, price, beds, baths, pet policy, parking, and keywords
- refresh listings from a local Chrome-powered Apartments.com scrape
- copy a share link that opens the same filtered view for someone else
- add more adapters later for additional listing sites or APIs

## Apartments.com note

This version is set up around a browser-session scrape of Apartments.com instead of a plain server-side fetch. In practice, Apartments.com may still block some automated sessions with edge protection. When that happens, the dashboard keeps the last successful cached scrape in `data/latest-listings.json` so your published view still has something shareable.

If you received written permission from Apartments.com support for personal, noncommercial use, keep that for your records. This project does not include or rely on any official Apartments.com API.

## Local setup

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

To run a dedicated scrape and update the local cache:

```bash
npm run scrape:apartments
```

Helpful environment variables:

- `CHROME_PATH` to point at a Chrome/Chromium binary
- `APARTMENTS_USER_DATA_DIR` to reuse a Chrome profile that can already access Apartments.com
- `APARTMENTS_SEARCH_URL` to target a different Apartments.com search page
- `REMOTE_DASHBOARD_URL` for pushing scraped results to your deployed dashboard
- `SYNC_SECRET` to authorize imports into the deployed dashboard
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for persistent hosted storage

## Cheapest recommended setup

Use this architecture:

1. Deploy the dashboard to Render.
2. Run the scraper on your own Mac.
3. Sync the scraped results from your Mac to the deployed dashboard.
4. Optionally add Supabase so the deployed cache survives service restarts.

This is the sweet spot because the website hosting is cheap, while the browser scrape stays on a machine that already has Chrome and looks more like a normal user session.

## Render setup

You can deploy with the included [render.yaml](/Users/kellenriley/Documents/la-apartment-dashboard/render.yaml).

### Render environment

Set these in Render:

- `NODE_ENV=production`
- `ALLOW_SERVER_REFRESH=false`
- `SYNC_SECRET=<a long random string>`

Optional but recommended:

- `SUPABASE_URL=<your project URL>`
- `SUPABASE_SERVICE_ROLE_KEY=<service role key>`
- `SUPABASE_LISTING_CACHE_TABLE=listing_cache`

If you skip Supabase, the app still works, but imported data may be lost when the service is rebuilt or restarted.

## Supabase setup

1. Create a Supabase project.
2. Open the SQL editor.
3. Run [schema.sql](/Users/kellenriley/Documents/la-apartment-dashboard/supabase/schema.sql).
4. Copy your project URL and service role key into Render env vars.

## Local Mac sync setup

Create a local `.env` from [.env.example](/Users/kellenriley/Documents/la-apartment-dashboard/.env.example) and fill in:

- `REMOTE_DASHBOARD_URL`
- `SYNC_SECRET`
- `CHROME_PATH`
- `APARTMENTS_USER_DATA_DIR`

Then run:

```bash
npm install
npm run scrape:sync
```

That command:

- opens Apartments.com through local Chrome
- parses the visible LA listings
- saves the cache locally
- sends the cache to your deployed dashboard through `/api/import`

## Scheduling on your Mac

You have a ready-made LaunchAgent template in [com.laapartmentradar.scrape.plist](/Users/kellenriley/Documents/la-apartment-dashboard/ops/com.laapartmentradar.scrape.plist).

Edit the command inside it to set:

- your real `REMOTE_DASHBOARD_URL`
- your real `SYNC_SECRET`

Then load it:

```bash
cp ops/com.laapartmentradar.scrape.plist ~/Library/LaunchAgents/com.laapartmentradar.scrape.plist
launchctl unload ~/Library/LaunchAgents/com.laapartmentradar.scrape.plist 2>/dev/null || true
launchctl load ~/Library/LaunchAgents/com.laapartmentradar.scrape.plist
```

It is set to run three times a day by default.

## Useful commands

```bash
npm run dev
npm run scrape:apartments
npm run sync:remote
npm run scrape:sync
```

## Deploy options

This app works well on:

- [Render](https://render.com/)
- [Railway](https://railway.app/)
- [Fly.io](https://fly.io/)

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
  scripts/
    scrape-apartments.js
    scrape-and-sync.js
    sync-remote-cache.js
  server.js
  storage.js
data/
  latest-listings.json
  seed-listings.json
ops/
  com.laapartmentradar.scrape.plist
supabase/
  schema.sql
```

## Next upgrades I’d recommend

- add favorites, notes, and thumbs-up/down scoring
- improve the Apartments.com parser with a profile/session that consistently passes bot protection
- add neighborhood scoring and “send me only new matches” notifications
