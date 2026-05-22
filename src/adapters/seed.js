import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const seedPath = path.resolve(__dirname, "../../data/seed-listings.json");

export async function fetchSeedListings() {
  const raw = await readFile(seedPath, "utf-8");
  const listings = JSON.parse(raw);
  return listings.map((listing) => ({
    ...listing,
    provider: "seed"
  }));
}
