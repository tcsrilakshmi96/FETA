import "server-only";

import type { City } from "@/lib/cities";
import type { Place } from "@/lib/server/places";

// A list place shown from Feta's own data (founder, 30 Nov 2026: "the
// initial 8 picks … always immediate cause its coming from notion"): her
// Notion places carry their timings, price, veg food, website and picture,
// checked by her verifier, so they're built in the shape of a Google place
// and go through exactly the same rules, with no live Google check. Google's
// photo is fetched only for one with no picture of its own, once its card is
// on screen.

export type ListFacts = {
  place_id: string;
  name: string;
  kind: "EAT" | "DRINK" | "DO";
  tags: string[];
  lat: number;
  lng: number;
  timings?: string | null;
  price?: string | null;
  veg?: string | null;
  veg_estimate?: boolean | null;
  website?: string | null;
  picture?: string | null;
};

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
type Period = { open: { day: number; hour: number; minute: number }; close: { day: number; hour: number; minute: number } };

// "Mon-Fri 08:00-22:30; Sat-Sun 07:00-23:30" (or with commas between the
// days), "Tue closed", "Fri-Sat 18:00-02:00", "Mon & Wed-Sat 12:00-15:00 and
// 17:00-22:00", "Tue/Thu 10:00-18:00", "8am–12am", "Tue-Sat from 17:00",
// "11:30-late", "Open 24 hours". Null when it can't be read for sure
// (seasons, "by appointment"): Feta then says "Hours not available".
export function parseTimings(text: string): Period[] | null {
  if (/^\s*(open )?(24 ?hours|24\/7|always open)\s*(\([^)]*\))?\s*$/i.test(text)) return parseTimings("Mon-Sun 00:00-24:00");
  let s = text
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/,? ?(and )?(public |bank )?holidays?\b/g, "")
    .replace(/\b(sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)days?\b/g, (_w, d: string) => d.slice(0, 3))
    .replace(/\b(sun|mon|tue|wed|thu|fri|sat)\/(?=(sun|mon|tue|wed|thu|fri|sat)\b)/g, "$1, ")
    .replace(/\b(timings?|hours|open)\s*:?\s*/g, "")
    .replace(/\b(daily|every ?day)\b/g, "mon-sun")
    .replace(/\b(breakfast|brunch|lunch|dinner|bar|kitchen|cafe|restaurant)\b\s*/g, "")
    .replace(/\b(sun|mon|tue|wed|thu|fri|sat) (?=(sun|mon|tue|wed|thu|fri|sat)\b)/g, "$1, ")
    .replace(/([a-z]{3}):/g, "$1 ")
    .replace(/[–—]/g, "-")
    .replace(/\bto\b/g, "-")
    .replace(/\s*-\s*/g, "-")
    .replace(/\band\b|&/g, ",")
    .replace(/\s*,\s*/g, ", ")
    .replace(/(\d) ?(am|pm)\b/g, "$1$2")
    .replace(/(\d{1,2}):(\d{2})(am|pm)/g, "$1$2$3")
    .replace(/\s+/g, " ")
    // "Mon-Sat 11:00-20:00, Sun 12:00-18:00": a comma after hours starts the next days
    .replace(/(\d|am|pm|late|midnight|closed), (?=(sun|mon|tue|wed|thu|fri|sat)\b)/g, "$1; ")
    .trim();
  if (!s || /[a-z]{3}-[a-z]{3}:|jan|feb|apr|may|jun|jul|aug|sep|oct|nov|dec|season|appointment|varies|seasonal/.test(s)) return null;
  if (/^(open )?(24 ?hours|24\/7|always open)$/.test(s)) s = "mon-sun 00:00-24:00";
  // "closed mon" → "mon closed"
  s = s.replace(/closed ((?:[a-z]{3}(?:-[a-z]{3})?,? ?)+)/g, "$1 closed");
  const clock = (t: string): number | null => {
    if (t === "late") return 26 * 60; // "late": till 2 am, so the evening counts
    if (t === "midnight") return 24 * 60;
    const m = /^(\d{1,2})(?::|\.)?(\d{2})?(am|pm)?$/.exec(t);
    if (!m) return null;
    let h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 24; // "8am-12am": till midnight
    if (h > 24 || min > 59) return null;
    return h * 60 + min;
  };
  const periods: Period[] = [];
  const seen = new Set<number>();
  for (const raw of s.split(/;/).map((p) => p.trim()).filter(Boolean)) {
    // Hours with no days ("10:00-23:00") are every day.
    const part = /^(\d|from )/.test(raw) ? `mon-sun ${raw}` : raw;
    const m = /^((?:[a-z]{3}(?:-[a-z]{3})?(?:, ?)?)+) (.+)$/.exec(part);
    if (!m) return null;
    const days: number[] = [];
    for (const span of m[1].split(",").map((x) => x.trim()).filter(Boolean)) {
      const [a, b] = span.split("-");
      const from = DAYS.indexOf(a);
      const to = b === undefined ? from : DAYS.indexOf(b);
      if (from < 0 || to < 0) return null;
      for (let d = from, n = 0; n < 7; d = (d + 1) % 7, n++) {
        days.push(d);
        if (d === to) break;
      }
    }
    const rest = m[2].trim();
    if (rest === "closed") {
      days.forEach((d) => seen.add(d));
      continue;
    }
    const ranges: [number, number][] = [];
    for (const r of rest.split(",").map((x) => x.trim()).filter(Boolean)) {
      const from = /^from (\S+)$/.exec(r);
      const [a, b] = from ? [from[1], "late"] : r.split("-");
      const open = clock(a ?? "");
      let close = clock(b ?? "");
      if (open === null || close === null) return null;
      if (close <= open) close += 24 * 60; // past midnight
      ranges.push([open, close]);
    }
    if (!ranges.length) return null;
    for (const d of days) {
      seen.add(d);
      for (const [open, close] of ranges) {
        const end = d * 1440 + close;
        periods.push({
          open: { day: d, hour: Math.floor(open / 60), minute: open % 60 },
          close: { day: Math.floor(end / 1440) % 7, hour: Math.floor((end % 1440) / 60), minute: end % 60 },
        });
      }
    }
  }
  return seen.size ? periods : null;
}

