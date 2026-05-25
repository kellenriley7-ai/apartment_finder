import "dotenv/config";

import { loadExistingPayload } from "./lib/cache-payload.js";

const remoteUrl = process.env.REMOTE_DASHBOARD_URL;
const syncSecret = process.env.SYNC_SECRET;

if (!remoteUrl) {
  console.error("REMOTE_DASHBOARD_URL is required.");
  process.exit(1);
}

if (!syncSecret) {
  console.error("SYNC_SECRET is required.");
  process.exit(1);
}

const payload = await loadExistingPayload();
if (!payload?.listings?.length) {
  console.error("No cached listings found. Run npm run scrape:apartments first.");
  process.exit(1);
}

const response = await fetch(`${remoteUrl.replace(/\/$/, "")}/api/import`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-sync-secret": syncSecret
  },
  body: JSON.stringify(payload)
});

if (!response.ok) {
  const text = await response.text();
  console.error(`Remote sync failed (${response.status}): ${text}`);
  process.exit(1);
}

const result = await response.json();
console.log(`Synced ${result.imported} listings to ${remoteUrl}`);
