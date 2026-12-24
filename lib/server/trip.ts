import "server-only";
import { isMainlandChina, type City } from "@/lib/cities";
import { cityAt, searchCities } from "@/lib/server/cities";
import type { Itinerary } from "@/lib/server/itinerary";
import { planDays } from "@/lib/server/plan-days";
import { bestPhoto, findDestination, placeLocation, searchPlaces, type Place } from "@/lib/server/places";
import { photoRef, placePhotoRef } from "@/lib/server/photo-ref";
import { brandOf, type Pick } from "@/lib/server/picks";
import { FAKE } from "@/lib/server/fake-places";
import { askGemini } from "@/lib/server/taste-reader";
import { stayKind } from "@/lib/stay-budget";

// The trip planner in Ask Feta (founder, 14 Nov 2026): 1) a route of cities,
// nights and a two-line story for each (Venice, from general knowledge, no
// Google content), 2) getting around with rough costs (Venice, marked as
// estimates), 3) hotels per city (Google Maps, place IDs stored), 4) day
// plans per city, built live with the picks engine, 3 days at a time.

// areas: where to stay in a big place or a region (North Goa, South Goa),
// suggested with the route; base: the one they chose, so stays and day
// plans are searched there, not at the map's centre of "Goa" (tester, 26 Nov
// 2026: North Goa plans landed in Panjim). Names only, Feta's own words.
// placeId: the stop on Google Maps, looked up once and kept (place IDs are
// what Feta may store), so its photo shows on the route (testers, 23 Dec
// 2026: "I am not really knowing the places it's putting together").
export type TripArea = { name: string; why: string };
export type TripCity = { name: string; country: string; cityId: string | null; nights: number; story: string; focus: string; areas?: TripArea[]; base?: string | null; placeId?: string | null };
export type TripLeg = { from: string; to: string; mode: "train" | "flight" | "bus" | "ferry" | "car"; minutes: number; cost: number; note?: string };
export type TripTransport = { legs: TripLeg[]; trains: number; flights: number; tip: string; currency: string };
export type Stay = {
  placeId: string;
  name: string;
  area: string;
  rating?: number;
  ratingCount?: number;
  mapsUri: string;
  website: string | null;
  photo: Pick["photo"];
  lat?: number;
  lng?: number;
};
// A planned day as kept on the trip: place IDs, times and Feta's words:
// why each stop is there ("Because you love…", made with the plan) and why
// a day is empty (testers, 23 Dec 2026: "it's not showing what why?").
export type SavedStop = { time: string; slot: string; placeId: string; kind: string; travel?: string; because?: string };
export type SavedDay = { date: string; label: string; stops: SavedStop[]; back?: string; why?: string };

// An itinerary's day as kept on the trip.
export function savedDay(d: Itinerary["days"][number]): SavedDay {
  return {
    date: d.date,
    label: d.label,
    stops: d.stops.map((st) => ({ time: st.time, slot: st.slot, placeId: st.pick.placeId, kind: st.pick.kind, ...(st.travel ? { travel: st.travel } : {}), ...(st.pick.because ? { because: st.pick.because.slice(0, 140) } : {}) })),
    ...(d.back ? { back: d.back } : {}),
    ...(d.why ? { why: d.why } : {}),
  };
}

export type Trip = {
  id: string;
  title: string;
  start_date: string | null;
  who: string | null;
  home_currency: string | null;
  cities: TripCity[];
  transport: TripTransport | null;
  hotel_budget: string | null;
  stays: Record<string, { shown: string[]; chosen: string | null }>;
  days?: Record<string, SavedDay[]>;
};

// What Venice returns for a route.
export type RouteIn = { title?: string; start?: string | null; who?: string; cities?: { name?: string; country?: string; nights?: number; story?: string; focus?: string; areas?: { name?: string; why?: string }[]; base?: string | null; placeId?: string | null }[] };

