import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  AREA_DEFINITIONS,
  DEFAULT_ALLOWED_AREAS,
  DEFAULT_ALLOWED_LOCALITIES,
  DEFAULT_ALLOWED_ZIP_CODES,
  DEFAULT_SCRAPE_FILTERS,
  buildDefaultSearchUrls,
  getAreaDefinition,
  normalizeAreaName
} from "../config.js";

const SOURCE_LABEL = process.env.UCD_SOURCE_LABEL || process.env.SELENIUM_SOURCE_LABEL || "Undetected Chrome";
const APARTMENTS_SEARCH_URL =
  process.env.APARTMENTS_SEARCH_URL ||
  "https://www.apartments.com/apartments/los-angeles-ca/min-2-bedrooms-2-bathrooms-under-4000/fitness-center/?bb=zxy-y07gnN2rht4I";
const PYTHON_BIN = process.env.UCD_PYTHON_BIN || process.env.PYTHON_BIN || "python3";
const CHROME_BINARY =
  process.env.UCD_CHROME_BINARY ||
  process.env.SELENIUM_CHROME_BINARY ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const USER_DATA_DIR =
  process.env.UCD_USER_DATA_DIR ||
  process.env.SELENIUM_USER_DATA_DIR ||
  path.resolve(process.cwd(), ".uc-chrome-profile");
const PROFILE_DIRECTORY = process.env.UCD_PROFILE_DIRECTORY || process.env.SELENIUM_PROFILE_DIRECTORY || "Default";
const HEADLESS = process.env.UCD_HEADLESS === "true" || process.env.SELENIUM_HEADLESS === "true";
const MANUAL_RECOVERY =
  process.env.UCD_MANUAL_RECOVERY !== "false" && process.env.SELENIUM_MANUAL_RECOVERY !== "false";
const TIMEOUT_MS = Number(process.env.UCD_TIMEOUT_MS || process.env.SELENIUM_TIMEOUT_MS || 60000);
const PAGE_DELAY_MS = Number(process.env.UCD_PAGE_DELAY_MS || process.env.SELENIUM_PAGE_DELAY_MS || 3500);
const MAX_PAGES = Number(process.env.UCD_MAX_PAGES || process.env.SELENIUM_MAX_PAGES || 12);
const SEARCH_DELAY_MS = Number(process.env.UCD_SEARCH_DELAY_MS || process.env.SELENIUM_SEARCH_DELAY_MS || 4500);
const DETAIL_DELAY_MS = Number(process.env.UCD_DETAIL_DELAY_MS || process.env.SELENIUM_DETAIL_DELAY_MS || 3000);
const MAX_DETAIL_PAGES = Number(process.env.UCD_MAX_DETAIL_PAGES || process.env.SELENIUM_MAX_DETAIL_PAGES || 20);
const ENRICH_DETAILS =
  process.env.UCD_ENRICH_DETAILS !== "false" && process.env.SELENIUM_ENRICH_DETAILS !== "false";
const DEBUG_DIR =
  process.env.UCD_DEBUG_DIR || process.env.SELENIUM_DEBUG_DIR || path.resolve(process.cwd(), "data/debug");
const PYTHON_SCRIPT = path.resolve(process.cwd(), "src/python/uc_scrape.py");
const DETAIL_PYTHON_SCRIPT = path.resolve(process.cwd(), "src/python/uc_enrich.py");

const STOP_MARKERS = [
  "Explore Rent Prices",
  "Rental Insights",
  "Helpful Rental Guides",
  "Find the Perfect",
  "Search Nearby Rentals"
];
const ADDRESS_PATTERN = /,\s*[A-Za-z.\- ]+,\s*CA \d{5}(?:-\d{4})?$/;

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function parseMoney(value) {
  const match = value.match(/\$([\d,]+)/);
  return match ? Number(match[1].replaceAll(",", "")) : null;
}

