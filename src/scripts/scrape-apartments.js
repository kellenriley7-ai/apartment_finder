import { saveFreshApartmentsPayload } from "./lib/cache-payload.js";

try {
  const payload = await saveFreshApartmentsPayload();
  console.log(`Saved ${payload.listings.length} Apartments.com listings to data/latest-listings.json`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
