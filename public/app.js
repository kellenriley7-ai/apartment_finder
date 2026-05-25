const form = document.querySelector("#filtersForm");
const listingsGrid = document.querySelector("#listingsGrid");
const metricsGrid = document.querySelector("#metricsGrid");
const statusBanner = document.querySelector("#statusBanner");
const resultsHeadline = document.querySelector("#resultsHeadline");
const sourceSummary = document.querySelector("#sourceSummary");
const reviewQueuePanel = document.querySelector("#reviewQueuePanel");
const sourceHealthPanel = document.querySelector("#sourceHealthPanel");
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
let currentPayload = null;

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
    areaNames: params.get("areaNames") || "",
    neighborhoods: params.get("neighborhoods") || "",
    zipCodes: params.get("zipCodes") || "",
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
  form.areaNames.value = Array.isArray(filters.areaNames) ? filters.areaNames.join(", ") : filters.areaNames || "";
  form.neighborhoods.value = Array.isArray(filters.neighborhoods)
    ? filters.neighborhoods.join(", ")
    : filters.neighborhoods || "";
  form.zipCodes.value = Array.isArray(filters.zipCodes) ? filters.zipCodes.join(", ") : filters.zipCodes || "";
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
  heroNeighborhoods.textContent = form.areaNames.value || form.neighborhoods.value || "All LA";
}