function pause(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function unique(values) {
  return [...new Set(values)];
}

function parseFirstNumericMatch(text, pattern) {
  const match = text.match(pattern);
  if (!match) {
    return null;
  }

  const value = Number(String(match[1]).replaceAll(",", ""));
  return Number.isFinite(value) ? value : null;
}

function parseLines(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function findAddressIndex(lines, start = 0) {
  for (let index = start; index < lines.length; index += 1) {
    if (ADDRESS_PATTERN.test(lines[index])) {
      return index;
    }
  }

  return -1;
}

function findSegmentEnd(lines, startIndex) {
  for (let index = startIndex; index < lines.length; index += 1) {
    if (index > startIndex && ADDRESS_PATTERN.test(lines[index])) {
      return index - 1;
    }

    if (STOP_MARKERS.some((marker) => lines[index].includes(marker))) {
      return index - 1;
    }
  }

  return lines.length;
}

function collectBedValues(lines) {
  const values = [];

  for (const line of lines) {
    if (/^studio$/i.test(line)) {
      values.push(0);
      continue;
    }

    const match = line.match(/(\d+(?:\.\d+)?)\s*Beds?/i);
    if (match) {
      values.push(Number(match[1]));
    }
  }

  return unique(values).sort((a, b) => a - b);
}

function collectAmenityText(lines) {
  return lines
    .filter((line) => {
      if (line.includes("$")) {
        return false;
      }

      if (/^\(\d{3}\)\s*\d{3}-\d{4}/.test(line)) {
        return false;
      }

      if (
        /^(studio|1 bed|2 beds|3 beds|4 beds|5 beds|videos|virtual tours|specials|discounts|email|save search|sort)$/i.test(
          line
        )
      ) {
        return false;
      }

      if (/^total monthly price/i.test(line)) {
        return false;
      }

      return /[A-Za-z]/.test(line);
    })
    .slice(0, 3)
    .join(" ");
}

function parseZipCode(address) {
  const match = String(address || "").match(/\b(\d{5})(?:-\d{4})?\b/);
  return match ? match[1] : null;
}

function parseLocality(address) {
  const match = String(address || "").match(/,\s*([A-Za-z.\- ]+),\s*CA \d{5}(?:-\d{4})?$/);
  return match ? match[1].trim() : null;
}

function inferSearchAreaFromUrl(sourceUrl) {
  const normalizedUrl = String(sourceUrl || "").toLowerCase();

  for (const definition of Object.values(AREA_DEFINITIONS)) {
    if (definition.searchSlug && normalizedUrl.includes(`/${definition.searchSlug}/`)) {
      return definition.label;
    }
  }

  return "";
}

function listingMatchesArea(listing, areaName) {
  const definition = getAreaDefinition(areaName);
  if (!definition) {
    return false;
  }

  if (normalizeAreaName(listing.searchArea) === normalizeAreaName(areaName)) {
    return true;
  }

  const locality = String(listing.locality || "").trim().toLowerCase();
  if (definition.localities?.some((value) => locality === String(value).toLowerCase())) {
    return true;
  }

  const haystack = [
    listing.title,
    listing.description,
    listing.neighborhood,
    listing.address,
    listing.searchUrl,
    listing.listingUrl
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return (definition.keywords || []).some((keyword) => haystack.includes(keyword.toLowerCase()));
}

function parseBathValue(text) {
  return parseFirstNumericMatch(text, /(\d+(?:\.\d+)?)\s*Baths?/i);
}

function parseSqftValue(text) {
  return parseFirstNumericMatch(text, /([\d,]{3,5})\s*(?:sq\.?\s*ft\.?|square feet)/i);
}

function parseAvailability(lines) {
  for (const line of lines) {
    const match = line.match(/available\s+(now|immediately|[a-z]{3,9}\s+\d{1,2}(?:,\s+\d{4})?)/i);
    if (match) {
      return match[1];
    }

    if (/move-?in\s+(now|ready)/i.test(line)) {
      return "Now";
    }
  }

  return null;
}

function normalizeStructuredAvailability(value) {
  if (!value) {
    return null;
  }

  if (String(value).endsWith("/InStock")) {
    return "Available now";
  }

  return null;
}

function normalizeLookupKey(title, address) {
  return String(address || "")
    .replace(/[.,]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function parseJsonLdScripts(pageHtml) {
  const matches = [...String(pageHtml || "").matchAll(/<script type="application\/ld\+json">\s*([\s\S]*?)<\/script>/gi)];
  const records = [];

  for (const match of matches) {
    try {
      records.push(JSON.parse(match[1]));
    } catch {
      // Ignore malformed blobs and keep scanning the page.
    }
  }

  return records;
}

function buildStructuredListingMap(result) {
  const pages = Array.isArray(result.pages) ? result.pages : [];
  const byKey = new Map();

  for (const page of pages) {
    for (const record of parseJsonLdScripts(page.pageHtml)) {
      const graph = Array.isArray(record?.["@graph"]) ? record["@graph"] : [];
      for (const entry of graph) {
        const itemList = entry?.mainEntity?.itemListElement;
        if (!Array.isArray(itemList)) {
          continue;
        }

        for (const wrapper of itemList) {
          const item = wrapper?.item;
          const entity = item?.mainEntity;
          const address = entity?.address;
          const street = address?.streetAddress || "";
          const locality = address?.addressLocality || "";
          const region = address?.addressRegion || "";
          const postal = address?.postalCode || "";
          const fullAddress = [street, locality && region ? `${locality}, ${region} ${postal}` : ""]
            .filter(Boolean)
            .join(", ");
          const key = normalizeLookupKey(item?.name, fullAddress);

          if (!item?.name || !postal || byKey.has(key)) {
            continue;
          }

          byKey.set(key, {
            listingUrl: item?.url || "",
            phone: item?.telephone || "",
            zipCode: postal,
            amenities: Array.isArray(entity?.amenityFeature)
              ? entity.amenityFeature.map((feature) => feature?.name).filter(Boolean)
              : [],
            availability: item?.offers?.availability || ""
          });
        }
      }
    }
  }

  return byKey;
}

function parseListingsFromText(text, sourceUrl, filters) {
  const lines = parseLines(text);
  const listings = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const addressIndex = findAddressIndex(lines, cursor);
    if (addressIndex < 1) {
      break;
    }

    const title = lines[addressIndex - 1];
    const address = lines[addressIndex];
    const segmentEnd = findSegmentEnd(lines, addressIndex + 1);
    const segment = lines.slice(addressIndex + 1, segmentEnd + 1);
    const combinedSegment = segment.join(" ");
    const zipCode = parseZipCode(address);
    const locality = parseLocality(address);

    const prices = unique(segment.map((line) => parseMoney(line)).filter(Number.isFinite)).sort((a, b) => a - b);
    const bedValues = collectBedValues(segment);
    const amenityText = collectAmenityText(segment);
    const contact = segment.find((line) => /^\(\d{3}\)\s*\d{3}-\d{4}/.test(line)) || "";
    const baths = parseBathValue(combinedSegment);
    const sqft = parseSqftValue(combinedSegment);
    const dateAvailable = parseAvailability(segment);

    listings.push({
      id: `uc-${slugify(`${title}-${address}`)}`,
      title,
      price: prices[0] ?? null,
      beds: bedValues[0] ?? null,
      baths,
      sqft,
      dateAvailable,
      zipCode,
      locality,
      neighborhood: filters.neighborhoods?.[0] || "Los Angeles",
      address,
      source: SOURCE_LABEL,
      sourceKey: "selenium",
      provider: "undetected-chromedriver",
      url: sourceUrl,
      searchUrl: sourceUrl,
      searchArea: filters.searchArea || inferSearchAreaFromUrl(sourceUrl) || "",
      includeBySearchArea: Boolean(filters.includeSearchAreaResults),
      description: amenityText || "Open Apartments.com for full property details.",
      petFriendly: /pets allowed/i.test(combinedSegment),
      parking: /(parking|garage|carport)/i.test(combinedSegment),
      listedAt: new Date().toISOString(),
      contact,
      unitMix: bedValues.length ? bedValues.map((value) => (value === 0 ? "Studio" : `${value} Bed`)).join(", ") : ""
    });

    cursor = segmentEnd + 1;
  }

  return listings;
}

function filterListingsByZipCodes(listings, filters = {}) {
  if (filters.includeSearchAreaResults) {
    return listings;
  }

  const allowedAreas = (filters.areaNames || DEFAULT_ALLOWED_AREAS).filter(Boolean);
  if (allowedAreas.length) {
    return listings.filter((listing) => allowedAreas.some((areaName) => listingMatchesArea(listing, areaName)));
  }

  const allowedZipCodes = (filters.zipCodes || DEFAULT_ALLOWED_ZIP_CODES).filter(Boolean);
  const allowedLocalities = (filters.localities || DEFAULT_ALLOWED_LOCALITIES).map((value) => value.toLowerCase());
  if (!allowedZipCodes.length && !allowedLocalities.length) {
    return listings;
  }

  const allowSet = new Set(allowedZipCodes.map((value) => String(value).trim()));
  return listings.filter((listing) => {
    const zipAllowed = listing.zipCode && allowSet.has(String(listing.zipCode));
    const localityAllowed =
      listing.locality && allowedLocalities.includes(String(listing.locality).trim().toLowerCase());
    return zipAllowed || localityAllowed;
  });
}

function dedupeListings(listings) {
  const seen = new Map();

  for (const listing of listings) {
    if (!seen.has(listing.id)) {
      seen.set(listing.id, listing);
    }
  }

  return [...seen.values()];
}

function parseListingsFromPages(result, filters) {
  const pages = Array.isArray(result.pages) && result.pages.length
    ? result.pages
    : [{ url: result.currentUrl || APARTMENTS_SEARCH_URL, bodyText: result.bodyText || "" }];
  const structuredListings = buildStructuredListingMap(result);

  return pages
    .flatMap((page) => parseListingsFromText(page.bodyText || "", page.url || APARTMENTS_SEARCH_URL, filters))
    .map((listing) => {
      const structured = structuredListings.get(normalizeLookupKey(listing.title, listing.address));
      if (!structured) {
        return listing;
      }

      return {
        ...listing,
        zipCode: structured.zipCode || listing.zipCode,
        contact: structured.phone || listing.contact,
        listingUrl: structured.listingUrl || listing.listingUrl,
        detailAvailability: structured.availability || listing.detailAvailability,
        dateAvailable:
          listing.dateAvailable || normalizeStructuredAvailability(structured.availability) || listing.dateAvailable
      };
    });
}

function collectNumericCandidates(text, pattern) {
  const values = [];

  for (const match of String(text || "").matchAll(pattern)) {
    const value = Number(String(match[1]).replaceAll(",", ""));
    if (Number.isFinite(value)) {
      values.push(value);
    }
  }

  return [...new Set(values)].sort((a, b) => a - b);
}

function parseAvailabilityFromDetailText(text) {
  const patterns = [
    /available\s+(now|immediately|soon|[a-z]{3,9}\s+\d{1,2}(?:,\s+\d{4})?|\d{1,2}\/\d{1,2}\/\d{2,4})/i,
    /move-?in\s+(now|ready)/i
  ];

  for (const pattern of patterns) {
    const match = String(text || "").match(pattern);
    if (match) {
      return match[1];
    }
  }

  return null;
}

function parseYearBuiltFromDetailText(detailText) {
  const match = String(detailText || "").match(/\bBuilt in\s+(\d{4})\b/i);
  if (!match) {
    return null;
  }

  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function parseWalkScoreFromDetailText(detailText) {
  const patterns = [
    /\bWalkability\s+(\d{1,3})\s*\/\s*100\b/i,
    /\bWalk Score\b[^\d]{0,40}(\d{1,3})\s*\/\s*100\b/i
  ];

  for (const pattern of patterns) {
    const match = String(detailText || "").match(pattern);
    if (!match) {
      continue;
    }

    const value = Number(match[1]);
    if (Number.isFinite(value)) {
      return value;
    }
  }

  return null;
}

function formatParkingCost(value, suffix = "") {
  const normalizedValue = Number(String(value).replaceAll(",", ""));
  if (!Number.isFinite(normalizedValue)) {
    return null;
  }

  return `$${normalizedValue}${suffix}`;
}

function buildParkingRatePair(firstValue, secondValue = null, suffix = "") {
  return {
    parkingRate1: firstValue ? formatParkingCost(firstValue, suffix) : null,
    parkingRate2: secondValue ? formatParkingCost(secondValue, suffix) : null
  };
}

function parseParkingRatesFromDetailText(detailText) {
  const text = String(detailText || "");
  if (!text) {
    return {
      parkingRate1: null,
      parkingRate2: null
    };
  }

  const directPatterns = [
    {
      pattern: /parking(?:\s+rent)?\s*\$([\d,]+(?:\.\d{2})?)\s*(?:monthly|per month|\/\s*mo\.?)/i,
      monthly: true
    },
    {
      pattern: /monthly parking(?:\s+space)?\s*\$([\d,]+(?:\.\d{2})?)/i,
      monthly: true
    },
    {
      pattern:
        /parking(?:\s+space)?(?:\s*-\s*garage)?\s*\$([\d,]+(?:\.\d{2})?)(?:\s*-\s*\$([\d,]+(?:\.\d{2})?))?\s*(\/\s*mo\.?|monthly|per month)?/i
    },
    {
      pattern:
        /one parking spot at\s*\$([\d,]+(?:\.\d{2})?)(?:\s*-\s*\$([\d,]+(?:\.\d{2})?))?\s*(\/\s*mo\.?|monthly|per month)?/i
    },
    {
      pattern:
        /\$([\d,]+(?:\.\d{2})?)(?:\s*-\s*\$([\d,]+(?:\.\d{2})?))?\s*(\/\s*mo\.?|monthly|per month)\s*(?:per additional )?(?:garage )?parking(?: space)?/i
    },
    {
      pattern:
        /parking is available at [^.]{0,120}? for\s*\$([\d,]+(?:\.\d{2})?)(?:\s*-\s*\$([\d,]+(?:\.\d{2})?))?\s*(\/\s*mo\.?|monthly|per month)?/i
    }
  ];

  for (const { pattern, monthly = false } of directPatterns) {
    const match = text.match(pattern);
    if (!match) {
      continue;
    }

    const suffix = monthly || match[3] ? "/mo" : "";
    return buildParkingRatePair(match[1], match[2] || null, suffix);
  }

  if (/(?:parking|garage|carport)(?:\s+space)?\s+included|included parking/i.test(text)) {
    return {
      parkingRate1: "Included",
      parkingRate2: null
    };
  }

  return {
    parkingRate1: null,
    parkingRate2: null
  };
}

function parseDetailFields(detailText, listing) {
  const bathCandidates = collectNumericCandidates(detailText, /(\d+(?:\.\d+)?)\s*Baths?\b/gi);
  const sqftCandidates = collectNumericCandidates(
    detailText,
    /([\d,]{3,5})\s*(?:sq\.?\s*ft\.?|square feet|sq ft)\b/gi
  );

  const minBeds = Number.isFinite(listing.beds) ? listing.beds : 0;
  const minBaths = Number.isFinite(listing.baths) ? listing.baths : 0;
  const parkingRates = parseParkingRatesFromDetailText(detailText);

  return {
    baths: bathCandidates.find((value) => value >= Math.max(2, minBaths)) ?? bathCandidates[0] ?? listing.baths,
    sqft: sqftCandidates.find((value) => value >= 1000) ?? sqftCandidates[0] ?? listing.sqft,
    yearBuilt: parseYearBuiltFromDetailText(detailText) || listing.yearBuilt || null,
    walkScore: parseWalkScoreFromDetailText(detailText) || listing.walkScore || null,
    dateAvailable: parseAvailabilityFromDetailText(detailText) || listing.dateAvailable || null,
    parkingRate1: parkingRates.parkingRate1 || listing.parkingRate1 || listing.parkingCost || null,
    parkingRate2: parkingRates.parkingRate2 || listing.parkingRate2 || null,
    parkingCost:
      parkingRates.parkingRate1 && parkingRates.parkingRate2
        ? `${parkingRates.parkingRate1}, ${parkingRates.parkingRate2}`
        : parkingRates.parkingRate1 || listing.parkingCost || null
  };
}

function extractPropertyWebsiteUrl(html) {
  const patterns = [
    /href="([^"]+)"[^>]*class="[^"]*propertyWebsite[^"]*"/i,
    /class="[^"]*propertyWebsite[^"]*"[^>]*href="([^"]+)"/i
  ];

  for (const pattern of patterns) {
    const match = String(html || "").match(pattern);
    if (match) {
      return match[1].replaceAll("&amp;", "&");
    }
  }

  return "";
}

async function runUcDetailEnrichment(listings) {
  if (!ENRICH_DETAILS) {
    return [];
  }

  const targets = listings
    .filter((listing) => listing.listingUrl)
    .slice(0, MAX_DETAIL_PAGES)
    .map((listing) => ({
      id: listing.id,
      url: listing.listingUrl
    }));

  if (!targets.length) {
    return [];
  }

  await mkdir(DEBUG_DIR, { recursive: true });
  const inputPath = path.join(DEBUG_DIR, "uc-detail-input.json");
  const outputPath = path.join(DEBUG_DIR, "uc-detail-output.json");
  await writeFile(inputPath, JSON.stringify(targets), "utf-8");

  const args = [
    DETAIL_PYTHON_SCRIPT,
    "--input",
    inputPath,
    "--output",
    outputPath,
    "--chrome-binary",
    CHROME_BINARY,
    "--user-data-dir",
    USER_DATA_DIR,
    "--profile-directory",
    PROFILE_DIRECTORY,
    "--timeout-ms",
    String(TIMEOUT_MS),
    "--detail-delay-ms",
    String(DETAIL_DELAY_MS),
    "--max-details",
    String(MAX_DETAIL_PAGES),
    "--debug-dir",
    DEBUG_DIR
  ];

  if (HEADLESS) {
    args.push("--headless");
  }

  if (MANUAL_RECOVERY) {
    args.push("--manual-recovery");
  }

  await new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, args, {
      cwd: process.cwd(),
      stdio: "inherit"
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`detail enrichment worker exited with code ${code}`));
    });
  });

  const raw = await readFile(outputPath, "utf-8");
  return JSON.parse(raw);
}