// Cities as Feta knows them (its own GeoNames list), so stays and day plans
// can find them. A city Feta doesn't know keeps its name and is chat-only.
export function cleanRoute(route: RouteIn) {
  const cities: TripCity[] = (route.cities ?? [])
    .filter((c) => c.name)
    .slice(0, 12)
    .map((c) => {
      const [match] = searchCities(c.name!, 1);
      return {
        name: c.name!.slice(0, 40),
        country: (c.country ?? match?.countryName ?? "").slice(0, 40),
        cityId: match ? match.id : null,
        // Nights sent as words ("three") or not at all count as 1, never NaN (audit, 10 Dec 2026).
        nights: Math.max(1, Math.min(30, Math.round(Number(c.nights) || 1))),
        story: (c.story ?? "").slice(0, 280),
        focus: (c.focus ?? "").slice(0, 80),
        areas: (Array.isArray(c.areas) ? c.areas : [])
          .filter((a) => a && typeof a.name === "string" && a.name.trim())
          .slice(0, 4)
          .map((a) => ({ name: String(a.name).trim().slice(0, 40), why: String(a.why ?? "").trim().slice(0, 80) })),
        base: typeof c.base === "string" && c.base.trim() ? c.base.trim().slice(0, 40) : null,
        ...(typeof c.placeId === "string" && /^[A-Za-z0-9_-]{10,300}$/.test(c.placeId) ? { placeId: c.placeId } : {}),
      };
    });
  const start = /^\d{4}-\d{2}-\d{2}$/.test(route.start ?? "") ? route.start! : null;
  const who = ["solo", "partner", "friends", "family", "kids"].includes(route.who ?? "") ? route.who! : null;
  return { title: tripTitle(route.title ?? "", cities), start_date: start, who, cities };
}

// "7 nights in Japan", always from the cities' nights, so the title and the
// card never disagree (tester, 22 Nov 2026: "8 days" next to 6 nights).
export function tripTitle(title: string, cities: { name: string; country: string; nights: number }[]) {
  const nights = cities.reduce((n, c) => n + c.nights, 0);
  const place = title.replace(/^\s*\d+\s*(days?|nights?|weeks?)\s*(in|across|around|through)?\s*/i, "").trim() || (cities.length === 1 ? cities[0].name : cities[0]?.country) || "your trip";
  return `${nights} ${nights === 1 ? "night" : "nights"} in ${place}`.slice(0, 80);
}

// The chat header for a saved trip ("Japan · 4–11 Feb"), from the trip
// itself, so it matches the card (tester: header 4–8 Feb, card from 5 Feb).
export function tripHeader(trip: { title: string; start_date: string | null; cities: { nights: number }[] }) {
  const place = trip.title.replace(/^\d+ nights? in /, "");
  if (!trip.start_date) return place.slice(0, 60);
  const nights = trip.cities.reduce((n, c) => n + c.nights, 0);
  const d = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  const end = new Date(new Date(`${trip.start_date}T00:00:00Z`).getTime() + nights * 86400000).toISOString().slice(0, 10);
  const sameMonth = trip.start_date.slice(0, 7) === end.slice(0, 7);
  return `${place} · ${sameMonth ? d(trip.start_date, { day: "numeric" }) : d(trip.start_date, { day: "numeric", month: "short" })}–${d(end, { day: "numeric", month: "short" })}`.slice(0, 60);
}

// Getting around: getting there from home, the legs between the cities in
// order, and back home, by train, flight, bus or ferry, with rough times and
// costs per person in their currency (founder, 16 Nov 2026: "the whole
// thing with stay and travel").
export async function estimateTransport(trip: Trip, home: City | null): Promise<TripTransport> {
  const currency = trip.home_currency ?? home?.currency ?? "USD";
  const away = home && !trip.cities.some((c) => c.cityId === home.id);
  const stops = trip.cities.map((c) => `${c.name} (${c.nights} nights)`);
  const route = (away ? [`${home.name} (home)`, ...stops, `${home.name} (home)`] : stops).join(" → ");
  // Test mode spends nothing: made-up legs.
  if (FAKE) {
    const names = away ? [home.name, ...trip.cities.map((c) => c.name), home.name] : trip.cities.map((c) => c.name);
    const legs = names.slice(1).map((to, i) => ({ from: names[i], to, mode: (away && (i === 0 || i === names.length - 2) ? "flight" : "car") as TripLeg["mode"], minutes: 75, cost: 4000 }));
    return { legs, trains: 0, flights: legs.filter((l) => l.mode === "flight").length, tip: "", currency };
  }
  // On Gemini: Venice credits are for Ask Feta only (founder, 23 Nov 2026).
  const reply = await askGemini<{ legs?: TripLeg[]; tip?: string }>(`You plan how travellers get between cities. Reply with only a JSON object:
{"legs": [{"from": city, "to": city, "mode": "train", "flight", "bus", "ferry" or "car", "minutes": door-to-door travel time as a number, "cost": typical one-way cost per person in ${currency} as a number (economy or standard class, booked a few weeks ahead), "note": under 8 words, e.g. "Shinkansen, covered by a rail pass"}],
 "tip": one short sentence that saves money or hassle on this route (e.g. whether a rail pass pays off), or "".}
One leg between each pair of places in the order given (including from and back to home when listed), by the way most travellers would go. Rough numbers are fine; never invent precision.

Route: ${route}.`, 20000);
  const legs = (reply.legs ?? [])
    .filter((l) => l.from && l.to)
    .slice(0, 15)
    .map((l) => ({
      from: String(l.from).slice(0, 40),
      to: String(l.to).slice(0, 40),
      mode: (["train", "flight", "bus", "ferry", "car"].includes(l.mode) ? l.mode : "train") as TripLeg["mode"],
      minutes: Math.max(10, Math.round(Number(l.minutes) || 60)),
      cost: Math.max(0, Math.round(Number(l.cost) || 0)),
      note: l.note ? String(l.note).slice(0, 60) : undefined,
    }));
  return {
    legs,
    trains: legs.filter((l) => l.mode === "train").length,
    flights: legs.filter((l) => l.mode === "flight").length,
    tip: (reply.tip ?? "").slice(0, 200),
    currency,
  };
}


