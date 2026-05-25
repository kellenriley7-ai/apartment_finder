import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const cachePath = path.resolve(__dirname, "../data/latest-listings.json");
const dataDir = path.resolve(__dirname, "../data");
const logsDir = path.resolve(dataDir, "logs");
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const tableName = process.env.SUPABASE_LISTING_CACHE_TABLE || "listing_cache";
let supabaseClient = null;

function getSupabaseClient() {
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return null;
  }

  if (!supabaseClient) {
    supabaseClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }

  return supabaseClient;
}

async function readFileCache() {
  const raw = await readFile(cachePath, "utf-8");
  return JSON.parse(raw);
}

async function writeFileCache(payload) {
  await writeFile(cachePath, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
}

function resolveArtifactPath(name) {
  return path.resolve(dataDir, name);
}

export async function readJsonArtifact(name, fallback) {
  try {
    const raw = await readFile(resolveArtifactPath(name), "utf-8");
    return JSON.parse(raw);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return fallback;
    }

    throw error;
  }
}

export async function writeJsonArtifact(name, payload) {
  await writeFile(resolveArtifactPath(name), `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
}

export async function appendJsonLog(name, payload) {
  const logPath = path.resolve(logsDir, name);
  const line = `${JSON.stringify(payload)}\n`;
  await mkdir(logsDir, { recursive: true });
  await writeFile(logPath, line, {
    encoding: "utf-8",
    flag: "a"
  });
}

export async function readListingsCache() {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from(tableName)
      .select("last_refresh_at, source_summary, listings")
      .eq("id", "primary")
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (data) {
      return {
        lastRefreshAt: data.last_refresh_at,
        sourceSummary: data.source_summary || [],
        listings: data.listings || []
      };
    }
  }

  try {
    return await readFileCache();
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

export async function writeListingsCache(payload) {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { error } = await supabase.from(tableName).upsert({
      id: "primary",
      last_refresh_at: payload.lastRefreshAt,
      source_summary: payload.sourceSummary,
      listings: payload.listings,
      updated_at: new Date().toISOString()
    });

    if (error) {
      throw error;
    }
  }

  await writeFileCache(payload);
}
