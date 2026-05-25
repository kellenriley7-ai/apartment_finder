import "dotenv/config";

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetchApartmentsListings } from "./adapters/apartments.js";
import {
  DEFAULT_ALLOWED_AREAS,
  DEFAULT_ALLOWED_LOCALITIES,
  DEFAULT_ALLOWED_ZIP_CODES,
  getAreaDefinition,
  normalizeAreaName
} from "./config.js";
import { fetchSeedListings } from "./adapters/seed.js";
import {
  appendJsonLog,
  readJsonArtifact,
  readListingsCache,
  writeJsonArtifact,
  writeListingsCache
} from "./storage.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, "../public");

const PORT = process.env.PORT || 3000;
const REFRESH_TTL_MS = 1000 * 60 * 30;
const ALLOW_SERVER_REFRESH =
  process.env.ALLOW_SERVER_REFRESH === "true" || process.env.NODE_ENV !== "production";
const SYNC_SECRET = process.env.SYNC_SECRET || "";
const REVIEW_QUEUE_LIMIT = 40;

const app = express();
app.use(express.json({ limit: "5mb" }));
app.use(express.static(publicDir));

const defaultFilters = {
  areaNames: DEFAULT_ALLOWED_AREAS,
  neighborhoods: [],
  zipCodes: DEFAULT_ALLOWED_ZIP_CODES,
  localities: DEFAULT_ALLOWED_LOCALITIES,
  minPrice: "",
  maxPrice: 4000,
  minBeds: 2,
  minBaths: 2,
  minSqft: 1000,
  petsAllowed: false,
  parking: false,
  keywords: "",
  excludeKeywords: "",
  sort: "newest",
  sources: ["selenium"]
};

let cachedListings = [];
let lastRefreshAt = null;
let sourceSummary = [];
let seenStore = {};
let reviewQueue = [];
let favorites = {};
let lastRun = null;

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function listingKey(listing) {
  return String(listing.id || listing.url || "");
}

function resolveListingZipCode(listing) {
  if (listing?.zipCode) {
    return String(listing.zipCode);
  }

  const match = String(listing?.address || "").match(/\b(\d{5})(?:-\d{4})?\b/);
  return match ? match[1] : "";
}

function resolveListingLocality(listing) {
  if (listing?.locality) {
    return String(listing.locality);
  }

  const match = String(listing?.address || "").match(/,\s*([A-Za-z.\- ]+),\s*CA \d{5}(?:-\d{4})?$/);
  return match ? match[1].trim() : "";
}

function setCacheState(payload) {
  cachedListings = Array.isArray(payload.listings) ? payload.listings : [];
  lastRefreshAt = payload.lastRefreshAt || null;
  sourceSummary = Array.isArray(payload.sourceSummary) ? payload.sourceSummary : [];
}

function normalizeBoolean(value) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    return value === "true" || value === "1" || value.toLowerCase() === "yes";
  }

  return false;
}

