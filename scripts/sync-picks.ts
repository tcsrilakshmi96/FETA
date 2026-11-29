// Copies Verified rows of the founder's Notion 📥 Picks Inbox into Feta's
// list places (lib/server/notion-sync.ts). For testing a city at a time:
//   npm run sync-picks -- Bengaluru 10
// Place IDs come from Google's IDs-only search, which is free; logged as a
// script all the same.
import { anonDb, withCosts } from "@/lib/server/costs";
import { syncNotionPlaces } from "@/lib/server/notion-sync";

const [city, limit] = process.argv.slice(2);
const db = anonDb();
async function main() {
  const report = await withCosts(db, "script", () => syncNotionPlaces(db, { city: city || undefined, limit: limit ? Number(limit) : undefined }), { limit: "route" });
  console.log(`Verified rows read: ${report.checked}`);
  console.log(`Copied into Feta: ${report.added} (Google IDs found: ${report.foundIds})`);
  console.log(`Rejected or Expired taken out: ${report.off}`);
  for (const [why, names] of Object.entries(report.waiting)) console.log(`Waiting, ${why}: ${names.length} (${names.slice(0, 5).join(", ")}${names.length > 5 ? "…" : ""})`);
}
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
