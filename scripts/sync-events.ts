// Copies Verified rows of the founder's Notion 📅 Events into Feta's
// notion_events (lib/server/notion-sync.ts): npm run sync-events
// Notion only, no paid calls.
import { anonDb } from "@/lib/server/costs";
import { syncNotionEvents } from "@/lib/server/notion-sync";

const db = anonDb();
syncNotionEvents(db)
  .then((report) => {
    console.log(`Verified events read: ${report.checked}`);
    console.log(`Copied into Feta: ${report.added}`);
    console.log(`No longer Verified, taken out: ${report.off}`);
    for (const [why, names] of Object.entries(report.waiting)) console.log(`Waiting, ${why}: ${names.length} (${names.slice(0, 5).join(", ")}${names.length > 5 ? "…" : ""})`);
  })
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