function normalizeNumber(value) {
  if (value === "" || value === null || value === undefined) {
    return "";
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "";
}

function parseCsv(value) {
  if (Array.isArray(value)) {
    return value.filter(Boolean).map((part) => String(part).trim()).filter(Boolean);
  }

  if (typeof value !== "string") {
    return [];
  }

  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function normalizeFilters(input = {}) {
  return {
    areaNames: parseCsv(input.areaNames).length ? parseCsv(input.areaNames) : defaultFilters.areaNames,
    neighborhoods: parseCsv(input.neighborhoods).length
      ? parseCsv(input.neighborhoods)
      : defaultFilters.neighborhoods,
    zipCodes: parseCsv(input.zipCodes).length ? parseCsv(input.zipCodes) : defaultFilters.zipCodes,
    localities: parseCsv(input.localities).length ? parseCsv(input.localities) : defaultFilters.localities,
    minPrice: normalizeNumber(input.minPrice ?? defaultFilters.minPrice),
    maxPrice: normalizeNumber(input.maxPrice ?? defaultFilters.maxPrice),
    minBeds: normalizeNumber(input.minBeds ?? defaultFilters.minBeds),
    minBaths: normalizeNumber(input.minBaths ?? defaultFilters.minBaths),
    minSqft: normalizeNumber(input.minSqft ?? defaultFilters.minSqft),
    petsAllowed: normalizeBoolean(input.petsAllowed ?? defaultFilters.petsAllowed),
    parking: normalizeBoolean(input.parking ?? defaultFilters.parking),
    keywords: String(input.keywords ?? defaultFilters.keywords).trim(),
    excludeKeywords: String(input.excludeKeywords ?? defaultFilters.excludeKeywords).trim(),
    sort: String(input.sort ?? defaultFilters.sort),
    sources: parseCsv(input.sources).length ? parseCsv(input.sources) : defaultFilters.sources
  };
}

function matchesArea(listing, areaNames) {
  if (!areaNames.length) {
    return true;
  }

  const haystack = [
    listing.searchArea,
    listing.neighborhood,
    listing.address,
    listing.title,
    listing.description,
    listing.searchUrl
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const locality = resolveListingLocality(listing).toLowerCase();

  return areaNames.some((areaName) => {
    const definition = getAreaDefinition(areaName);
    if (!definition) {
      return false;
    }

    if (normalizeAreaName(listing.searchArea) === normalizeAreaName(areaName)) {
      return true;
    }

    if (definition.localities?.some((value) => locality === String(value).toLowerCase())) {
      return true;
    }

    return (definition.keywords || []).some((keyword) => haystack.includes(keyword.toLowerCase()));
  });
}

function dedupeListings(listings) {
  const byKey = new Map();

  for (const listing of listings) {
    const key = listingKey(listing);
    if (key && !byKey.has(key)) {
      byKey.set(key, listing);
    }
  }

  return [...byKey.values()];
}

function matchesNeighborhood(listing, neighborhoods) {
  if (!neighborhoods.length) {
    return true;
  }

  const haystack = `${listing.neighborhood || ""} ${listing.address || ""} ${listing.title || ""}`.toLowerCase();
  return neighborhoods.some((neighborhood) => haystack.includes(neighborhood.toLowerCase()));
}

function includesKeywords(text, csvKeywords) {
  const keywords = parseCsv(csvKeywords);
  if (!keywords.length) {
    return true;
  }

  const haystack = text.toLowerCase();
  return keywords.every((keyword) => haystack.includes(keyword.toLowerCase()));
}

function excludesKeywords(text, csvKeywords) {
  const keywords = parseCsv(csvKeywords);
  if (!keywords.length) {
    return true;
  }

  const haystack = text.toLowerCase();
  return keywords.every((keyword) => !haystack.includes(keyword.toLowerCase()));
}

function listingPassesFilters(listing, filters) {
  const searchableText = [
    listing.title,
    listing.description,
    listing.neighborhood,
    listing.address
  ]
    .filter(Boolean)
    .join(" ");
  const yearBuilt = Number(listing.yearBuilt);

  if (!matchesNeighborhood(listing, filters.neighborhoods)) {
    return { passed: false, reason: "neighborhood" };
  }

  if (!matchesArea(listing, filters.areaNames || [])) {
    return { passed: false, reason: "areaNames" };
  }

  const localityMatches = filters.localities
    .map((value) => value.toLowerCase())
    .includes(resolveListingLocality(listing).toLowerCase());
  const zipMatches = filters.zipCodes.includes(resolveListingZipCode(listing));
  if ((filters.zipCodes.length || filters.localities.length) && !(zipMatches || localityMatches)) {
    return { passed: false, reason: "zipCodes" };
  }

  if (filters.minPrice !== "" && (listing.price ?? 0) < filters.minPrice) {
    return { passed: false, reason: "minPrice" };
  }

  if (filters.maxPrice !== "" && (listing.price ?? Number.MAX_SAFE_INTEGER) > filters.maxPrice) {
    return { passed: false, reason: "maxPrice" };
  }

  if (filters.minBeds !== "" && (listing.beds ?? 0) < filters.minBeds) {
    return { passed: false, reason: "minBeds" };
  }

  if (filters.minBaths !== "" && (listing.baths ?? 0) < filters.minBaths) {
    return { passed: false, reason: "minBaths" };
  }

  if (filters.minSqft !== "" && (listing.sqft ?? 0) < filters.minSqft) {
    return { passed: false, reason: "minSqft" };
  }

  if (Number.isFinite(yearBuilt) && yearBuilt <= 2010) {
    return { passed: false, reason: "yearBuilt" };
  }

  if (filters.petsAllowed && !listing.petFriendly) {
    return { passed: false, reason: "petsAllowed" };
  }

  if (filters.parking && !listing.parking) {
    return { passed: false, reason: "parking" };
  }

  if (!includesKeywords(searchableText, filters.keywords)) {
    return { passed: false, reason: "keywords" };
  }

  if (!excludesKeywords(searchableText, filters.excludeKeywords)) {
    return { passed: false, reason: "excludeKeywords" };
  }

  return { passed: true, reason: "matched" };
}

function sortListings(listings, sort) {
  const sorted = [...listings];

  if (sort === "priceLow") {
    sorted.sort((a, b) => (a.price ?? Number.MAX_SAFE_INTEGER) - (b.price ?? Number.MAX_SAFE_INTEGER));
    return sorted;
  }

  if (sort === "priceHigh") {
    sorted.sort((a, b) => (b.price ?? 0) - (a.price ?? 0));
    return sorted;
  }

  sorted.sort((a, b) => new Date(b.listedAt).getTime() - new Date(a.listedAt).getTime());
  return sorted;
}

function filterListings(listings, filters) {
  return sortListings(
    listings.filter((listing) => listingPassesFilters(listing, filters).passed),
    filters.sort
  );
}

function buildStats(listings) {
  const pricedListings = listings.filter((listing) => Number.isFinite(listing.price));
  const avgPrice = pricedListings.length
    ? Math.round(pricedListings.reduce((sum, listing) => sum + listing.price, 0) / pricedListings.length)
    : null;

  return {
    total: listings.length,
    avgPrice,
    petFriendly: listings.filter((listing) => listing.petFriendly).length,
    parking: listings.filter((listing) => listing.parking).length
  };
}

function getQueueEntryById(id) {
  return reviewQueue.find((entry) => entry.id === id);
}

function getFavoriteById(id) {
  return favorites[id] || null;
}

function annotateListing(listing) {
  const key = listingKey(listing);
  const queueEntry = getQueueEntryById(key);
  const favorite = getFavoriteById(key);
  const seen = seenStore[key];

  return {
    ...listing,
    isFavorite: Boolean(favorite),
    reviewStatus: queueEntry?.status || "unreviewed",
    queuedAt: queueEntry?.queuedAt || null,
    note: queueEntry?.note || "",
    firstSeenAt: seen?.firstSeenAt || null,
    lastSeenAt: seen?.lastSeenAt || null
  };
}

function annotateListings(listings) {
  return listings.map((listing) => annotateListing(listing));
}

function buildReviewPreview(limit = 8) {
  return reviewQueue
    .slice()
    .sort((a, b) => new Date(b.queuedAt).getTime() - new Date(a.queuedAt).getTime())
    .slice(0, limit)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      price: entry.price,
      address: entry.address,
      url: entry.url,
      status: entry.status,
      queuedAt: entry.queuedAt,
      source: entry.source,
      isFavorite: Boolean(favorites[entry.id]),
      note: entry.note || ""
    }));
}

