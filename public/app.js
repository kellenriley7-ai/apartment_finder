const form = document.querySelector("#filtersForm");
const listingsGrid = document.querySelector("#listingsGrid");
const metricsGrid = document.querySelector("#metricsGrid");
const statusBanner = document.querySelector("#statusBanner");
const resultsHeadline = document.querySelector("#resultsHeadline");
const sourceSummary = document.querySelector("#sourceSummary");
const template = document.querySelector("#listingTemplate");

const refreshButton = document.querySelector("#refreshButton");
const shareButton = document.querySelector("#shareButton");
const resetButton = document.querySelector("#resetButton");
const savePresetButton = document.querySelector("#savePresetButton");
const heroNeighborhoods = document.querySelector("#heroNeighborhoods");
const lastRefreshLabel = document.querySelector("#lastRefreshLabel");

const STORAGE_KEY = "la-apartment-radar-preset";

let defaultFilters = null;
let currentFilters = null;

function parseBoolean(value) {
  return value === "true" || value === "1" || value === true;
}

function parseNumberOrEmpty(value) {
  if (value === "" || value === null || value === undefined) {
    return "";
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "";
}

function filtersToQuery(filters) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      if (value.length) {
        params.set(key, value.join(", "));
      }
      return;
    }

    if (value === "" || value === null || value === undefined) {
      return;
    }

    params.set(key, String(value));
  });

  return params.toString();
}

function getSavedPreset() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function savePreset(filters) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
}

function getFiltersFromUrl() {
  const params = new URLSearchParams(window.location.search);
  if (![...params.keys()].length) {
    return null;
  }

  return {
    neighborhoods: params.get("neighborhoods") || "",
    minPrice: parseNumberOrEmpty(params.get("minPrice")),
    maxPrice: parseNumberOrEmpty(params.get("maxPrice")),
    minBeds: parseNumberOrEmpty(params.get("minBeds")),
    minBaths: parseNumberOrEmpty(params.get("minBaths")),
    minSqft: parseNumberOrEmpty(params.get("minSqft")),
    petsAllowed: parseBoolean(params.get("petsAllowed")),
    parking: parseBoolean(params.get("parking")),
    keywords: params.get("keywords") || "",
    excludeKeywords: params.get("excludeKeywords") || "",
    sort: params.get("sort") || "newest",
    sources: (params.get("sources") || "").split(",").map((value) => value.trim()).filter(Boolean)
  };
}

function hydrateForm(filters) {
  form.neighborhoods.value = Array.isArray(filters.neighborhoods)
    ? filters.neighborhoods.join(", ")
    : filters.neighborhoods || "";
  form.minPrice.value = filters.minPrice ?? "";
  form.maxPrice.value = filters.maxPrice ?? "";
  form.minBeds.value = filters.minBeds ?? "";
  form.minBaths.value = filters.minBaths ?? "";
  form.minSqft.value = filters.minSqft ?? "";
  form.petsAllowed.checked = Boolean(filters.petsAllowed);
  form.parking.checked = Boolean(filters.parking);
  form.keywords.value = filters.keywords || "";
  form.excludeKeywords.value = filters.excludeKeywords || "";
  form.sort.value = filters.sort || "newest";
  form.querySelectorAll('input[name="sources"]').forEach((checkbox) => {
    checkbox.checked = (filters.sources || []).includes(checkbox.value);
  });
  heroNeighborhoods.textContent = form.neighborhoods.value || "All LA";
}

function readFormFilters() {
  const selectedSources = [...form.querySelectorAll('input[name="sources"]:checked')].map(
    (checkbox) => checkbox.value
  );

  return {
    neighborhoods: form.neighborhoods.value
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    minPrice: parseNumberOrEmpty(form.minPrice.value),
    maxPrice: parseNumberOrEmpty(form.maxPrice.value),
    minBeds: parseNumberOrEmpty(form.minBeds.value),
    minBaths: parseNumberOrEmpty(form.minBaths.value),
    minSqft: parseNumberOrEmpty(form.minSqft.value),
    petsAllowed: form.petsAllowed.checked,
    parking: form.parking.checked,
    keywords: form.keywords.value.trim(),
    excludeKeywords: form.excludeKeywords.value.trim(),
    sort: form.sort.value,
    sources: selectedSources
  };
}

function setStatus(message, variant = "info") {
  statusBanner.hidden = false;
  statusBanner.textContent = message;
  statusBanner.style.borderColor = variant === "error" ? "rgba(162, 48, 35, 0.22)" : "";
  statusBanner.style.color = variant === "error" ? "#8d2c22" : "";
}

function clearStatus() {
  statusBanner.hidden = true;
  statusBanner.textContent = "";
  statusBanner.style.borderColor = "";
  statusBanner.style.color = "";
}

