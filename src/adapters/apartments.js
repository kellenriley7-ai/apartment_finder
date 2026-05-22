import path from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SEARCH_URL = process.env.APARTMENTS_SEARCH_URL || "https://www.apartments.com/los-angeles-ca/";
const DEFAULT_CHROME_PATH =
  process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEFAULT_USER_DATA_DIR =
  process.env.APARTMENTS_USER_DATA_DIR || path.resolve(__dirname, "../../.chrome-profile");

const STOP_MARKERS = [
  "Explore Rent Prices",
  "Rental Insights",
  "Helpful Rental Guides",
  "Find the Perfect",
  "Search Nearby Rentals"
];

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

function unique(values) {
  return [...new Set(values)];
}

function parseLines(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function findAddressIndex(lines, start = 0) {
  for (let index = start; index < lines.length; index += 1) {
    if (/, Los Angeles, CA \d{5}/.test(lines[index])) {
      return index;
    }
  }

  return -1;
}

function findSegmentEnd(lines, startIndex) {
  for (let index = startIndex; index < lines.length; index += 1) {
    if (index > startIndex && /, Los Angeles, CA \d{5}/.test(lines[index])) {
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

function parseListingsFromText(text) {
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

    const prices = unique(segment.map((line) => parseMoney(line)).filter(Number.isFinite)).sort((a, b) => a - b);
    const bedValues = collectBedValues(segment);
    const amenityText = collectAmenityText(segment);
    const contact = segment.find((line) => /^\(\d{3}\)\s*\d{3}-\d{4}/.test(line)) || "";
    const combinedSegment = segment.join(" ");

    listings.push({
      id: `apartments-${slugify(`${title}-${address}`)}`,
      title,
      price: prices[0] ?? null,
      beds: bedValues[0] ?? null,
      baths: null,
      sqft: null,
      neighborhood: "Los Angeles",
      address,
      source: "Apartments.com",
      sourceKey: "apartments",
      provider: "apartments",
      url: DEFAULT_SEARCH_URL,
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

export async function fetchApartmentsListings(filters = {}) {
  const browser = await puppeteer.launch({
    headless: false,
    executablePath: DEFAULT_CHROME_PATH,
    userDataDir: DEFAULT_USER_DATA_DIR,
    defaultViewport: {
      width: 1440,
      height: 1100
    },
    args: [
      "--no-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--lang=en-US,en"
    ]
  });

  try {
    const page = await browser.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36"
    );
    await page.setExtraHTTPHeaders({
      "accept-language": "en-US,en;q=0.9"
    });

    await page.goto(DEFAULT_SEARCH_URL, {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });

    await new Promise((resolve) => setTimeout(resolve, 6000));
    const text = await page.$eval("body", (node) => node.innerText);

    if (/access denied/i.test(text)) {
      throw new Error(
        "Apartments.com blocked this browser session. Open the site in normal Chrome first or set APARTMENTS_USER_DATA_DIR to a profile that already has access."
      );
    }

    const listings = parseListingsFromText(text).map((listing) => ({
      ...listing,
      neighborhood: filters.neighborhoods?.[0] || listing.neighborhood
    }));

    if (!listings.length) {
      throw new Error("No Apartments.com listings were parsed from the visible browser page.");
    }

    return listings;
  } finally {
    await browser.close();
  }
}
