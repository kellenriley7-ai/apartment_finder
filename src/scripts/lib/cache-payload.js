import { readListingsCache, writeListingsCache } from "../../storage.js";
import { fetchApartmentsListings } from "../../adapters/apartments.js";
import {
  DEFAULT_ALLOWED_AREAS,
  DEFAULT_ALLOWED_LOCALITIES,
  DEFAULT_ALLOWED_ZIP_CODES,
  DEFAULT_SCRAPE_FILTERS,
  buildDefaultSearchUrls
} from "../../config.js";
import { syncListingsToGoogleSheet } from "../../google-sheets.js";

export async function buildFreshApartmentsPayload() {
  const listings = await fetchApartmentsListings({
    areaNames: DEFAULT_ALLOWED_AREAS,
    neighborhoods: ["Los Angeles"],
    zipCodes: DEFAULT_ALLOWED_ZIP_CODES,
    localities: DEFAULT_ALLOWED_LOCALITIES,
    searchUrls: buildDefaultSearchUrls(
      DEFAULT_ALLOWED_ZIP_CODES,
      DEFAULT_SCRAPE_FILTERS,
      DEFAULT_ALLOWED_AREAS
    ),
    ...DEFAULT_SCRAPE_FILTERS,
    sources: ["selenium"]
  });

  return {
    lastRefreshAt: new Date().toISOString(),
    sourceSummary: [
      {
        key: "selenium",
        label: "Undetected Chrome",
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
  const sheetSync = await syncListingsToGoogleSheet(payload);
  return {
    ...payload,
    sheetSync
  };
}

export async function loadExistingPayload() {
  return readListingsCache();
}