function formatMoney(value) {
  if (!Number.isFinite(value)) {
    return "Price on source";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(value);
}

function formatRelativeDate(dateString) {
  if (!dateString) {
    return "Unknown date";
  }

  const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const diffMs = new Date(dateString).getTime() - Date.now();
  const diffHours = Math.round(diffMs / (1000 * 60 * 60));

  if (Math.abs(diffHours) < 24) {
    return formatter.format(diffHours, "hour");
  }

  return formatter.format(Math.round(diffHours / 24), "day");
}

function renderMetrics(stats) {
  const cards = [
    { label: "Matches", value: stats.total ?? 0 },
    { label: "Average price", value: stats.avgPrice ? formatMoney(stats.avgPrice) : "N/A" },
    { label: "Pet-friendly", value: stats.petFriendly ?? 0 },
    { label: "With parking", value: stats.parking ?? 0 }
  ];

  metricsGrid.innerHTML = cards
    .map(
      (card) => `
        <article class="metric-card">
          <p class="metric-label">${card.label}</p>
          <p class="metric-value">${card.value}</p>
        </article>
      `
    )
    .join("");
}

function renderSourceSummary(items) {
  sourceSummary.innerHTML = "";

  items.forEach((item) => {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = item.ok ? `${item.label}: ${item.count}` : `${item.label}: unavailable`;
    pill.style.background = item.ok ? "rgba(47, 111, 79, 0.12)" : "rgba(162, 48, 35, 0.1)";
    pill.style.color = item.ok ? "#2f6f4f" : "#8d2c22";
    sourceSummary.appendChild(pill);
  });
}

function listingMeta(listing) {
  const parts = [];

  if (listing.unitMix) {
    parts.push(listing.unitMix);
  }

  if (Number.isFinite(listing.beds)) {
    parts.push(`${listing.beds} bd`);
  }

  if (Number.isFinite(listing.baths)) {
    parts.push(`${listing.baths} ba`);
  }

  if (Number.isFinite(listing.sqft)) {
    parts.push(`${listing.sqft} sq ft`);
  }

  parts.push(listing.neighborhood || "Los Angeles");
  return parts.join(" • ");
}

function renderListings(listings) {
  listingsGrid.innerHTML = "";

  if (!listings.length) {
    listingsGrid.innerHTML = `
      <div class="empty-state">
        <h3>No matches yet</h3>
        <p>Try widening the price range, reducing keyword filters, or enabling more sources.</p>
      </div>
    `;
    return;
  }

  const fragment = document.createDocumentFragment();

  listings.forEach((listing) => {
    const node = template.content.cloneNode(true);
    node.querySelector(".source-pill").textContent = listing.source;
    node.querySelector(".meta-pill").textContent = listing.address || listing.neighborhood || "Los Angeles";
    node.querySelector(".listing-title").textContent = listing.title;
    node.querySelector(".listing-price").textContent = formatMoney(listing.price);
    node.querySelector(".listing-details").textContent = listingMeta(listing);
    node.querySelector(".listing-description").textContent = listing.description || "No extra notes provided.";
    node.querySelector(".listing-time").textContent = `Posted ${formatRelativeDate(listing.listedAt)}`;

    const link = node.querySelector(".listing-link");
    link.href = listing.url;
    link.textContent =
      listing.sourceKey === "apartments" ? "Open Apartments.com search" : "Open listing";

    const flags = node.querySelector(".listing-flags");
    if (listing.petFriendly) {
      const flag = document.createElement("span");
      flag.className = "flag";
      flag.textContent = "Pet friendly";
      flags.appendChild(flag);
    }

    if (listing.parking) {
      const flag = document.createElement("span");
      flag.className = "flag";
      flag.textContent = "Parking";
      flags.appendChild(flag);
    }

    if (listing.contact) {
      const flag = document.createElement("span");
      flag.className = "flag";
      flag.textContent = listing.contact;
      flags.appendChild(flag);
    }

    fragment.appendChild(node);
  });

  listingsGrid.appendChild(fragment);
}

async function requestListings(endpoint, method, filters) {
  const options = { method, headers: {} };

  let url = endpoint;
  if (method === "GET") {
    url += `?${filtersToQuery(filters)}`;
  } else {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(filters);
  }

  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`);
  }

  return response.json();
}

async function loadListings({ forceRefresh = false } = {}) {
  const filters = readFormFilters();
  currentFilters = filters;
  heroNeighborhoods.textContent = filters.neighborhoods.join(", ") || "All LA";

  setStatus(forceRefresh ? "Refreshing sources..." : "Loading listings...");

  try {
    const payload = await requestListings(
      forceRefresh ? "/api/refresh" : "/api/listings",
      forceRefresh ? "POST" : "GET",
      filters
    );

    currentFilters = payload.filters;
    renderMetrics(payload.meta.stats);
    renderSourceSummary(payload.meta.sourceSummary);
    renderListings(payload.listings);

    resultsHeadline.textContent = `${payload.listings.length} apartment matches`;
    lastRefreshLabel.textContent = payload.meta.lastRefreshAt
      ? new Date(payload.meta.lastRefreshAt).toLocaleString()
      : "Not yet refreshed";

    const query = filtersToQuery(payload.filters);
    window.history.replaceState({}, "", `${window.location.pathname}?${query}`);
    clearStatus();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not load listings.", "error");
  }
}

async function initialize() {
  const configResponse = await fetch("/api/config");
  const config = await configResponse.json();
  defaultFilters = config.defaultFilters;

  const startingFilters = getFiltersFromUrl() || getSavedPreset() || defaultFilters;
  hydrateForm(startingFilters);
  await loadListings();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await loadListings();
});

refreshButton.addEventListener("click", async () => {
  await loadListings({ forceRefresh: true });
});

resetButton.addEventListener("click", async () => {
  hydrateForm(defaultFilters);
  await loadListings();
});

savePresetButton.addEventListener("click", () => {
  const filters = readFormFilters();
  savePreset(filters);
  setStatus("Preset saved on this device.");
  window.setTimeout(clearStatus, 1800);
});

shareButton.addEventListener("click", async () => {
  const shareUrl = `${window.location.origin}${window.location.pathname}?${filtersToQuery(currentFilters || readFormFilters())}`;

  try {
    await navigator.clipboard.writeText(shareUrl);
    setStatus("Share link copied.");
    window.setTimeout(clearStatus, 1800);
  } catch {
    setStatus(shareUrl);
  }
});

initialize().catch((error) => {
  setStatus(error instanceof Error ? error.message : "Dashboard could not initialize.", "error");
});