const PRICES: Record<string, string> = { Free: "PRICE_LEVEL_FREE", $: "PRICE_LEVEL_INEXPENSIVE", $$: "PRICE_LEVEL_MODERATE", $$$: "PRICE_LEVEL_EXPENSIVE", $$$$: "PRICE_LEVEL_VERY_EXPENSIVE" };

const HOST_TAGS = /^(live_music|live music|music|music venue|concert venue|concerts?|concert hall|gigs|live gigs|jazz club|theatre|historic theatre|drama theatre|musical theatre|opera|arena|stadium|auditorium|amphitheatre|cultural centre|cultural center|arts centre|venue|event venue|music hall)$/;

// The kind of place, in Google's words, from its type and tags, so the
// usual rules (no bars in Things to do, mainly a place to eat) read it the same.
function typesOf(f: ListFacts): string[] {
  const t = new Set(f.tags);
  // A "Do" place that is really a café or bar by its tags is read as one, so
  // Things to do shows it only for something they're into that happens there
  // (founder, 1 Dec 2026: a café in Things to do).
  // A "Do" place that only hosts things (a live music venue, a theatre, a
  // concert hall, an arena) is read as a venue, so Things to do shows it only
  // through what's on there, as for Google's places (testers, 23 Dec 2026:
  // "why is it again showing me just venue instead of events within"; 285 of
  // her Do rows are tagged live_music). A comedy club or cinema stays.
  if (f.kind === "DO" && [...t].some((x) => HOST_TAGS.test(x)) && ![...t].some((x) => /^(landmark|museum|tour|historic site|architecture)$/.test(x))) return ["event_venue", "point_of_interest"];
  if (f.kind === "DO") return [...t].some((x) => /^(bar|pub|cocktail bar|brewery|lounge|cafe|café|coffee|restaurant)$/.test(x)) || t.has("taste_coffee") ? [[...t].some((x) => /^(bar|pub|cocktail bar|brewery|lounge)$/.test(x)) ? "bar" : "cafe", "food"] : ["tourist_attraction", "point_of_interest"];
  if (f.kind === "DRINK") return t.has("taste_coffee") ? ["coffee_shop", "cafe", "food"] : t.has("taste_tea") ? ["tea_house", "cafe", "food"] : ["bar", "food"];
  // Mainly meat or fish by its tags, read as Google would type it, so a
  // vegetarian never gets it (audit, 30 Nov 2026).
  if ([...t].some((x) => /^(seafood|fish|sushi)$/.test(x))) return ["seafood_restaurant", "restaurant", "food"];
  if ([...t].some((x) => /^(steakhouse|steak|bbq|barbecue|smokehouse)$/.test(x))) return ["steak_house", "restaurant", "food"];
  if (t.has("bakery")) return ["bakery", "food"];
  if (t.has("taste_coffee")) return ["cafe", "restaurant", "food"];
  return ["restaurant", "food"];
}

// Open now and the next closing time in the city, from the weekly hours, as
// Google would give them.
function currentHours(periods: Period[], city: City, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone: city.timeZone }).formatToParts(now);
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "0";
  const day = DAYS.indexOf(get("weekday").toLowerCase().slice(0, 3));
  const at = day * 1440 + Number(get("hour")) * 60 + Number(get("minute"));
  const WEEK = 7 * 1440;
  for (const p of periods) {
    const o = p.open.day * 1440 + p.open.hour * 60 + p.open.minute;
    let c = p.close.day * 1440 + p.close.hour * 60 + p.close.minute;
    if (c <= o) c += WEEK;
    for (const t of [at, at + WEEK]) {
      if (t >= o && t < c) return { openNow: true, nextCloseTime: new Date(now.getTime() + (c - t) * 60000).toISOString() };
    }
  }
  return { openNow: false };
}

export function listPlace(f: ListFacts, city: City, now = new Date()): Place {
  const periods = f.timings ? parseTimings(f.timings) : null;
  const types = typesOf(f);
  const veg = f.veg === "Only veg" || f.veg === "Serves veg dishes" ? true : f.veg === "No veg dishes" ? false : undefined;
  return {
    id: f.place_id,
    displayName: { text: f.name },
    primaryType: types[0],
    types,
    location: { latitude: f.lat, longitude: f.lng },
    ...(f.price && PRICES[f.price] ? { priceLevel: PRICES[f.price] } : {}),
    ...(periods ? { regularOpeningHours: { periods }, currentOpeningHours: currentHours(periods, city, now) } : {}),
    businessStatus: "OPERATIONAL",
    ...(veg !== undefined ? { servesVegetarianFood: veg } : {}),
    ...(f.website && /^https?:\/\//.test(f.website) ? { websiteUri: f.website } : {}),
    feta: {
      listed: true,
      ...(periods ? {} : { hoursUnknown: true }),
      ...(veg === true && f.veg_estimate ? { vegUnconfirmed: true } : {}),
      ...(f.picture && /^https:\/\//.test(f.picture) ? { picture: f.picture } : {}),
      ...(f.tags.length ? { tags: f.tags.map((t) => t.toLowerCase()) } : {}),
    },
  };
}
