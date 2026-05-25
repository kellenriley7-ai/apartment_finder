import "dotenv/config";

import { saveFreshApartmentsPayload } from "./lib/cache-payload.js";

try {
  const payload = await saveFreshApartmentsPayload();
  console.log(`Saved ${payload.listings.length} scraped listings to data/latest-listings.json`);
  if (payload.sheetSync?.ok) {
    console.log(
      `Synced ${payload.sheetSync.rowCount} listings to Google Sheets tab "${payload.sheetSync.sheetName}".`
    );
  } else if (payload.sheetSync?.skipped) {
    console.log(`Skipped Google Sheets sync: ${payload.sheetSync.reason}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