// A city on the route as a place to search from: Feta's list first, else
// Google Maps (an island, a small town), placed in its nearest city.
export async function cityPoint(c: TripCity): Promise<{ lat: number; lng: number; city: City } | null> {
  const [match] = searchCities(c.name, 1);
  if (match && match.name.toLowerCase() === c.name.toLowerCase()) return { lat: match.lat, lng: match.lng, city: match };
  const found = await findDestination(`${c.name}, ${c.country}`);
  const city = found ? cityAt(found) : match ?? null;
  return found && city ? { lat: found.lat, lng: found.lng, city } : match ? { lat: match.lat, lng: match.lng, city: match } : null;
}

// A photo for each stop on the route (testers, 23 Dec 2026): the stop's
// place ID is looked up once (about ₹3, the same search as cityPoint's) and
// kept on the trip; the phone gets a signed reference to that place's photo,
// fetched only when it's on screen (about ₹1, /api/photo). No photo address
// or picture is stored. Test mode spends nothing and shows none.
export async function stopPhotos(trip: Trip, lookUp: boolean): Promise<{ cities: TripCity[]; photos: (string | null)[] }> {
  const cities = await Promise.all(
    trip.cities.map(async (c) => {
      if (c.placeId || !lookUp || FAKE) return c;
      const found = await findDestination(`${c.name}, ${c.country}`).catch(() => null);
      return found?.id ? { ...c, placeId: found.id } : c;
    }),
  );
  return { cities, photos: cities.map((c) => (c.placeId ? placePhotoRef(c.placeId) : null)) };
}

function toStay(p: Place, city: City): Stay {
  const best = bestPhoto(p);
  const credit = best?.authorAttributions?.[0];
  const area = p.addressComponents?.find((a) => a.types?.includes("sublocality") || a.types?.includes("neighborhood"))?.longText ?? city.name;
  return {
    placeId: p.id,
    name: p.displayName?.text ?? "Hotel",
    area,
    rating: p.rating,
    ratingCount: p.userRatingCount,
    mapsUri: p.googleMapsUri ?? `https://www.google.com/maps/place/?q=place_id:${p.id}`,
    website: p.websiteUri ?? null,
    photo: best ? { uri: "", ref: photoRef(best.name), credit: credit?.displayName ?? "Google Maps", creditUri: credit?.uri } : null,
    lat: p.location?.latitude,
    lng: p.location?.longitude,
  };
}

