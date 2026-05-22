import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetchApartmentsListings } from "./adapters/apartments.js";
import { fetchSeedListings } from "./adapters/seed.js";
import { readListingsCache, writeListingsCache } from "./storage.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, "../public");

const PORT = process.env.PORT || 3000;
const REFRESH_TTL_MS = 1000 * 60 * 30;
const ALLOW_SERVER_REFRESH =
  process.env.ALLOW_SERVER_REFRESH === "true" || process.env.NODE_ENV !== "production";
const SYNC_SECRET = process.env.SYNC_SECRET || "";

const app = express();
app.use(express.json({ limit: "5mb" }));
app.use(express.static(publicDir));

const defaultFilters = {
  neighborhoods: [
    "Silver Lake",
    "Los Feliz",
    "Echo Park",
    "Koreatown",
    "Culver City",
    "Santa Monica",
    "Hollywood"
  ],
  minPrice: 1600,
  maxPrice: 4200,
  minBeds: 1,
  minBaths: "",
  minSqft: "",
  petsAllowed: false,
  parking: false,
  keywords: "",
  excludeKeywords: "",
  sort: "newest",
  sources: ["apartments"]
};

let cachedListings = [];
let lastRefreshAt = null;
let sourceSummary = [];

function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function setCacheState(payload) {
  cachedListings = payload.listings || [];
  lastRefreshAt = payload.lastRefreshAt || null;
  sourceSummary = payload.sourceSummary || [];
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
    neighborhoods: parseCsv(input.neighborhoods).length
      ? parseCsv(input.neighborhoods)
      : defaultFilters.neighborhoods,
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

function dedupeListings(listings) {
  const byUrl = new Map();

  for (const listing of listings) {
    const key = listing.url || listing.id;
    if (!byUrl.has(key)) {
      byUrl.set(key, listing);
    }
  }

  return [...byUrl.values()];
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
    listings.filter((listing) => {
      const searchableText = [
        listing.title,
        listing.description,
        listing.neighborhood,
        listing.address
      ]
        .filter(Boolean)
        .join(" ");

      if (!matchesNeighborhood(listing, filters.neighborhoods)) {
        return false;
      }

      if (filters.minPrice !== "" && (listing.price ?? 0) < filters.minPrice) {
        return false;
      }

      if (filters.maxPrice !== "" && (listing.price ?? Number.MAX_SAFE_INTEGER) > filters.maxPrice) {
        return false;
      }

      if (filters.minBeds !== "" && (listing.beds ?? 0) < filters.minBeds) {
        return false;
      }

      if (filters.minBaths !== "" && (listing.baths ?? 0) < filters.minBaths) {
        return false;
      }

      if (filters.minSqft !== "" && (listing.sqft ?? 0) < filters.minSqft) {
        return false;
      }

      if (filters.petsAllowed && !listing.petFriendly) {
        return false;
      }

      if (filters.parking && !listing.parking) {
        return false;
      }

      if (!includesKeywords(searchableText, filters.keywords)) {
        return false;
      }

      if (!excludesKeywords(searchableText, filters.excludeKeywords)) {
        return false;
      }

      return true;
    }),
    filters.sort
  );
}

async function refreshListings(inputFilters = defaultFilters) {
  if (!ALLOW_SERVER_REFRESH) {
    throw new Error("Server-side refresh is disabled in this environment. Run the scraper on your Mac and sync it.");
  }

  const filters = normalizeFilters(inputFilters);
  const requestedSources = new Set(filters.sources);
  const adapters = [];
  const previousListings = cachedListings;

  if (requestedSources.has("seed")) {
    adapters.push({
      key: "seed",
      label: "Curated Seed",
      run: () => fetchSeedListings()
    });
  }

  if (requestedSources.has("apartments")) {
    adapters.push({
      key: "apartments",
      label: "Apartments.com Browser Scraper",
      run: () => fetchApartmentsListings(filters)
    });
  }

  const results = await Promise.allSettled(
    adapters.map(async (adapter) => {
      const listings = await adapter.run();
      return {
        key: adapter.key,
        label: adapter.label,
        ok: true,
        count: listings.length,
        listings
      };
    })
  );

  sourceSummary = results.map((result, index) => {
    const adapter = adapters[index];
    if (result.status === "fulfilled") {
      return {
        key: adapter.key,
        label: adapter.label,
        ok: true,
        count: result.value.count
      };
    }

    return {
      key: adapter.key,
      label: adapter.label,
      ok: false,
      count: 0,
      error: result.reason instanceof Error ? result.reason.message : "Unknown refresh error"
    };
  });

  const successfulListings = dedupeListings(
    results.flatMap((result) => (result.status === "fulfilled" ? result.value.listings : []))
  );

  if (successfulListings.length) {
    cachedListings = successfulListings;
  } else if (!cachedListings.length) {
    cachedListings = previousListings;
  }

  lastRefreshAt = new Date().toISOString();
  await writeListingsCache({
    lastRefreshAt,
    sourceSummary,
    listings: cachedListings
  });
  return cachedListings;
}

async function ensureFreshListings(filters) {
  if (!ALLOW_SERVER_REFRESH) {
    return;
  }

  if (!lastRefreshAt) {
    await refreshListings(filters);
    return;
  }

  const age = Date.now() - new Date(lastRefreshAt).getTime();
  if (age > REFRESH_TTL_MS) {
    await refreshListings(filters);
  }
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
      { key: "apartments", label: "Apartments.com browser scraper" },
      { key: "seed", label: "Curated sample data" }
    ]
  });
});

app.get("/api/listings", asyncHandler(async (req, res) => {
  const filters = normalizeFilters(req.query);
  await ensureFreshListings(filters);
  const listings = filterListings(cachedListings, filters);

  res.json({
    filters,
    meta: {
      lastRefreshAt,
      sourceSummary,
      stats: buildStats(listings)
    },
    listings
  });
}));

app.post("/api/refresh", async (req, res) => {
  try {
    const filters = normalizeFilters(req.body || {});
    await refreshListings(filters);
    const listings = filterListings(cachedListings, filters);

    res.json({
      filters,
      meta: {
        lastRefreshAt,
        sourceSummary,
        stats: buildStats(listings)
      },
      listings
    });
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

  const nextCache = {
    lastRefreshAt: payload.lastRefreshAt || new Date().toISOString(),
    sourceSummary: Array.isArray(payload.sourceSummary)
      ? payload.sourceSummary
      : [
          {
            key: "apartments",
            label: "Apartments.com Browser Scraper",
            ok: true,
            count: listings.length
          }
        ],
    listings
  };

  await writeListingsCache(nextCache);
  setCacheState(nextCache);

  res.json({
    ok: true,
    imported: listings.length,
    lastRefreshAt,
    stats: buildStats(cachedListings)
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
    const cache = await readListingsCache();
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