async function enrichListingsWithDetailData(listings) {
  const results = await runUcDetailEnrichment(listings);
  const byId = new Map(results.map((result) => [result.id, result]));

  return listings.map((listing) => {
    const detail = byId.get(listing.id);
    if (!detail?.bodyText) {
      return listing;
    }

    const parsedDetail = parseDetailFields(detail.bodyText, listing);

    return {
      ...listing,
      ...parsedDetail,
      dateAvailable:
        parsedDetail.dateAvailable ||
        normalizeStructuredAvailability(listing.detailAvailability) ||
        listing.dateAvailable,
      listingUrl: detail.url || listing.listingUrl,
      propertyWebsiteUrl: extractPropertyWebsiteUrl(detail.pageHtml) || listing.propertyWebsiteUrl || ""
    };
  });
}

async function runUcScraper() {
  return runUcScraperForUrl(APARTMENTS_SEARCH_URL);
}

async function runUcScraperForUrl(searchUrl) {
  await mkdir(DEBUG_DIR, { recursive: true });
  const slug = slugify(searchUrl);
  const outputPath = path.join(DEBUG_DIR, `uc-last-result-${slug}.json`);

  const args = [
    PYTHON_SCRIPT,
    "--output",
    outputPath,
    "--url",
    searchUrl,
    "--chrome-binary",
    CHROME_BINARY,
    "--user-data-dir",
    USER_DATA_DIR,
    "--profile-directory",
    PROFILE_DIRECTORY,
    "--timeout-ms",
    String(TIMEOUT_MS),
    "--page-delay-ms",
    String(PAGE_DELAY_MS),
    "--max-pages",
    String(MAX_PAGES),
    "--debug-dir",
    DEBUG_DIR
  ];

  if (HEADLESS) {
    args.push("--headless");
  }

  if (MANUAL_RECOVERY) {
    args.push("--manual-recovery");
  }

  await new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, args, {
      cwd: process.cwd(),
      stdio: "inherit"
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`undetected-chromedriver worker exited with code ${code}`));
    });
  });

  const raw = await readFile(outputPath, "utf-8");
  return JSON.parse(raw);
}

