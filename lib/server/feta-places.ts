import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { distanceKm, type City } from "@/lib/cities";
import { cityById } from "@/lib/server/cities";
import { later, serverWriteKey } from "@/lib/server/costs";
import { listPlace, type ListFacts } from "@/lib/server/list-place";
import { placeLocation, type Place } from "@/lib/server/places";
import { tooFar, type FoundOn, type Kind, type Taste } from "@/lib/server/picks";

// The founder's places within reach of the person, nearest first, for the
// picks and the ★ Feta Picks sheet (founder, 17 Nov 2026: "it's showing
// everything in Bangalore instead of just places near me"). Their
// locations are kept for up to 30 days, as Google allows; missing or old
// ones are looked up first (about ₹0.4 each, once a month per place).

// New list places mostly come with a map pin; the rest are found a few a search.
const LOCATE_AT_ONCE = 10;
const DUE_MS = 25 * 24 * 3600 * 1000;
const RETRY_MS = 24 * 3600 * 1000;
const locating = new Map<string, number>();

export type FounderPlace = { placeId: string; name: string; note: string; tags: string[]; kind: Kind; km: number; local: boolean; addedAt?: string; foundOn?: FoundOn; featuredIn?: { guide: string; url: string }; place?: Place };

// "founder": her own places (★ Feta Picks, with her note). "local": places
// locals recommend, from her research (founder, 19 Nov 2026) and Reddit in
// her Notion picks, shown as "Local favourite" with no note and never in the
// ★ sheet. "creator": a YouTube video or Instagram post in her Notion picks
// recommends it (founder, 29 Nov 2026), "▶ Found on YouTube" with its link.
// "featured": a guide or article in her Notion picks recommends it (30 Nov
// 2026), "📰 Featured in <site>" with the article's link.
export type PlaceSource = "founder" | "local" | "creator" | "featured";

// A creator's link opens only that site's own video or post, over https.
export function creatorLink(site: unknown, url: unknown): url is string {
  if (typeof url !== "string" || url.length > 300) return false;
  if (site === "YouTube") return /^https:\/\/(www\.|m\.)?(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)[\w-]{6,}/.test(url);
  if (site === "Instagram") return /^https:\/\/(www\.)?instagram\.com\/(p|reel|reels)\/[\w-]{5,}/.test(url);
  return false;
}

