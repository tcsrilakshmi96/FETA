import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { distanceKm, type City } from "@/lib/cities";
import { cityById } from "@/lib/server/cities";
import { serverWriteKey } from "@/lib/server/costs";
import { placeLocation } from "@/lib/server/places";
import { tooFar, type FoundOn, type Kind, type Taste } from "@/lib/server/picks";

// The founder's places within reach of the person, nearest first, for the
// picks and the ★ Feta Picks sheet (founder, 17 Nov 2026: "it's showing
// everything in Bangalore instead of just places near me"). Their
// locations are kept for up to 30 days, as Google allows; missing or old
// ones are looked up first (about ₹0.4 each, once a month per place).

const LOCATE_AT_ONCE = 40;
const DUE_MS = 25 * 24 * 3600 * 1000;
const RETRY_MS = 24 * 3600 * 1000;

export type FounderPlace = { placeId: string; name: string; note: string; tags: string[]; kind: Kind; km: number; local: boolean; foundOn?: FoundOn };

// "founder": her own places (★ Feta Picks, with her note). "local": places
// locals recommend, from her research (founder, 19 Nov 2026) and Reddit in
// her Notion picks, shown as "Local favourite" with no note and never in the
// ★ sheet. "creator": a YouTube video or Instagram post in her Notion picks
// recommends it (founder, 29 Nov 2026), "▶ Found on YouTube" with its link.
export type PlaceSource = "founder" | "local" | "creator";

// A creator's link opens only that site's own video or post, over https.
export function creatorLink(site: unknown, url: unknown): url is string {
  if (typeof url !== "string" || url.length > 300) return false;
  if (site === "YouTube") return /^https:\/\/(www\.|m\.)?(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)[\w-]{6,}/.test(url);
  if (site === "Instagram") return /^https:\/\/(www\.)?instagram\.com\/(p|reel|reels)\/[\w-]{5,}/.test(url);
  return false;
}

export async function founderPlacesNear(db: SupabaseClient, opts: { city: City; kinds: Kind[]; origin: { lat: number; lng: number }; taste: Taste; sources?: PlaceSource[] }): Promise<FounderPlace[]> {
  const { data } = await db.from("founder_places").select("place_id, name, note, tags, kind, source, found_on, link, lat, lng, located_at").eq("city_id", opts.city.id).eq("active", true).in("kind", opts.kinds).in("source", opts.sources ?? ["founder"]).limit(500);
  const rows = data ?? [];
  // One Google couldn't find is tried again the next day, not on every
  // search (audit, 24 Nov 2026: up to ₹17 a search for places gone from Google).
  const age = (r: { located_at: string | null }) => (r.located_at ? Date.now() - new Date(r.located_at).getTime() : Infinity);
  const due = rows.filter((r) => (r.lat === null ? age(r) > RETRY_MS : age(r) > DUE_MS)).slice(0, LOCATE_AT_ONCE);
  if (due.length) {
    const tried = await Promise.all(due.map(async (r) => ({ r, at: await placeLocation(r.place_id).catch(() => null) })));
    for (const { r, at } of tried) if (at) Object.assign(r, { lat: at.lat, lng: at.lng });
    await db.rpc("locate_founder_places", { p_key: serverWriteKey(), p_places: tried.map(({ r, at }) => ({ place_id: r.place_id, ...(at ?? {}) })) });
  }
  return rows
    .filter((r) => r.lat !== null && r.lng !== null)
    .map((r) => ({ placeId: r.place_id as string, name: (r.name as string) ?? "", note: (r.note as string) ?? "", tags: (r.tags as string[] | null) ?? [], kind: r.kind as Kind, local: r.source === "local", ...(r.source === "creator" && creatorLink(r.found_on, r.link) ? { foundOn: { site: r.found_on as FoundOn["site"], url: r.link as string } } : {}), km: distanceKm(opts.origin, { lat: r.lat as number, lng: r.lng as number }) }))
    .filter((p) => !tooFar(p.km, opts.taste.answers))
    .sort((a, b) => a.km - b.km);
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