function buildFavoritesPreview(limit = 8) {
  return Object.values(favorites)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, limit);
}

function buildReviewStats() {
  return {
    totalQueued: reviewQueue.length,
    pending: reviewQueue.filter((entry) => entry.status === "pending").length,
    shortlisted: reviewQueue.filter((entry) => entry.status === "shortlisted").length,
    dismissed: reviewQueue.filter((entry) => entry.status === "dismissed").length,
    favorites: Object.keys(favorites).length
  };
}

function buildResponse(filters, listings) {
  const annotatedListings = annotateListings(listings);

  return {
    filters,
    meta: {
      lastRefreshAt,
      sourceSummary,
      stats: buildStats(annotatedListings),
      reviewStats: buildReviewStats(),
      reviewQueue: buildReviewPreview(),
      favorites: buildFavoritesPreview(),
      lastRun
    },
    listings: annotatedListings
  };
}

async function persistPipelineArtifacts() {
  await Promise.all([
    writeJsonArtifact("seen.json", seenStore),
    writeJsonArtifact("review_queue.json", reviewQueue),
    writeJsonArtifact("favorites.json", favorites),
    writeJsonArtifact("last_run.json", lastRun || {})
  ]);
}

async function logRun(runSummary) {
  const stamp = new Date().toISOString().slice(0, 10);
  await appendJsonLog(`runs-${stamp}.jsonl`, runSummary);
}