function readFormFilters() {
  const selectedSources = [...form.querySelectorAll('input[name="sources"]:checked')].map(
    (checkbox) => checkbox.value
  );

  return {
    areaNames: form.areaNames.value
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    neighborhoods: form.neighborhoods.value
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    zipCodes: form.zipCodes.value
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

function formatTimestamp(value) {
  return value ? new Date(value).toLocaleString() : "Not yet run";
}

function renderMetrics(stats, reviewStats = {}) {
  const cards = [
    { label: "Matches", value: stats.total ?? 0 },
    { label: "Average price", value: stats.avgPrice ? formatMoney(stats.avgPrice) : "N/A" },
    { label: "Review queue", value: reviewStats.totalQueued ?? 0 },
    { label: "Saved", value: reviewStats.favorites ?? 0 }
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
    pill.textContent = item.ok
      ? `${item.label}: ${item.fetched ?? item.count ?? 0} fetched`
      : `${item.label}: unavailable`;
    pill.style.background = item.ok ? "rgba(47, 111, 79, 0.12)" : "rgba(162, 48, 35, 0.1)";
    pill.style.color = item.ok ? "#2f6f4f" : "#8d2c22";
    sourceSummary.appendChild(pill);
  });
}

function statusLabel(status) {
  return {
    pending: "Pending",
    reviewing: "Reviewing",
    shortlisted: "Shortlisted",
    dismissed: "Passed"
  }[status] || "Unreviewed";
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

  if (listing.zipCode) {
    parts.push(listing.zipCode);
  }

  parts.push(listing.neighborhood || "Los Angeles");
  return parts.join(" • ");
}

function renderPipeline(meta) {
  const queueItems = (meta.reviewQueue || [])
    .map(
      (entry) => `
        <div class="pipeline-item">
          <div>
            <strong>${entry.title}</strong>
            <p>${formatMoney(entry.price)} • ${entry.address}</p>
          </div>
          <div class="pipeline-item-end">
            <span class="pill tiny-pill">${statusLabel(entry.status)}</span>
            <span class="pipeline-time">${formatRelativeDate(entry.queuedAt)}</span>
          </div>
        </div>
      `
    )
    .join("");

  reviewQueuePanel.innerHTML = `
    <div class="panel-header">
      <div>
        <p class="section-kicker">Review Queue</p>
        <h3>${meta.reviewStats?.totalQueued ?? 0} tracked listings</h3>
      </div>
      <div class="panel-stats">
        <span class="pill tiny-pill">Pending ${meta.reviewStats?.pending ?? 0}</span>
        <span class="pill tiny-pill">Shortlisted ${meta.reviewStats?.shortlisted ?? 0}</span>
      </div>
    </div>
    <div class="pipeline-list">
      ${queueItems || '<p class="pipeline-empty">New matches will land here after refresh.</p>'}
    </div>
  `;

  const run = meta.lastRun;
  const sourceRows = (run?.sources || meta.sourceSummary || [])
    .map(
      (source) => `
        <div class="pipeline-item">
          <div>
            <strong>${source.label}</strong>
            <p>${source.ok ? `${source.fetched ?? source.count ?? 0} fetched • ${source.new ?? 0} new • ${source.queued ?? 0} queued` : source.error || "Unavailable"}</p>
          </div>
          <span class="pill tiny-pill ${source.ok ? "ok-pill" : "bad-pill"}">${source.ok ? "Healthy" : "Needs attention"}</span>
        </div>
      `
    )
    .join("");

  sourceHealthPanel.innerHTML = `
    <div class="panel-header">
      <div>
        <p class="section-kicker">Source Health</p>
        <h3>Latest pipeline run</h3>
      </div>
      <span class="pipeline-time">${formatTimestamp(run?.timestamp || meta.lastRefreshAt)}</span>
    </div>
    <div class="panel-stats">
      <span class="pill tiny-pill">Fetched ${run?.totalFetched ?? 0}</span>
      <span class="pill tiny-pill">New ${run?.totalNew ?? 0}</span>
      <span class="pill tiny-pill">Queued ${run?.totalQueued ?? 0}</span>
    </div>
    <div class="pipeline-list">
      ${sourceRows || '<p class="pipeline-empty">No run history yet.</p>'}
    </div>
  `;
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
    link.textContent = "Open source listing";

    const flags = node.querySelector(".listing-flags");
    [listing.petFriendly ? "Pet friendly" : "", listing.parking ? "Parking" : "", listing.contact || "", statusLabel(listing.reviewStatus)]
      .filter(Boolean)
      .forEach((label) => {
        const flag = document.createElement("span");
        flag.className = "flag";
        flag.textContent = label;
        flags.appendChild(flag);
      });

    const card = node.querySelector(".listing-card");
    card.dataset.id = listing.id;

    const favoriteButton = node.querySelector('[data-action="favorite"]');
    favoriteButton.dataset.id = listing.id;
    favoriteButton.textContent = listing.isFavorite ? "Saved" : "Save";

    const shortlistButton = node.querySelector('[data-action="shortlist"]');
    shortlistButton.dataset.id = listing.id;
    shortlistButton.textContent = listing.reviewStatus === "shortlisted" ? "Shortlisted" : "Shortlist";

    const passButton = node.querySelector('[data-action="dismissed"]');
    passButton.dataset.id = listing.id;
    passButton.textContent = listing.reviewStatus === "dismissed" ? "Passed" : "Pass";

    fragment.appendChild(node);
  });

  listingsGrid.appendChild(fragment);
}

async function requestJson(endpoint, options = {}) {
  const response = await fetch(endpoint, options);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}`);
  }

  return data;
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

  return requestJson(url, options);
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

    currentPayload = payload;
    currentFilters = payload.filters;
    renderMetrics(payload.meta.stats, payload.meta.reviewStats);
    renderSourceSummary(payload.meta.sourceSummary);
    renderPipeline(payload.meta);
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

async function toggleFavorite(id) {
  await requestJson(`/api/listings/${encodeURIComponent(id)}/favorite`, {
    method: "POST"
  });
  await loadListings();
}

async function setReviewStatus(id, status) {
  await requestJson(`/api/review-queue/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ status })
  });
  await loadListings();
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

listingsGrid.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) {
    return;
  }

  const id = button.dataset.id;
  const action = button.dataset.action;
  if (!id || !action) {
    return;
  }

  try {
    if (action === "favorite") {
      await toggleFavorite(id);
      return;
    }

    if (action === "shortlist") {
      await setReviewStatus(id, "shortlisted");
      return;
    }

    if (action === "dismissed") {
      await setReviewStatus(id, "dismissed");
    }
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not update listing.", "error");
  }
});

initialize().catch((error) => {
  setStatus(error instanceof Error ? error.message : "Dashboard could not initialize.", "error");
});