export async function founderPlacesNear(db: SupabaseClient, opts: { city: City; kinds: Kind[]; origin: { lat: number; lng: number }; taste: Taste; sources?: PlaceSource[] }): Promise<FounderPlace[]> {
  const { data } = await db.from("founder_places").select("place_id, name, note, tags, kind, source, found_on, link, lat, lng, located_at, notion_id, timings, price, veg, veg_estimate, website, picture, created_at").eq("city_id", opts.city.id).eq("active", true).in("kind", opts.kinds).in("source", opts.sources ?? ["founder"]).limit(2000);
  const rows = data ?? [];
  // One Google couldn't find is tried again the next day, not on every
  // search (audit, 24 Nov 2026: up to ₹17 a search for places gone from Google).
  const age = (r: { located_at: string | null }) => (r.located_at ? Date.now() - new Date(r.located_at).getTime() : Infinity);
  // A place being looked up by another search (Home asks for food and things
  // to do at once) isn't paid for twice (audit, 30 Nov 2026).
  const now = Date.now();
  for (const [id, at] of locating) if (now - at > 10 * 60 * 1000) locating.delete(id);
  const due = rows.filter((r) => !locating.has(r.place_id) && (r.lat === null ? age(r) > RETRY_MS : age(r) > DUE_MS)).slice(0, LOCATE_AT_ONCE);
  for (const r of due) locating.set(r.place_id, now);
  // Looked up after the reply (founder, 30 Nov 2026: picks must be instant):
  // a place still without a location is left out this once, and one due a
  // refresh is shown where it was.
  if (due.length)
    later(async () => {
      const tried = await Promise.all(due.map(async (r) => ({ r, at: await placeLocation(r.place_id).catch(() => null) })));
      await db.rpc("locate_founder_places", { p_key: serverWriteKey(), p_places: tried.map(({ r, at }) => ({ place_id: r.place_id, ...(at ?? {}) })) });
    });
  return rows
    .filter((r) => r.lat !== null && r.lng !== null)
    .map((r) => ({ placeId: r.place_id as string, name: (r.name as string) ?? "", note: (r.note as string) ?? "", tags: (r.tags as string[] | null) ?? [], kind: r.kind as Kind, local: r.source === "local", addedAt: (r.created_at as string | null) ?? undefined, ...(r.source === "creator" && creatorLink(r.found_on, r.link) ? { foundOn: { site: r.found_on as FoundOn["site"], url: r.link as string } } : {}), ...(r.source === "featured" && typeof r.link === "string" && /^https:\/\//.test(r.link) && r.found_on ? { featuredIn: { guide: r.found_on as string, url: r.link } } : {}), km: distanceKm(opts.origin, { lat: r.lat as number, lng: r.lng as number }), ...(r.notion_id ? { place: listPlace(r as unknown as ListFacts, opts.city) } : {}) }))
    .filter((p) => !tooFar(p.km, opts.taste.answers))
    .sort((a, b) => a.km - b.km);
}

// Her Notion places among these IDs, built from their own facts, so a kept
// list comes back without a live Google check (founder, 30 Nov 2026).
export async function listPlacesById(db: SupabaseClient, ids: string[], city: City): Promise<Map<string, Place>> {
  if (!ids.length) return new Map();
  const { data } = await db.from("founder_places").select("place_id, name, tags, kind, lat, lng, notion_id, timings, price, veg, veg_estimate, website, picture").in("place_id", ids).eq("active", true).not("notion_id", "is", null).not("lat", "is", null);
  return new Map((data ?? []).map((r) => [r.place_id as string, listPlace(r as unknown as ListFacts, city)]));
}

// Places the founder loves in the app are Feta Picks too (founder, 17 Nov
// 2026), with her note; changing her mind takes them out again. Runs as
// her whenever she rates a place, and when the ★ sheet opens; for anyone
// else it does nothing. Places from her own list are never changed.
export async function syncFounderLoved(db: SupabaseClient) {
  const { data: admin } = await db.rpc("is_admin");
  if (admin !== true) return;
  const [{ data: been }, { data: list }] = await Promise.all([
    db.from("pick_actions").select("place_id, note, category, city_id, verdict").eq("action", "been"),
    db.from("founder_places").select("place_id, note, active, from_app"),
  ]);
  const listed = new Map((list ?? []).map((f) => [f.place_id as string, f]));
  const loved = new Map((been ?? []).filter((b) => b.verdict === "loved").map((b) => [b.place_id as string, b]));
  const add = [...loved.values()]
    .filter((b) => !listed.has(b.place_id) && !String(b.place_id).startsWith("event:"))
    .map((b) => ({ b, city: cityById(b.city_id) }))
    .filter((x): x is { b: typeof x.b; city: City } => !!x.city)
    .map(({ b, city }) => ({ place_id: b.place_id, note: b.note ?? "", kind: b.category === "experiences" ? "DO" : "EAT", city_id: city.id, country: city.country, time_zone: city.timeZone, currency: city.currency, from_app: true }));
  const mine = (list ?? []).filter((f) => f.from_app);
  const changed = mine.filter((f) => loved.has(f.place_id) && (!f.active || (loved.get(f.place_id)!.note ?? "") !== f.note));
  const gone = mine.filter((f) => f.active && !loved.has(f.place_id)).map((f) => f.place_id as string);
  await Promise.all([
    add.length ? db.from("founder_places").insert(add) : null,
    ...changed.map((f) => db.from("founder_places").update({ active: true, note: loved.get(f.place_id)!.note ?? "" }).eq("place_id", f.place_id)),
    gone.length ? db.from("founder_places").update({ active: false }).in("place_id", gone) : null,
  ]);
}