function createQueueEntry(listing) {
  return {
    id: listingKey(listing),
    title: listing.title,
    price: listing.price,
    address: listing.address,
    url: listing.url,
    source: listing.source,
    queuedAt: new Date().toISOString(),
    status: "pending",
    note: ""
  };
}

function enqueueListing(listing) {
  const id = listingKey(listing);
  if (!id) {
    return false;
  }

  const existing = getQueueEntryById(id);
  if (existing) {
    return false;
  }

  reviewQueue.unshift(createQueueEntry(listing));
  if (reviewQueue.length > REVIEW_QUEUE_LIMIT) {
    reviewQueue = reviewQueue.slice(0, REVIEW_QUEUE_LIMIT);
  }

  return true;
}

function updateSeen(listing, sourceKey) {
  const id = listingKey(listing);
  if (!id) {
    return { isNew: false };
  }

  const now = new Date().toISOString();
  const existing = seenStore[id];
  if (existing) {
    seenStore[id] = {
      ...existing,
      lastSeenAt: now,
      source: sourceKey || existing.source
    };
    return { isNew: false };
  }

  seenStore[id] = {
    firstSeenAt: now,
    lastSeenAt: now,
    source: sourceKey || listing.sourceKey || listing.source || "unknown"
  };
  return { isNew: true };
}

function summarizeSourceResult(result) {
  return {
    key: result.key,
    label: result.label,
    ok: result.ok,
    fetched: result.fetched,
    new: result.new,
    queued: result.queued,
    skipped: result.skipped,
    count: result.fetched,
    error: result.error || undefined
  };
}

function buildLastRun(results, durationMs) {
  const timestamp = new Date().toISOString();
  return {
    timestamp,
    durationMs,
    totalFetched: results.reduce((sum, result) => sum + result.fetched, 0),
    totalNew: results.reduce((sum, result) => sum + result.new, 0),
    totalQueued: results.reduce((sum, result) => sum + result.queued, 0),
    totalSkipped: results.reduce((sum, result) => sum + result.skipped, 0),
    errorCount: results.filter((result) => !result.ok).length,
    sources: results.map((result) => ({
      key: result.key,
      label: result.label,
      ok: result.ok,
      fetched: result.fetched,
      new: result.new,
      queued: result.queued,
      skipped: result.skipped,
      error: result.error || null
    }))
  };
}

async function processRefreshResults(results, filters) {
  const successfulListings = [];

  for (const result of results) {
    if (!result.ok) {
      continue;
    }

    const uniqueListings = dedupeListings(result.listings);
    result.fetched = uniqueListings.length;

    for (const listing of uniqueListings) {
      successfulListings.push(listing);
      const { isNew } = updateSeen(listing, result.key);
      if (isNew) {
        result.new += 1;
      }

      const filterResult = listingPassesFilters(listing, filters);
      if (!filterResult.passed) {
        result.skipped += 1;
        continue;
      }

      if (isNew && enqueueListing(listing)) {
        result.queued += 1;
      }
    }
  }

  cachedListings = successfulListings.length ? dedupeListings(successfulListings) : cachedListings;
  sourceSummary = results.map((result) => summarizeSourceResult(result));
}

