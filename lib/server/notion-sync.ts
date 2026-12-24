import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cityAt, cityNamed, countryCodeOf } from "@/lib/server/cities";
import { distanceKm } from "@/lib/cities";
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
const EVENTS = "41ceda3e58b881f08cc3e4a62115ff46";
const NOTION = "https://api.notion.com/v1";

type Props = Record<string, { type: string; title?: { plain_text: string }[]; rich_text?: { plain_text: string }[]; select?: { name: string } | null; url?: string | null; number?: number | null; date?: { start: string } | null }>;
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

async function rows(filter: unknown, limit: number, table = INBOX): Promise<Row[]> {
  const out: Row[] = [];
  let cursor: string | undefined;
  do {
    const r = await notion(`/databases/${table}/query`, { filter, page_size: Math.min(100, limit - out.length), ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...(r.results as Row[]));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < limit);
  return out;
}

// Tags as Feta reads them: lower case, at most 12, each up to 40 letters.
export function notionTags(raw: string): string[] {
  return [...new Set(raw.split(/[,;\n]/).map((t) => t.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 12);
}

// Her verifier's yes/no columns (founder, 24 Dec 2026), kept as tags the
// Filters read like Google's answers (picks.ts); only a Yes counts.
export const FACT_TAGS: Record<string, string> = { "Kid friendly": "kid friendly", "Pet friendly": "pet friendly", "Good for groups": "groups", "Good for a date": "date", "Outdoor seating": "outdoor seating" };
export const factTags = (p: Record<string, { select?: { name?: string } | null } | undefined>) => Object.entries(FACT_TAGS).filter(([col]) => p[col]?.select?.name === "Yes").map(([, tag]) => tag);

// The Feta city a row is in: its City, else (a row filed under a country
// or state, such as "Poland") the city its Area or Venue names in that
// country, whole or as a part's first or last word ("Krakow - Old Town",
// "Centro de Lima", "Lagos Island"). A town Feta doesn't know ("Port
// Antonio") is never guessed from its neighbourhood.
export function cityOf(p: { City?: string; Area?: string; Venue?: string }) {
  const named = cityNamed(p.City ?? "");
  if (named) return named;
  const country = countryCodeOf(p.City ?? "");
  if (!country) return null;
  const parts = [p.Area ?? "", ...(p.Venue ?? "").split(",").reverse()].flatMap((s) => s.split(/\s[-–\/]\s|,/)).map((s) => s.trim()).filter(Boolean);
  const names = parts.flatMap((part) => {
    const w = part.split(/\s+/).filter((x) => x.length >= 4);
    return [part, w[0], w[w.length - 1]].filter(Boolean) as string[];
  });
  const found = names.map(cityNamed).find((c) => c && c.country === country) ?? null;
  // A neighbourhood found in Area ("Śródmieście", "Lekki") is filed under the
  // city it's part of (Warsaw, Lagos), so people there see it (2 Dec 2026).
  const big = found ? cityAt(found) : null;
  return big && big.country === found!.country ? big : found;
}

// The lowest price a ticket page gives ("₹499 onwards", "£15–£25", "Free"),
// in the city's currency, or null when it gives none.
export function minPriceOf(priceText: string): number | null {
  if (/^\s*free\b/i.test(priceText)) return 0;
  const n = /(\d[\d,]*(?:\.\d+)?)/.exec(priceText)?.[1];
  return n ? Number(n.replace(/,/g, "")) : null;
}

export type EventSyncReport = { checked: number; added: number; off: number; waiting: Record<string, string[]> };

// Verified rows of 📅 Events into Feta's notion_events (founder, 30 Nov
// 2026): checked by her filler and verifier agents, so Feta shows them in
// Things to do before any paid web search. Rows no longer Verified leave.
export async function syncNotionEvents(db: SupabaseClient, opts: { limit?: number } = {}): Promise<EventSyncReport> {
  const limit = opts.limit ?? 10000;
  const verified = await rows({ property: "Status", select: { equals: "Verified" } }, limit, EVENTS);
  const report: EventSyncReport = { checked: verified.length, added: 0, off: 0, waiting: {} };
  const wait = (why: string, name: string) => (report.waiting[why] ??= []).push(name);
  const events: Record<string, unknown>[] = [];
  for (const row of verified) {
    const p = row.properties;
    const title = text(p.Event);
    const date = p.Date?.date?.start?.slice(0, 10) ?? "";
    const url = p.Link?.url ?? "";
    const tags = notionTags(text(p.Tags));
    if (!title || !date) {
      wait("no name or date", title || row.id);
      continue;
    }
    if (!/^https?:\/\//.test(url)) {
      wait("no booking link", title);
      continue;
    }
    if (!tags.length) {
      wait("no tags yet", title);
      continue;
    }
    const city = cityOf({ City: pick(p.City), Area: text(p.Area), Venue: text(p.Venue) });
    if (!city) {
      wait(`not a city Feta knows (${pick(p.City) || "empty"})`, title);
      continue;
    }
    const priceText = text(p.Price).slice(0, 80);
    events.push({
      notion_id: row.id,
      city_id: city.id,
      title,
      venue_name: text(p.Venue),
      area: text(p.Area),
      event_date: date,
      end_date: p.Ends?.date?.start?.slice(0, 10) ?? null,
      start_time: (/^\d{1,2}:\d{2}$/.test(text(p["Start time"])) ? text(p["Start time"]).padStart(5, "0") : ""),
      price_text: priceText,
      min_price: minPriceOf(priceText),
      url,
      tags,
      kind: pick(p.Kind),
      ...pinOf(text(p["Map pin"]), city),
      ...(/^https:\/\//.test(p.Picture?.url ?? "") && !/google|ggpht|instagram|fbcdn|youtube|ytimg/i.test(p.Picture?.url ?? "") ? { picture: p.Picture!.url } : {}),
    });
  }
  const gone = await rows({ or: ["Rejected", "Expired", "New", "Ready to check"].map((s) => ({ property: "Status", select: { equals: s } })) }, 10000, EVENTS);
  report.off = gone.length;
  for (let i = 0; i < Math.max(events.length, 1); i += 400) {
    const { data, error } = await db.rpc("sync_notion_events", { p_key: serverWriteKey(), p_events: events.slice(i, i + 400), p_off: i === 0 ? gone.map((g) => g.id) : [] });
    if (error) throw new Error(error.message);
    report.added += (data as number) ?? 0;
  }
  return report;
}

// Google's place IDs are letters, digits, "_" and "-", and never only digits.
export function googlePlaceId(id: string) {
  return /^[A-Za-z0-9_-]{16,300}$/.test(id) && !/^\d+$/.test(id);
}

// How a Notion pick is labelled in Feta (founder, 29-30 Nov 2026): a
// YouTube video or Instagram post is a creator's ("▶ Found on …", with the
// post's link), Reddit is a local favourite, and a guide or article ("Other")
// is "📰 Featured in <site>" with the article's link; an "Other" pick whose
// link is an Instagram post counts as Instagram. The database keeps a booking
// or review site from ever being a "Featured in".
const TICKET_SITE = /\b(ticketmaster|eventbrite|dice\.fm|songkick|bandsintown|seetickets|axs|livenation|live nation|stubhub|tixr|fever(up)?|bookmyshow|district|skiddle|ra\.co|resident advisor|zomato|swiggy|tripadvisor|yelp|opentable|resy|tock|sevenrooms|thefork|google)\b/i;
export function listSource(source: string, link: string, who: string): { source: "local" | "creator" | "featured" | "founder"; found_on?: string; link?: string } {
  // Her own ★ place: only its checked facts are added (sync_notion_places).
  if (source === "My places") return { source: "founder" };
  if (source === "Reddit") return { source: "local" };
  if (source === "YouTube" || source === "Instagram") return { source: "creator", found_on: source, link };
  if (/^https:\/\/(www\.)?instagram\.com\/(p|reel|reels)\//.test(link)) return { source: "creator", found_on: "Instagram", link };
  let host = "";
  try {
    host = new URL(link).hostname.replace(/^(www|m)\./, "");
  } catch {
    return { source: "local" };
  }
  // A ticket, booking or review site isn't a guide that features a place
  // (founder's city check, 1 Dec 2026: "Featured in Ticketmaster").
  if (TICKET_SITE.test(host) || TICKET_SITE.test(who)) return { source: "local" };
  const guide = (who && !who.startsWith("@") ? who : host).replace(/[<>]/g, "").trim().slice(0, 60);
  return { source: "featured", found_on: guide, link };
}

// A row's map pin ("12.9719, 77.6412") when it's a real point within a
// day trip of its city (100 km), else nothing and Feta looks it up.
export function pinOf(pin: string, city: { lat: number; lng: number }): { lat?: number; lng?: number } {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(pin);
  if (!m) return {};
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || distanceKm(city, { lat, lng }) > 100) return {};
  return { lat, lng };
}

// What her verifier checked about a place, so Feta shows it from its own
// data (list-place.ts): timings as written, price, veg food (an estimate
// gets the "not confirmed" chip; any "estimate" in Checked notes counts, the
// safe side), its website (never a post, thread or Google link) and its own
// picture (never Google's or a social site's). A review or directory page
// (Restaurant Guru, OpenRice…) isn't their website either (sample check, 1 Dec 2026).
export const POST_LINK = /reddit\.com|redd\.it|instagram\.com\/(p|reel|reels|tv|stories)\/|youtube\.com|youtu\.be|google\.|goo\.gl|restaurantguru\.|openrice\.|dinefind\.|restaurantes\.com\.pt|happycow\.|tabelog\.|tripadvisor\.|yelp\.|zomato\.|swiggy\.|justdial\.|thefork\.|foursquare\.|timeout\.com|pide\.at/i;
// A place's own website: its address carries a word of the place's name
// ("lafarine.com" for La Farine, "chezpanisse.com", or their own Instagram or
// Facebook page, instagram.com/umi.warszawa for Umi), or it's where to book
// it; anything else (a blog, a guide's article, a directory) isn't, and Feta
// shows the website Google has instead (founder's sample checks, 1-2 Dec
// 2026: Zomato pages, travel blogs and articles kept coming in as websites).
const BOOKING = /(^|\.)(opentable|resy|exploretock|sevenrooms|district|eazydiner|dineout|quandoo|bookatable|tablecheck|chope|thefork)\./i;
export function ownWebsite(url: string, name: string): boolean {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false;
  }
  if (POST_LINK.test(url)) return false;
  if (BOOKING.test(host)) return true;
  const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  let path = "";
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    path = "";
  }
  // The page's own address counts only for their Instagram or Facebook page;
  // anywhere else a page named after them is as likely a blog post about them.
  const social = /^(m\.|[a-z-]+\.)?(instagram|facebook)\.com$/.test(host);
  const bare = fold(social ? host + path : host).replace(/[^a-z0-9]/g, "");
  const words = fold(name).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !["cafe", "restaurant", "kitchen", "house", "hotel", "coffee", "bistro", "the"].includes(w));
  const squashed = fold(name).replace(/[^a-z0-9]/g, "");
  // A short name (Umi, OPA, PAI) counts whole.
  return words.some((w) => bare.includes(w)) || (squashed.length >= 3 && bare.includes(squashed.slice(0, 6)));
}

function listFacts(p: Props) {
  const website = ownWebsite(p.Website?.url ?? "", text(p.Name)) ? (p.Website?.url ?? "") : "";
  const picture = p.Picture?.url ?? "";
  return {
    timings: text(p.Timings).slice(0, 300),
    price: pick(p.Price),
    veg: pick(p["Veg food"]),
    veg_estimate: /estimat/i.test(text(p["Checked notes"])),
    ...(website ? { website } : {}),
    ...(/^https:\/\//.test(picture) && !/google|ggpht|instagram|fbcdn|youtube|ytimg|zomato|swiggy/i.test(picture) ? { picture } : {}),
  };
}

export async function syncNotionPlaces(db: SupabaseClient, opts: { city?: string; limit?: number } = {}): Promise<SyncReport> {
  const limit = opts.limit ?? 20000;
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
    const own = notionTags(text(p.Tags));
    const tags = own.length ? [...new Set([...own, ...factTags(p as never)])] : own;
    if (!tags.length) {
      wait("no tags yet", name);
      continue;
    }
    if (source !== "YouTube" && source !== "Instagram" && source !== "Reddit" && source !== "Other" && source !== "My places") {
      wait(`source ${source || "empty"} (not copied yet)`, name);
      continue;
    }
    const cityName = pick(p.City);
    // A row filed under a state or country ("Michigan") is in the city its
    // Area names, as for events (founder, 1 Dec 2026).
    const city = cityOf({ City: cityName, Area: text(p.Area) });
    if (!city) {
      wait(`not a city Feta knows (${cityName || "empty"})`, name);
      continue;
    }
    // A Google place ID is never only digits (founder, 1 Dec 2026: 966 rows
    // carried a page number from Instagram or a guide); one that isn't
    // Google's is looked up like a missing one.
    let placeId = googlePlaceId(text(p["Google Place ID"])) ? text(p["Google Place ID"]) : "";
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
      ...listSource(source, p["Source link"]?.url ?? "", text(p["Who said it"])),
      mentions: Math.max(1, Math.round(p.Mentions?.number ?? 1)),
      notion_id: row.id,
      ...pinOf(text(p["Map pin"]), city),
      ...listFacts(p),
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
