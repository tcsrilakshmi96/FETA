import { cityById } from "@/lib/server/cities";
import { limitNoticeHere, overBudget, withCosts } from "@/lib/server/costs";
import { userDb, userIdFor } from "@/lib/server/taste";
import { parseRange, stayRange } from "@/lib/stay-budget";
import { cleanRoute, estimateTransport, tripTitle, findStays, planCityDays, savedDay, stopPhotos, type SavedDay, type Stay, type Trip } from "@/lib/server/trip";
import { editStop, tripChat } from "@/lib/server/trip-edit";
import { placePhotoRef } from "@/lib/server/photo-ref";

// Search, AI and photos can take a while; the default cut-off is shorter.
export const maxDuration = 300; // background work started here (a city's guide posts read, up to 3 min) must finish to be counted (audit, 24 Nov 2026)

// The trip planner's steps after the route (which comes from chat):
// save (edited cities), transport (rough estimates), stays (hotels per city
// for a budget), choose (a hotel), days (day plans for one city).
type Body = {
  id?: string;
  action?: "save" | "transport" | "stays" | "choose" | "days" | "base" | "edit" | "chat" | "photos";
  date?: string; // edit: the day
  op?: "remove" | "swap" | "add"; // edit: what to do with a stop
  stop?: number; // edit: which stop on the day
  wish?: string; // edit: what they'd like instead or added
  message?: string; // chat: what they asked
  cities?: Trip["cities"];
  budget?: string; // "500-3000" a night, in the trip's currency
  base?: string | null; // the area they'll stay in, for one city
  index?: number;
  placeId?: string | null;
  fromDay?: number;
  hotel?: { lat?: number; lng?: number } | null;
  home?: string | null; // their city id, for the currency
  only?: number[]; // stays: just these places (the phone has the rest)
  places?: string[]; // photos: the trip's own day stops, by place ID
};

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const db = token ? userDb(token) : null;
  if (!token || !db || !(await userIdFor(db, token))) return Response.json({ error: "Not signed in" }, { status: 401 });
  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const { data: trip } = await db.from("trips").select("*").eq("id", body.id ?? "").maybeSingle<Trip>();
  if (!trip) return Response.json({ error: "No such trip" }, { status: 404 });
  const save = (patch: Partial<Trip>) => db.from("trips").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", trip.id);
  const index = Number(body.index);
  const city = Number.isInteger(index) ? trip.cities[index] : undefined;

  if (body.action === "save") {
    // Edited on the phone: the cities they kept, in their order, with their
    // nights. Getting around and hotels are worked out again after a change.
    // A stop keeps its place on the map (and so its photo) while its name is the same.
    const known = new Map(trip.cities.filter((c) => c.placeId).map((c) => [c.name.toLowerCase(), c.placeId]));
    const kept = cleanRoute({ cities: (body.cities ?? []).map((c) => ({ name: c.name, country: c.country, nights: c.nights, story: c.story, focus: c.focus, areas: c.areas, base: c.base, placeId: known.get(String(c.name ?? "").toLowerCase()) ?? null })) }).cities;
    // "7 nights in Japan" follows the nights they kept.
    const title = tripTitle(trip.title, kept);
    await save({ title, cities: kept, transport: null, stays: {}, days: {} });
    return Response.json({ trip: { ...trip, title, cities: kept, transport: null, stays: {}, days: {} } });
  }

  // A photo for each stop on the route: stops not yet on the map are looked
  // up once and kept (about ₹3 each); past today's limit, only those already known.
  // A reopened trip's day stops get their photos back the same way (signed
  // references, free; each photo fetched on screen, about ₹1): only stops on
  // this trip's days (testers, 23 Dec 2026: a reopened trip had no photos).
  if (body.action === "photos" && Array.isArray(body.places)) {
    const onTrip = new Set(Object.values(trip.days ?? {}).flatMap((ds) => ds.flatMap((d) => d.stops.map((s) => s.placeId))));
    const ids = body.places.filter((p): p is string => typeof p === "string" && onTrip.has(p) && /^[A-Za-z0-9_-]{10,300}$/.test(p)).slice(0, 30);
    return Response.json({ places: Object.fromEntries(ids.map((p) => [p, placePhotoRef(p)])) });
  }
  if (body.action === "photos") {
    const lookUp = !(await overBudget(db));
    const r = await withCosts(db, "trip_photos", () => stopPhotos(trip, lookUp)).catch((error) => {
      console.error(error);
      return null;
    });
    if (!r) return Response.json({ photos: [] });
    if (r.cities.some((c, i) => c.placeId !== trip.cities[i].placeId)) await save({ cities: r.cities });
    return Response.json({ photos: r.photos });
  }

  // Getting around, hotels and changes to a day cost money too: today's
  // limit holds for them (backend audit, 23 Nov 2026: only day plans were limited).
  if ((body.action === "transport" || body.action === "stays" || body.action === "chat" || (body.action === "edit" && body.op !== "remove")) && (await overBudget(db))) return Response.json({ error: await limitNoticeHere("ask") }, { status: 429 });

  // A stop swapped, removed or added on a day (founder, 1 Dec 2026).
  if (body.action === "edit" && city && /^\d{4}-\d{2}-\d{2}$/.test(body.date ?? "") && ["remove", "swap", "add"].includes(body.op ?? "")) {
    const wish = typeof body.wish === "string" ? body.wish.trim().slice(0, 80) : undefined;
    const r = await withCosts(db, "trip_edit", () => editStop(token, trip, { index, date: body.date!, op: body.op!, stop: Number.isInteger(body.stop) ? body.stop : undefined, wish, near: Number.isFinite(body.hotel?.lat) && Number.isFinite(body.hotel?.lng) ? { lat: body.hotel!.lat!, lng: body.hotel!.lng! } : null })).catch((error) => {
      console.error(error);
      return null;
    });
    if (!r) return Response.json({ notice: "Couldn't change that just now. Try again." }, { status: 502 });
    if (r.days !== trip.days) await save({ days: r.days });
    return Response.json(r);
  }

  // The chat inside the trip, like Mindtrip: what they ask changes the plan.
  if (body.action === "chat" && typeof body.message === "string" && body.message.trim()) {
    const r = await withCosts(db, "trip_chat", () => tripChat(token, trip, body.message!.trim())).catch((error) => {
      console.error(error);
      return null;
    });
    if (!r) return Response.json({ reply: "Couldn't change the trip just now. Try again in a minute." }, { status: 502 });
    await save({ title: r.trip.title, cities: r.trip.cities, stays: r.trip.stays, transport: r.trip.transport, days: r.trip.days });
    return Response.json(r);
  }

  if (body.action === "transport") {
    const transport = await withCosts(db, "trip_transport", () => estimateTransport(trip, cityById(body.home ?? null))).catch((error) => {
      console.error(error);
      return null;
    });
    if (!transport) return Response.json({ error: "Couldn't work out the travel just now. Try again." }, { status: 502 });
    await save({ transport });
    return Response.json({ transport });
  }

  if (body.action === "stays") {
    const currency = trip.home_currency ?? cityById(body.home ?? null)?.currency ?? "USD";
    const { floor, currency: cur } = stayRange(currency);
    const asked = parseRange(body.budget, cur);
    if (!asked) return Response.json({ error: "Bad request" }, { status: 400 });
    const min = Math.max(floor, Math.round(asked.min));
    const max = Math.max(min, Math.round(asked.max));
    const budget = `${min}-${max}`;
    // Only the places the phone doesn't already have stays for (it keeps
    // them an hour; audit, 2 Dec 2026: every visit to this step, or a change
    // of one place's area, searched every place again, about ₹3 each).
    const only = Array.isArray(body.only) ? new Set(body.only.filter((n) => Number.isInteger(n))) : null;
    const found = await withCosts(db, "trip_stays", () => Promise.all(trip.cities.map((c, i) => (only && !only.has(i) ? null : findStays(c, { min, max, currency: cur }, trip.who).catch(() => [] as Stay[])))));
    // A stay already chosen stays chosen while it's still among those found.
    const stays = Object.fromEntries(
      trip.cities.map((_, i) => {
        const list = found[i];
        const was = trip.stays?.[String(i)] ?? null;
        if (!list) return [String(i), was ?? { shown: [], chosen: null }];
        return [String(i), { shown: list.map((s) => s.placeId), chosen: was?.chosen && list.some((s) => s.placeId === was.chosen) ? was.chosen : null }];
      }),
    );
    await save({ hotel_budget: budget, stays });
    return Response.json({ stays: found, budget });
  }

  // Where in a city or region they'll stay: one of the areas suggested with
  // the route, or their own words. Its hotels are found again after, and its
  // day plans are made again from there (audit, 27 Nov 2026: days planned
  // from Panjim stayed after moving to North Goa; founder's yes, 29 Nov 2026).
  if (body.action === "base" && city) {
    const base = typeof body.base === "string" && body.base.trim() ? body.base.trim().slice(0, 40) : null;
    const cities = trip.cities.map((c, i) => (i === index ? { ...c, base } : c));
    const stays = { ...trip.stays };
    delete stays[String(index)];
    const days = { ...(trip.days ?? {}) };
    delete days[String(index)];
    await save({ cities, stays, days });
    return Response.json({ trip: { ...trip, cities, stays, days } });
  }

  if (body.action === "choose" && city) {
    const current = trip.stays[String(index)] ?? { shown: [], chosen: null };
    const chosen = body.placeId && current.shown.includes(body.placeId) ? body.placeId : null;
    await save({ stays: { ...trip.stays, [String(index)]: { ...current, chosen } } });
    return Response.json({ ok: true });
  }

  if (body.action === "days" && city) {
    const fromDay = Math.max(0, Math.min(city.nights - 1, Math.round(Number(body.fromDay) || 0)));
    const hotel = Number.isFinite(body.hotel?.lat) && Number.isFinite(body.hotel?.lng) ? { lat: body.hotel!.lat!, lng: body.hotel!.lng! } : null;
    const result = await withCosts(db, "trip_days", () => planCityDays({ token, trip, index, fromDay, hotel })).catch((error) => {
      // A Google hiccup says so instead of breaking the card (audit, 24 Nov 2026).
      console.error(error);
      return null;
    });
    if (!result) return Response.json({ itinerary: null, notice: "Couldn't reach Google Maps just now. Try again in a minute." }, { status: 502 });
    // Kept on the trip, so it shows when they open the trip again.
    if (result.itinerary) {
      const kept: SavedDay[] = result.itinerary.days.map(savedDay);
      const before = (trip.days ?? {})[String(index)] ?? [];
      await save({ days: { ...(trip.days ?? {}), [String(index)]: [...before.filter((d) => !kept.some((k) => k.date === d.date)), ...kept] } });
    }
    return Response.json(result);
  }

  return Response.json({ error: "Bad request" }, { status: 400 });
}
