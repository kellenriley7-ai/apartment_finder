function parseCsvEnv(name, fallback = "") {
  return (process.env[name] ?? fallback)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function normalizeAreaName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export const AREA_DEFINITIONS = {
  hollywood: {
    label: "Hollywood",
    searchSlug: "hollywood-ca",
    localities: ["Hollywood"],
    keywords: ["hollywood"],
    zipCodes: ["90028", "90038", "90068"]
  },
  "west hollywood": {
    label: "West Hollywood",
    searchSlug: "west-hollywood-ca",
    localities: ["West Hollywood"],
    keywords: ["west hollywood"],
    zipCodes: ["90046", "90069"]
  },
  "century city": {
    label: "Century City",
    searchSlug: "century-city-los-angeles-ca",
    localities: ["Los Angeles"],
    keywords: ["century city"],
    zipCodes: ["90067"]
  },
  "east hollywood": {
    label: "East Hollywood",
    searchSlug: "east-hollywood-los-angeles-ca",
    localities: ["Los Angeles"],
    keywords: ["east hollywood", "virgil village", "little armenia", "thai town"],
    zipCodes: ["90027", "90028", "90029", "90038", "90004"]
  }
};

export function getAreaDefinition(areaName) {
  return AREA_DEFINITIONS[normalizeAreaName(areaName)] || null;
}

export const DEFAULT_ALLOWED_AREAS = parseCsvEnv(
  "ALLOWED_AREAS",
  "Hollywood,West Hollywood,Century City,East Hollywood"
);

export const DEFAULT_ALLOWED_ZIP_CODES = parseCsvEnv("ALLOWED_ZIP_CODES", "90028,90038,90046,90067,90069");

export const DEFAULT_ALLOWED_LOCALITIES = parseCsvEnv("ALLOWED_LOCALITIES", "Hollywood,West Hollywood");

export const DEFAULT_SCRAPE_FILTERS = {
  minPrice: "",
  maxPrice: 4000,
  minBeds: 2,
  minBaths: 2,
  minSqft: 1000,
  petsAllowed: false,
  parking: false,
  keywords: "",
  excludeKeywords: "",
  sort: "newest"
};

const DEFAULT_ZIP_SLUGS = {
  "90004": "los-angeles-ca-90004",
  "90027": "los-angeles-ca-90027",
  "90028": "los-angeles-ca-90028",
  "90029": "los-angeles-ca-90029",
  "90038": "los-angeles-ca-90038",
  "90046": "los-angeles-ca-90046",
  "90067": "los-angeles-ca-90067",
  "90068": "los-angeles-ca-90068",
  "90069": "west-hollywood-ca-90069"
};

const DEFAULT_EXTRA_SEARCH_SLUGS = parseCsvEnv("APARTMENTS_EXTRA_SEARCH_SLUGS", "");

function readZipSlugOverrides() {
  const raw = process.env.APARTMENTS_ZIP_SLUG_OVERRIDES || "";
  const overrides = {};

  for (const part of raw.split(",")) {
    const [zip, slug] = part.split("=").map((value) => value?.trim());
    if (zip && slug) {
      overrides[zip] = slug;
    }
  }

  return overrides;
}

export function getZipSlug(zipCode) {
  const overrides = readZipSlugOverrides();
  return overrides[zipCode] || DEFAULT_ZIP_SLUGS[zipCode] || `los-angeles-ca-${zipCode}`;
}

export function buildZipSearchUrl(zipCode, filters = DEFAULT_SCRAPE_FILTERS) {
  const slug = getZipSlug(zipCode);
  const params = new URLSearchParams();

  if (filters.minSqft) {
    params.set("sfmin", String(filters.minSqft));
  }

  const query = params.toString();
  return `https://www.apartments.com/${slug}/min-${filters.minBeds}-bedrooms-${filters.minBaths}-bathrooms-under-${filters.maxPrice}/fitness-center/${query ? `?${query}` : ""}`;
}

export function buildZipSearchUrls(zipCodes = DEFAULT_ALLOWED_ZIP_CODES, filters = DEFAULT_SCRAPE_FILTERS) {
  return zipCodes.map((zipCode) => buildZipSearchUrl(zipCode, filters));
}

export function buildSlugSearchUrl(slug, filters = DEFAULT_SCRAPE_FILTERS) {
  const params = new URLSearchParams();

  if (filters.minSqft) {
    params.set("sfmin", String(filters.minSqft));
  }

  const query = params.toString();
  return `https://www.apartments.com/${slug}/min-${filters.minBeds}-bedrooms-${filters.minBaths}-bathrooms-under-${filters.maxPrice}/fitness-center/${query ? `?${query}` : ""}`;
}

export function buildAreaSearchUrl(areaName, filters = DEFAULT_SCRAPE_FILTERS) {
  const definition = getAreaDefinition(areaName);
  if (!definition?.searchSlug) {
    return "";
  }

  return buildSlugSearchUrl(definition.searchSlug, filters);
}

export function buildAreaSearchUrls(areaNames = DEFAULT_ALLOWED_AREAS, filters = DEFAULT_SCRAPE_FILTERS) {
  return areaNames
    .map((areaName) => buildAreaSearchUrl(areaName, filters))
    .filter(Boolean);
}

export function buildAdditionalSearchUrls(filters = DEFAULT_SCRAPE_FILTERS) {
  return DEFAULT_EXTRA_SEARCH_SLUGS.map((slug) => buildSlugSearchUrl(slug, filters));
}

export function buildDefaultSearchUrls(
  zipCodes = DEFAULT_ALLOWED_ZIP_CODES,
  filters = DEFAULT_SCRAPE_FILTERS,
  areaNames = DEFAULT_ALLOWED_AREAS
) {
  const areaUrls = buildAreaSearchUrls(areaNames, filters);
  if (areaUrls.length) {
    return [...new Set([...areaUrls, ...buildAdditionalSearchUrls(filters)])];
  }

  return [...new Set([...buildZipSearchUrls(zipCodes, filters), ...buildAdditionalSearchUrls(filters)])];
}
