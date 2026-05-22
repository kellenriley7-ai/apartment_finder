import { readListingsCache, writeListingsCache } from "../../storage.js";
import { fetchApartmentsListings } from "../../adapters/apartments.js";

export async function buildFreshApartmentsPayload() {
  const listings = await fetchApartmentsListings({
    neighborhoods: ["Los Angeles"],
    sources: ["apartments"]
  });

  return {
    lastRefreshAt: new Date().toISOString(),
    sourceSummary: [
      {
        key: "apartments",
        label: "Apartments.com Browser Scraper",
        ok: true,
        count: listings.length
      }
    ],
    listings
  };
}

export async function saveFreshApartmentsPayload() {
  const payload = await buildFreshApartmentsPayload();
  await writeListingsCache(payload);
  return payload;
}

export async function loadExistingPayload() {
  return readListingsCache();
}