async function refreshListings(inputFilters = defaultFilters) {
  if (!ALLOW_SERVER_REFRESH) {
    throw new Error("Server-side refresh is disabled in this environment. Run the scraper on your Mac and sync it.");
  }

  const runStart = Date.now();
  const filters = normalizeFilters(inputFilters);
  const requestedSources = new Set(filters.sources);
  const adapters = [];

  if (requestedSources.has("seed")) {
    adapters.push({
      key: "seed",
      label: "Curated Seed",
      run: () => fetchSeedListings()
    });
  }

  if (requestedSources.has("selenium")) {
    adapters.push({
      key: "selenium",
      label: "Selenium Chrome",
      run: () => fetchApartmentsListings(filters)
    });
  }

  const settled = await Promise.allSettled(
    adapters.map(async (adapter) => ({
      key: adapter.key,
      label: adapter.label,
      listings: await adapter.run()
    }))
  );

  const results = settled.map((result, index) => {
    const adapter = adapters[index];
    if (result.status === "fulfilled") {
      return {
        ...result.value,
        ok: true,
        fetched: 0,
        new: 0,
        queued: 0,
        skipped: 0,
        error: null
      };
    }

    return {
      key: adapter.key,
      label: adapter.label,
      listings: [],
      ok: false,
      fetched: 0,
      new: 0,
      queued: 0,
      skipped: 0,
      error: result.reason instanceof Error ? result.reason.message : "Unknown refresh error"
    };
  });

  await processRefreshResults(results, filters);

  lastRefreshAt = new Date().toISOString();
  lastRun = buildLastRun(results, Date.now() - runStart);

  await Promise.all([
    writeListingsCache({
      lastRefreshAt,
      sourceSummary,
      listings: cachedListings
    }),
    persistPipelineArtifacts(),
    logRun(lastRun)
  ]);

  return cachedListings;
}

async function ensureFreshListings(filters) {
  if (!ALLOW_SERVER_REFRESH) {
    return;
  }

  const requestedSources = new Set(filters.sources);
  const availableSources = new Set(
    sourceSummary.filter((item) => item.ok).map((item) => item.key)
  );

  if (!lastRefreshAt) {
    await refreshListings(filters);
    return;
  }

  if (!cachedListings.length || [...requestedSources].some((source) => !availableSources.has(source))) {
    await refreshListings(filters);
    return;
  }

  const age = Date.now() - new Date(lastRefreshAt).getTime();
  if (age > REFRESH_TTL_MS) {
    await refreshListings(filters);
  }
}

function requireSyncSecret(req, res, next) {
  if (!SYNC_SECRET) {
    res.status(503).json({
      error: "SYNC_SECRET is not configured on this server."
    });
    return;
  }

  const providedSecret = req.get("x-sync-secret") || req.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (providedSecret !== SYNC_SECRET) {
    res.status(401).json({
      error: "Invalid sync secret."
    });
    return;
  }

  next();
}

app.get("/api/config", (_req, res) => {
  res.json({
    defaultFilters,
    sourceOptions: [
      { key: "selenium", label: "Selenium Chrome" },
      { key: "seed", label: "Curated sample data" }
    ]
  });
});

app.get("/api/listings", asyncHandler(async (req, res) => {
  const filters = normalizeFilters(req.query);
  await ensureFreshListings(filters);
  const listings = filterListings(cachedListings, filters);
  res.json(buildResponse(filters, listings));
}));

app.get("/api/pipeline", (_req, res) => {
  res.json({
    reviewStats: buildReviewStats(),
    reviewQueue: buildReviewPreview(16),
    favorites: buildFavoritesPreview(16),
    lastRun,
    sourceSummary
  });
});

app.post("/api/refresh", async (req, res) => {
  try {
    const filters = normalizeFilters(req.body || {});
    await refreshListings(filters);
    const listings = filterListings(cachedListings, filters);
    res.json(buildResponse(filters, listings));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Refresh failed."
    });
  }
});

app.post("/api/import", requireSyncSecret, asyncHandler(async (req, res) => {
  const payload = req.body || {};
  const listings = Array.isArray(payload.listings) ? dedupeListings(payload.listings) : [];

  if (!listings.length) {
    res.status(400).json({
      error: "No listings provided."
    });
    return;
  }

  const filters = normalizeFilters(payload.filters || defaultFilters);
  const importedSourceSummary = Array.isArray(payload.sourceSummary)
    ? payload.sourceSummary
    : [
        {
          key: "selenium",
          label: "Selenium Chrome",
          ok: true,
          fetched: listings.length,
          new: 0,
          queued: 0,
          skipped: 0,
          count: listings.length
        }
      ];

  const results = importedSourceSummary.map((item) => ({
    key: item.key || "import",
    label: item.label || "Imported listings",
    listings: listings.filter((listing) => (listing.sourceKey || "import") === (item.key || "import")),
    ok: item.ok !== false,
    fetched: 0,
    new: 0,
    queued: 0,
    skipped: 0,
    error: item.error || null
  }));

  if (!results.some((result) => result.listings.length)) {
    results.push({
      key: "import",
      label: "Imported listings",
      listings,
      ok: true,
      fetched: 0,
      new: 0,
      queued: 0,
      skipped: 0,
      error: null
    });
  }

  await processRefreshResults(results, filters);
  lastRefreshAt = payload.lastRefreshAt || new Date().toISOString();
  lastRun = buildLastRun(results, 0);

  await Promise.all([
    writeListingsCache({
      lastRefreshAt,
      sourceSummary,
      listings: cachedListings
    }),
    persistPipelineArtifacts(),
    logRun(lastRun)
  ]);

  res.json({
    ok: true,
    imported: listings.length,
    lastRefreshAt,
    reviewStats: buildReviewStats()
  });
}));

