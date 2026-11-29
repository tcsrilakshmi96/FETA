import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { searchCities } from "@/lib/server/cities";
import { serverWriteKey } from "@/lib/server/costs";
import { placeIdFor } from "@/lib/server/places";

// The founder's Notion picks into Feta (founder, 29 Nov 2026: "lowering the
// google cost as well as the time it's taking to search this on google").
// Verified rows of 📥 Picks Inbox become list places, checked before Google:
// YouTube and Instagram as "▶ Found on YouTube" (source "creator", with the
// video's link), Reddit as a local favourite. Each place's Google place ID is
// found once with the IDs-only search (free) and written back to Notion.
// Rows with no tags wait until they're tagged; Rejected or Expired rows leave
// Feta. Only the place ID, Feta's own words, tags and the link are kept.
// The key (NOTION_TOKEN) reaches only the two tables it was shared with.

const INBOX = "427eda3e58b881dda099cbeb922c78f8";
const NOTION = "https://api.notion.com/v1";

type Props = Record<string, { type: string; title?: { plain_text: string }[]; rich_text?: { plain_text: string }[]; select?: { name: string } | null; url?: string | null; number?: number | null }>;
type Row = { id: string; properties: Props };

export type SyncReport = { checked: number; added: number; foundIds: number; off: number; waiting: Record<string, string[]> };

function notion(path: string, body?: unknown, method = body ? "POST" : "GET") {
  return fetch(`${NOTION}${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.NOTION_TOKEN ?? ""}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => {
    if (!r.ok) throw new Error(`Notion ${r.status}`);
    return r.json();
  });
}

const text = (p?: Props[string]) => (p?.title ?? p?.rich_text ?? []).map((t) => t.plain_text).join("").trim();
const pick = (p?: Props[string]) => p?.select?.name ?? "";

async function rows(filter: unknown, limit: number): Promise<Row[]> {
  const out: Row[] = [];
  let cursor: string | undefined;
  do {
    const r = await notion(`/databases/${INBOX}/query`, { filter, page_size: Math.min(100, limit - out.length), ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...(r.results as Row[]));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < limit);
  return out;
}

// Tags as Feta reads them: lower case, at most 12, each up to 40 letters.
export function notionTags(raw: string): string[] {
  return [...new Set(raw.split(/[,;\n]/).map((t) => t.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 12);
}

export async function syncNotionPlaces(db: SupabaseClient, opts: { city?: string; limit?: number } = {}): Promise<SyncReport> {
  const limit = opts.limit ?? 5000;
  const inCity = opts.city ? [{ property: "City", select: { equals: opts.city } }] : [];
  const verified = await rows({ and: [{ property: "Status", select: { equals: "Verified" } }, ...inCity] }, limit);
  const report: SyncReport = { checked: verified.length, added: 0, foundIds: 0, off: 0, waiting: {} };
  const wait = (why: string, name: string) => (report.waiting[why] ??= []).push(name);
  const places: Record<string, unknown>[] = [];
  for (const row of verified) {
    const p = row.properties;
    const name = text(p.Name);
    const type = pick(p.Type);
    const source = pick(p.Source);
    const kind = type === "Eat" ? "EAT" : type === "Drink" ? "DRINK" : type === "Do" ? "DO" : null;
    if (!name || !kind) {
      wait(type === "Shop" ? "Shop (for Style later)" : "no name or type", name || row.id);
      continue;
    }
    const tags = notionTags(text(p.Tags));
    if (!tags.length) {
      wait("no tags yet", name);
      continue;
    }
    if (source !== "YouTube" && source !== "Instagram" && source !== "Reddit") {
      wait(`source ${source || "empty"} (not copied yet)`, name);
      continue;
    }
    const cityName = pick(p.City);
    const city = searchCities(cityName, 1).find((c) => c.name.toLowerCase() === cityName.toLowerCase() || c.matched?.toLowerCase() === cityName.toLowerCase());
    if (!city) {
      wait(`not a city Feta knows (${cityName || "empty"})`, name);
      continue;
    }
    let placeId = text(p["Google Place ID"]);
    if (!placeId) {
      placeId = (await placeIdFor([name, text(p.Area), city.name].filter(Boolean).join(", "), city)) ?? "";
      if (!placeId) {
        wait("not found on Google Maps", name);
        continue;
      }
      report.foundIds++;
      await notion(`/pages/${row.id}`, { properties: { "Google Place ID": { rich_text: [{ text: { content: placeId } }] }, "Last checked": { date: { start: new Date().toISOString().slice(0, 10) } } } }, "PATCH");
    }
    places.push({
      place_id: placeId,
      name,
      kind,
      note: text(p["Why it's special"]).slice(0, 300),
      tags,
      city_id: city.id,
      country: city.country,
      time_zone: city.timeZone,
      currency: city.currency,
      source: source === "Reddit" ? "local" : "creator",
      ...(source === "Reddit" ? {} : { found_on: source, link: p["Source link"]?.url ?? "" }),
      mentions: Math.max(1, Math.round(p.Mentions?.number ?? 1)),
      notion_id: row.id,
    });
  }
  // Rows now Rejected or Expired that were copied before leave Feta.
  const gone = await rows({ and: [{ or: [{ property: "Status", select: { equals: "Rejected" } }, { property: "Status", select: { equals: "Expired" } }] }, { property: "Google Place ID", rich_text: { is_not_empty: true } }, ...inCity] }, 5000);
  report.off = gone.length;
  for (let i = 0; i < Math.max(places.length, 1); i += 400) {
    const { data, error } = await db.rpc("sync_notion_places", { p_key: serverWriteKey(), p_places: places.slice(i, i + 400), p_off: i === 0 ? gone.map((g) => g.id) : [] });
    if (error) throw new Error(error.message);
    report.added += (data as number) ?? 0;
  }
  return report;
}
