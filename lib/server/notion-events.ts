import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { City } from "@/lib/cities";
import { saveEventsCache } from "@/lib/server/costs";
import { cityCalendar, isPage, type FoundEvent } from "@/lib/server/events";
import type { Intent } from "@/lib/server/intents";
import { listServes } from "@/lib/server/list-tags";

// The founder's Notion events (founder, 30 Nov 2026), copied into
// notion_events by `npm run sync-events` once her verifier marks them
// Verified: free to read, so they're offered before any paid web search.
// Each is for what its tags say, the way her list places are.

export type NotionEvent = FoundEvent & { tags: string[] };

const memo = new Map<string, { at: number; events: NotionEvent[] }>();
const MINUTES = 60 * 1000;

// This city's events still on in the coming two weeks (the second week for
// "next live music on …" when nothing of a kind is on in its window).
const inDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export async function notionEventsFor(db: SupabaseClient, city: City): Promise<NotionEvent[]> {
  const cal = cityCalendar(city.timeZone);
  const key = `${city.id}|${cal.today}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < 10 * MINUTES) return hit.events;
  const { data, error } = await db
    .from("notion_events")
    .select("title, venue_name, area, event_date, end_date, start_time, price_text, min_price, url, tags, lat, lng, picture")
    .eq("city_id", city.id)
    .lte("event_date", inDays(cal.today, 14))
    .or(`end_date.gte.${cal.today},event_date.gte.${cal.today}`)
    .limit(500);
  if (error) {
    console.error("Notion events", error.message);
    return [];
  }
  const events = (data ?? [])
    .map((r) => ({
      title: r.title as string,
      venueName: [r.venue_name, r.area].filter(Boolean).join(", "),
      date: r.event_date as string,
      ...(r.end_date && r.end_date > r.event_date ? { endDate: r.end_date as string } : {}),
      time: (r.start_time as string) ?? "",
      priceText: (r.price_text as string) ?? "",
      minPrice: r.min_price === null || r.min_price === undefined ? null : Number(r.min_price),
      url: r.url as string,
      fromList: true,
      notion: true,
      ...(typeof r.lat === "number" && typeof r.lng === "number" ? { pin: { lat: r.lat, lng: r.lng } } : {}),
      ...(r.picture ? { picture: r.picture as string } : {}),
      tags: (r.tags as string[]) ?? [],
    }))
    .filter((e) => isPage(e.url));
  memo.set(key, { at: Date.now(), events });
  // Kept like searched events, so a share of one can be checked as found by Feta.
  if (events.length) await saveEventsCache(db, `${city.id}|events|notion|${cal.today}`, events.map((e) => ({ ...e, tags: undefined, notion: undefined, pin: undefined, picture: undefined })), "", 24);
  return events;
}

// For each thing they're into, the events whose tags serve it; with nothing
// chosen (null), all of them.
export function notionEventLists(events: NotionEvent[], kinds: (Intent | null)[]) {
  return kinds.map((intent) => ({
    intent,
    events: intent ? events.filter((e) => listServes({ name: e.title, tags: e.tags }, [intent]).length > 0) : events,
  }));
}
