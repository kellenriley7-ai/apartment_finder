import { readFile } from "node:fs/promises";

import { google } from "googleapis";

const SHEETS_SCOPE = ["https://www.googleapis.com/auth/spreadsheets"];
const SPREADSHEET_ID = process.env.GOOGLE_SHEETS_SPREADSHEET_ID || "";
const SHEET_NAME = process.env.GOOGLE_SHEETS_SHEET_NAME || "Listings";
const KEY_FILE = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || "";
const RAW_CREDENTIALS = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "";

const HEADER_ROW = [
  "Scrape Timestamp",
  "Listing ID",
  "Title",
  "Price",
  "Beds",
  "Baths",
  "Sq Ft",
  "Year Built",
  "Walk Score",
  "Date Available",
  "Address",
  "ZIP Code",
  "Locality",
  "Neighborhood",
  "Contact",
  "Property Website",
  "Pet Friendly",
  "Parking",
  "Parking Rate 1",
  "Parking Rate 2",
  "Unit Mix",
  "Description",
  "Listing URL",
  "Search URL",
  "Source",
  "Provider",
  "Listed At"
];

function isConfigured() {
  return Boolean(SPREADSHEET_ID && (KEY_FILE || RAW_CREDENTIALS));
}

async function loadCredentials() {
  if (RAW_CREDENTIALS) {
    return JSON.parse(RAW_CREDENTIALS);
  }

  const raw = await readFile(KEY_FILE, "utf-8");
  return JSON.parse(raw);
}

async function getSheetsClient() {
  const credentials = await loadCredentials();
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: SHEETS_SCOPE
  });

  return google.sheets({
    version: "v4",
    auth
  });
}

function buildRows(payload) {
  const scrapeTimestamp = payload.lastRefreshAt || new Date().toISOString();
  const listings = Array.isArray(payload.listings) ? payload.listings : [];
  const resolveZipCode = (listing) => {
    if (listing.zipCode) {
      return listing.zipCode;
    }

    const match = String(listing.address || "").match(/\b(\d{5})(?:-\d{4})?\b/);
    return match ? match[1] : "";
  };

  return [
    HEADER_ROW,
    ...listings.map((listing) => [
      scrapeTimestamp,
      listing.id || "",
      listing.title || "",
      listing.price ?? "",
      listing.beds ?? "",
      listing.baths ?? "",
      listing.sqft ?? "",
      listing.yearBuilt ?? "",
      listing.walkScore ?? "",
      listing.dateAvailable || "",
      listing.address || "",
      resolveZipCode(listing),
      listing.locality || "",
      listing.neighborhood || "",
      listing.contact || "",
      listing.propertyWebsiteUrl || "",
      listing.petFriendly ? "Yes" : "No",
      listing.parking ? "Yes" : "No",
      listing.parkingRate1 || listing.parkingCost || "",
      listing.parkingRate2 || "",
      listing.unitMix || "",
      listing.description || "",
      listing.listingUrl || listing.url || "",
      listing.searchUrl || listing.url || "",
      listing.source || "",
      listing.provider || "",
      listing.listedAt || ""
    ])
  ];
}

async function ensureSheetExists(sheets) {
  const spreadsheet = await sheets.spreadsheets.get({
    spreadsheetId: SPREADSHEET_ID,
    fields: "sheets.properties.title"
  });

  const existing = spreadsheet.data.sheets?.some((sheet) => sheet.properties?.title === SHEET_NAME);
  if (existing) {
    return;
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: {
      requests: [
        {
          addSheet: {
            properties: {
              title: SHEET_NAME
            }
          }
        }
      ]
    }
  });
}

export async function syncListingsToGoogleSheet(payload) {
  if (!isConfigured()) {
    return {
      skipped: true,
      reason: "Google Sheets credentials are not configured."
    };
  }

  const sheets = await getSheetsClient();
  const values = buildRows(payload);

  await ensureSheetExists(sheets);
  await sheets.spreadsheets.values.clear({
    spreadsheetId: SPREADSHEET_ID,
    range: `${SHEET_NAME}!A:Z`
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId: SPREADSHEET_ID,
    range: `${SHEET_NAME}!A1`,
    valueInputOption: "RAW",
    requestBody: {
      values
    }
  });

  return {
    ok: true,
    rowCount: Math.max(values.length - 1, 0),
    sheetName: SHEET_NAME,
    spreadsheetId: SPREADSHEET_ID
  };
}
