import { cityById } from "@/lib/server/cities";
import { askIs, limitNoticeHere, overBudget, withCosts } from "@/lib/server/costs";
import { servesLabels } from "@/lib/server/intents";
import { loadTaste, userDb, userIdFor } from "@/lib/server/taste";
import { areasFor, routeFor, type TripAsk } from "@/lib/server/trip-plan";
import { stayRange } from "@/lib/stay-budget";

export const maxDuration = 60;

// The start of a trip (founder, 1 Dec 2026): "areas" for where to stay in a
// place, then "create" plans the route with Venice and saves the trip.
type Body = {
  action?: "areas" | "create";
  place?: string;
  country?: string;
  area?: string | null;
  areas?: string[]; // the areas they ticked, one or several
  start?: string | null;
  nights?: number;
  adults?: number;
  kids?: number;
  with?: "partner" | "friends" | "family" | null;
  budget?: { per?: "night" | "trip"; min?: number; max?: number };
  into?: string[]; // what they're into on this trip
  home?: string | null; // their city id, for the currency and their taste's words
};

const text = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const db = token ? userDb(token) : null;
  const userId = token && db ? await userIdFor(db, token) : null;
  if (!db || !userId) return Response.json({ error: "Not signed in" }, { status: 401 });
  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const place = text(body.place, 60);
  const country = text(body.country, 40);
  if (!place) return Response.json({ error: "Bad request" }, { status: 400 });
  if (await overBudget(db)) return Response.json({ error: await limitNoticeHere("ask") }, { status: 429 });
  const home = cityById(body.home ?? null);

  if (body.action === "areas") {
    const areas = await withCosts(db, "trip_areas", () => (askIs({ key: [place, country], label: "where to stay" }), areasFor(place, country))).catch((error) => {
      console.error(error);
      return [];
    });
    return Response.json({ areas });
  }

  if (body.action !== "create") return Response.json({ error: "Bad request" }, { status: 400 });
  const nights = Math.max(1, Math.min(30, Math.round(Number(body.nights) || 4)));
  const adults = Math.max(1, Math.min(20, Math.round(Number(body.adults) || 1)));
  const kids = Math.max(0, Math.min(20, Math.round(Number(body.kids) || 0)));
  const who = kids > 0 ? "kids" : adults === 1 ? "solo" : body.with === "friends" ? "friends" : body.with === "family" ? "family" : "partner";
  const start = /^\d{4}-\d{2}-\d{2}$/.test(body.start ?? "") ? body.start! : null;
  // A night's budget for the hotels, from either way they gave it: a
  // whole-trip budget per person puts about 40% towards the stay.
  const currency = home?.currency ?? "INR";
  const { floor } = stayRange(currency);
  const per = body.budget?.per === "trip" ? "trip" : "night";
  const lo = Math.max(0, Math.round(Number(body.budget?.min) || 0));
  const hi = Math.max(lo, Math.round(Number(body.budget?.max) || 0));
  const nightly = (v: number) => (per === "trip" ? Math.round((v * (adults + kids) * 0.4) / nights) : v);
  const min = Math.max(floor, nightly(lo));
  const max = Math.max(min, nightly(hi));
  const money = (v: number) => new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 }).format(v);
  const taste = await loadTaste(db);
  const label = home ? servesLabels(taste, home) : () => null;
  const likes = [...taste.answers.interests.map((id) => label(`interest_${id}`)), ...taste.yes.filter((y) => y.startsWith("cuisine_")).map((y) => label(y))].filter(Boolean).slice(0, 8).join(", ");
  const ask: TripAsk = {
    place,
    country,
    ...((): { area: string | null; areas: string[] } => {
      const ticked = (Array.isArray(body.areas) ? body.areas : []).map((a) => text(a, 40)).filter(Boolean).slice(0, 6);
      if (ticked.length > 1) return { area: null, areas: ticked };
      return { area: ticked[0] ?? (text(body.area, 40) || null), areas: [] };
    })(),
    start,
    nights,
    who,
    people: adults + kids,
    budget: per === "trip" ? `${money(lo)}–${money(hi)} per person for the whole trip` : `${money(lo)}–${money(hi)} a night`,
    likes,
    into: (Array.isArray(body.into) ? body.into : []).filter((x) => typeof x === "string").slice(0, 8).map((x) => x.slice(0, 30)),
  };
  const route = await withCosts(db, "trip_route", () => (askIs({ key: [place, nights, start], label: "trip route" }), routeFor(ask))).catch((error) => {
    console.error(error);
    return null;
  });
  if (!route?.cities.length) return Response.json({ error: "Couldn't plan the route just now. Try again in a minute." }, { status: 502 });
  const { data, error } = await db
    .from("trips")
    .insert({ user_id: userId, ...route, home_currency: currency, hotel_budget: `${min}-${max}`, transport: null, stays: {}, days: {}, updated_at: new Date().toISOString() })
    .select("id")
    .single();
  if (error || !data) {
    console.error("trip", error?.message);
    return Response.json({ error: "Couldn't save the trip just now. Try again." }, { status: 500 });
  }
  return Response.json({ id: data.id });
}