function normalizeNumberFilter(value) {
  return value === "" || value === null || value === undefined ? null : Number(value);
}

function listingMatchesRequestedFilters(listing, filters = {}) {
  const minBeds = normalizeNumberFilter(filters.minBeds);
  const minBaths = normalizeNumberFilter(filters.minBaths);
  const minSqft = normalizeNumberFilter(filters.minSqft);
  const minPrice = normalizeNumberFilter(filters.minPrice);
  const maxPrice = normalizeNumberFilter(filters.maxPrice);
  const yearBuilt = Number(listing.yearBuilt);

  if (minPrice !== null && (!Number.isFinite(listing.price) || listing.price < minPrice)) {
    return false;
  }

  if (maxPrice !== null && (!Number.isFinite(listing.price) || listing.price > maxPrice)) {
    return false;
  }

  if (minBeds !== null && Number.isFinite(listing.beds) && listing.beds < minBeds) {
    return false;
  }

  if (minBaths !== null && Number.isFinite(listing.baths) && listing.baths < minBaths) {
    return false;
  }

  if (minSqft !== null && Number.isFinite(listing.sqft) && listing.sqft < minSqft) {
    return false;
  }

  if (Number.isFinite(yearBuilt) && yearBuilt <= 2010) {
    return false;
  }

  return true;
}