// Three well-reviewed stays in a city for the top of their range (one search
// per city), in the area they chose when they chose one ("budget hotel or
// guesthouse in Anjuna, Goa"): the search itself finds the area, no lookup.
export async function findStays(c: TripCity, budget: { min: number; max: number; currency: string }, who: string | null): Promise<Stay[]> {
  if (FAKE) return ["Casa Test", "The Test Hostel", "Test Beach Resort"].map((name, i) => ({ placeId: `fake_stay_${i}`, name, area: c.base ?? c.name, rating: 4.5 - i / 10, ratingCount: 200, mapsUri: "https://www.google.com/maps", website: null, photo: null }));
  const at = await cityPoint(c);
  if (!at || isMainlandChina(at.city)) return [];
  const kind = stayKind(budget.max, budget.currency);
  const romantic = who === "partner" && !/hostel|budget/.test(kind);
  const places = await searchPlaces({
    query: `${romantic ? `romantic ${kind}` : kind} in ${c.base ? `${c.base}, ` : ""}${c.name}`,
    lat: at.lat,
    lng: at.lng,
    radiusKm: 20,
    openNow: false,
    needsDiet: false,
    regionCode: at.city.country,
    count: 10,
  });
  return places
    .filter((p) => (p.types ?? []).some((t) => ["lodging", "hotel", "resort_hotel", "inn", "japanese_inn", "bed_and_breakfast", "guest_house"].includes(t)))
    .filter((p) => (p.rating ?? 0) >= 4 && (p.userRatingCount ?? 0) >= 30)
    .sort((a, b) => (b.rating ?? 0) * Math.log10((b.userRatingCount ?? 1) + 10) - (a.rating ?? 0) * Math.log10((a.userRatingCount ?? 1) + 10))
    // One hotel per chain (traveller, 23 Nov 2026: HF Fénix Lisboa and HF
    // Fénix Music as two of three choices).
    .filter((p, i, all) => all.findIndex((o) => brandOf(o.displayName?.text ?? "") === brandOf(p.displayName?.text ?? "")) === i)
    .slice(0, 3)
    .map((p) => toStay(p, at.city));
}

// Day plans for one city on the route, from its first night (or a later
// day), 3 days at a time, near their hotel when they've chosen one.
export async function planCityDays(opts: {
  token: string;
  trip: Trip;
  index: number;
  fromDay: number;
  hotel: { lat: number; lng: number } | null;
}): Promise<{ itinerary: Itinerary | null; notice?: string }> {
  const c = opts.trip.cities[opts.index];
  const at = await cityPoint(c);
  if (!at) return { itinerary: null, notice: `I couldn't find ${c.name} on the map.` };
  if (isMainlandChina(at.city)) return { itinerary: null, notice: `Feta can't check places in mainland China yet, so I can't plan days in ${c.name}.` };
  // From their hotel, else the area they chose to stay in (looked up once,
  // about ₹3), else the place itself. A hotel chosen on an earlier visit is
  // kept only as its place ID, so the card can't send where it is: it's
  // looked up here (about ₹0.4) rather than quietly planning from the area.
  const chosen = opts.trip.stays?.[String(opts.index)]?.chosen;
  const hotel = opts.hotel ?? (chosen ? await placeLocation(chosen).catch(() => null) : null);
  const base = !hotel && c.base ? await findDestination(`${c.base}, ${c.name}, ${c.country}`) : null;
  const point = hotel ?? base ?? at;
  const origin = { lat: point.lat, lng: point.lng, label: c.base ? `Near ${c.base}` : `Anywhere in ${c.name}`, source: "city" as const, city: at.city };
  // The first day in this city: the trip's start plus the nights before it.
  const before = opts.trip.cities.slice(0, opts.index).reduce((n, x) => n + x.nights, 0) + opts.fromDay;
  const startDate = new Date(`${tripStart(opts.trip.start_date, at.city.timeZone)}T12:00:00Z`);
  startDate.setUTCDate(startDate.getUTCDate() + before);
  const days = Math.min(3, c.nights - opts.fromDay);
  const { itinerary, limited } = await planDays(opts.token, {
    origin,
    start: startDate.toISOString().slice(0, 10),
    days,
    who: opts.trip.who,
    focus: c.focus,
    trip: `${c.name} · ${opts.trip.title}`.slice(0, 60),
    place: c.name,
    hotel,
  });
  if (!itinerary) return { itinerary: null, notice: limited ?? `I couldn't find enough open places to plan those days in ${c.name}.` };
  return { itinerary };
}

// The first day of the trip: the date they gave; with none ("Not sure yet"),
// a typical week from a week today, never quietly today (tester, 26 Nov
// 2026: a Goa trip with no dates started the same afternoon).
export function tripStart(start: string | null, timeZone: string, now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
  if (start && start >= today) return start;
  if (start) return today;
  const later = new Date(`${today}T12:00:00Z`);
  later.setUTCDate(later.getUTCDate() + 7);
  return later.toISOString().slice(0, 10);
}