app.post("/api/listings/:id/favorite", asyncHandler(async (req, res) => {
  const id = req.params.id;
  const target =
    cachedListings.find((listing) => listingKey(listing) === id) ||
    reviewQueue.find((entry) => entry.id === id);

  if (!target) {
    res.status(404).json({
      error: "Listing not found."
    });
    return;
  }

  if (favorites[id]) {
    delete favorites[id];
  } else {
    favorites[id] = {
      id,
      title: target.title,
      price: target.price,
      address: target.address,
      url: target.url,
      source: target.source,
      updatedAt: new Date().toISOString()
    };
  }

  await writeJsonArtifact("favorites.json", favorites);
  res.json({
    ok: true,
    favorite: Boolean(favorites[id]),
    reviewStats: buildReviewStats()
  });
}));

app.patch("/api/review-queue/:id", asyncHandler(async (req, res) => {
  const id = req.params.id;
  let entry = getQueueEntryById(id);

  if (!entry) {
    const listing = cachedListings.find((item) => listingKey(item) === id);
    if (!listing) {
      res.status(404).json({
        error: "Review queue entry not found."
      });
      return;
    }

    enqueueListing(listing);
    entry = getQueueEntryById(id);
  }

  const nextStatus = String(req.body?.status || "").trim();
  const nextNote = typeof req.body?.note === "string" ? req.body.note.trim() : entry.note;
  const allowedStatuses = new Set(["pending", "reviewing", "shortlisted", "dismissed"]);

  if (nextStatus && !allowedStatuses.has(nextStatus)) {
    res.status(400).json({
      error: "Invalid review status."
    });
    return;
  }

  if (nextStatus) {
    entry.status = nextStatus;
  }

  entry.note = nextNote;
  entry.updatedAt = new Date().toISOString();

  await writeJsonArtifact("review_queue.json", reviewQueue);
  res.json({
    ok: true,
    entry,
    reviewStats: buildReviewStats()
  });
}));

app.use((error, _req, res, _next) => {
  res.status(500).json({
    error: error instanceof Error ? error.message : "Unexpected server error."
  });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(PORT, async () => {
  try {
    const [cache, storedSeen, storedQueue, storedFavorites, storedLastRun] = await Promise.all([
      readListingsCache(),
      readJsonArtifact("seen.json", {}),
      readJsonArtifact("review_queue.json", []),
      readJsonArtifact("favorites.json", {}),
      readJsonArtifact("last_run.json", null)
    ]);

    seenStore = storedSeen;
    reviewQueue = Array.isArray(storedQueue) ? storedQueue : [];
    favorites = storedFavorites && typeof storedFavorites === "object" ? storedFavorites : {};
    lastRun = storedLastRun;

    if (cache?.listings?.length) {
      setCacheState(cache);
    } else if (ALLOW_SERVER_REFRESH) {
      await refreshListings(defaultFilters);
    } else {
      const seedListings = await fetchSeedListings();
      const seedCache = {
        lastRefreshAt: null,
        sourceSummary: [
          {
            key: "seed",
            label: "Curated Seed",
            ok: true,
            fetched: seedListings.length,
            new: 0,
            queued: 0,
            skipped: 0,
            count: seedListings.length
          }
        ],
        listings: seedListings
      };
      setCacheState(seedCache);
    }

    console.log(`Apartment dashboard running on http://localhost:${PORT}`);
  } catch (error) {
    console.warn("Initial refresh failed:", error instanceof Error ? error.message : error);
    console.log(`Apartment dashboard running on http://localhost:${PORT}`);
  }
});