export async function fetchApartmentsListings(filters = {}) {
  const normalizedFilters = {
    ...DEFAULT_SCRAPE_FILTERS,
    areaNames: DEFAULT_ALLOWED_AREAS,
    localities: DEFAULT_ALLOWED_LOCALITIES,
    ...filters
  };
  const searchUrls =
    normalizedFilters.searchUrls?.length
      ? normalizedFilters.searchUrls
      : buildDefaultSearchUrls(
          normalizedFilters.zipCodes || DEFAULT_ALLOWED_ZIP_CODES,
          normalizedFilters,
          normalizedFilters.areaNames || DEFAULT_ALLOWED_AREAS
        );

  const aggregated = [];

  for (let index = 0; index < searchUrls.length; index += 1) {
    const searchUrl = searchUrls[index];
    const result = await runUcScraperForUrl(searchUrl);
    aggregated.push(...parseListingsFromPages(result, normalizedFilters));

    if (index < searchUrls.length - 1) {
      await pause(Math.max(SEARCH_DELAY_MS, 1500));
    }
  }

  const baseListings = dedupeListings(filterListingsByZipCodes(aggregated, normalizedFilters));
  const detailEnriched = await enrichListingsWithDetailData(baseListings);
  const listings = detailEnriched.filter((listing) =>
    listingMatchesRequestedFilters(listing, normalizedFilters)
  );

  if (!listings.length) {
    throw new Error("No Apartments.com listings were parsed from the undetected-chromedriver page.");
  }

  return listings;
}
