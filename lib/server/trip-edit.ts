import "server-only";

import { runPicks } from "@/lib/server/engine";
import { FAKE } from "@/lib/server/fake-places";
import { placeLocation } from "@/lib/server/places";
import type { Pick } from "@/lib/server/picks";
import { cityPoint, cleanRoute, tripTitle, type SavedDay, type Trip } from "@/lib/server/trip";
import { veniceJson } from "@/lib/server/venice";

// Changing a planned trip right where it is (founder, 1 Dec 2026, from her
// approved mock-up): a stop swapped, removed or added on a day, and a chat
// inside the trip, like Mindtrip, that changes the plan on screen. Places
// come from Feta's own search (Google), never from Venice; Venice only reads
// what they ask and says what to change, and never receives Google content
// (it sees the plan as slots: "Sat 12: breakfast, morning, lunch…").

type Day = SavedDay;
const minutes = (t: string) => {
  const m = /(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(t);
  if (!m) return 12 * 60;
  let h = Number(m[1]) % 12;
  if (/pm/i.test(m[3] ?? "") || (!m[3] && Number(m[1]) >= 12)) h += 12;
  if (!m[3] && Number(m[1]) === 12) h = 12;
  return h * 60 + Number(m[2]);
};
const clock = (min: number) => {
  const h = Math.floor(min / 60) % 24;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(min % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

// What to look for in a slot, in plain words for the search.
function slotWords(slot: string, focus: string) {
  const s = slot.toLowerCase();
  if (s.includes("breakfast")) return { category: "food_drinks" as const, note: "breakfast" };
  if (s.includes("lunch")) return { category: "food_drinks" as const, note: "restaurant for lunch" };
  if (s.includes("after dinner")) return { category: "food_drinks" as const, note: "dessert or drinks" };
  if (s.includes("dinner")) return { category: "food_drinks" as const, note: "restaurant for dinner" };
  return { category: "experiences" as const, note: focus || "things to see" };
}

// One place for a slot on a day, near a point, open then, not on the trip
// already: Feta's own search, with what they asked for when they said it.
async function findFor(token: string, trip: Trip, index: number, near: { lat: number; lng: number }, day: string, start: number, slot: string, wish?: string): Promise<Pick | null> {
  const c = trip.cities[index];
  const at = await cityPoint(c);
  if (!at) return null;
  const base = slotWords(slot, c.focus);
  // A wish about food ("vegetarian", "seafood") searches food; else the slot's kind.
  const category = wish && /\b(eat|food|dinner|lunch|breakfast|restaurant|cafe|café|veg|vegetarian|vegan|seafood|drinks?|bar|coffee|dessert)\b/i.test(wish) ? "food_drinks" : base.category;
  const note = wish ? `${wish}${category === "food_drinks" && !/\b(breakfast|lunch|dinner)\b/i.test(wish) ? ` ${base.note}` : ""}` : base.note;
  const inTrip = new Set(Object.values(trip.days ?? {}).flatMap((ds) => ds.flatMap((d) => d.stops.map((s) => s.placeId))));
  const res = await runPicks(token, {
    category,
    when: "weekend",
    origin: { lat: near.lat, lng: near.lng, label: `Near ${c.base ?? c.name}`, source: "city", city: at.city },
    note: note.slice(0, 120),
    only: "asked",
    searches: 1,
    at: { day, start, minutes: 75 },
  });
  const body = (await res.json().catch(() => ({}))) as { picks?: Pick[]; spares?: Pick[] };
  return [...(body.picks ?? []), ...(body.spares ?? [])].find((p) => !p.event && !inTrip.has(p.placeId)) ?? null;
}

export type StopEdit = { index: number; date: string; op: "remove" | "swap" | "add"; stop?: number; wish?: string; near?: { lat: number; lng: number } | null };

// Swap, remove or add one stop on a day; the day is kept on the trip.
export async function editStop(token: string, trip: Trip, e: StopEdit): Promise<{ days: Trip["days"]; pick?: Pick; notice?: string }> {
  const list: Day[] = [...((trip.days ?? {})[String(e.index)] ?? [])];
  const at = list.findIndex((d) => d.date === e.date);
  if (at < 0) return { days: trip.days, notice: "That day isn't planned yet." };
  const day = { ...list[at], stops: [...list[at].stops] };
  const save = (d: Day) => {
    list[at] = d;
    return { ...(trip.days ?? {}), [String(e.index)]: list };
  };
  if (e.op === "remove") {
    if (e.stop === undefined || !day.stops[e.stop]) return { days: trip.days };
    day.stops.splice(e.stop, 1);
    return { days: save(day) };
  }
  // Near the stop being swapped, else the last stop of the day, else the stay or the place.
  const ref = e.op === "swap" && e.stop !== undefined ? day.stops[e.stop] : day.stops[day.stops.length - 1];
  const chosen = trip.stays?.[String(e.index)]?.chosen;
  const near = e.near ?? (ref ? await placeLocation(ref.placeId).catch(() => null) : null) ?? (chosen ? await placeLocation(chosen).catch(() => null) : null) ?? (await cityPoint(trip.cities[e.index]));
  if (!near) return { days: trip.days, notice: "Couldn't find where that is just now." };
  if (e.op === "swap") {
    const old = e.stop !== undefined ? day.stops[e.stop] : undefined;
    if (!old) return { days: trip.days };
    const pick = await findFor(token, trip, e.index, near, e.date, minutes(old.time), old.slot, e.wish);
    if (!pick) return { days: trip.days, notice: `Nothing else open for ${old.slot.toLowerCase()} near there${e.wish ? ` that fits "${e.wish}"` : ""}.` };
    day.stops[e.stop!] = { time: old.time, slot: old.slot, placeId: pick.placeId, kind: pick.kind, ...(pick.because ? { because: pick.because.slice(0, 140) } : {}) };
    return { days: save(day), pick };
  }
  // Add: after the last stop (or the evening), for what they typed.
  const last = day.stops[day.stops.length - 1];
  const start = Math.min(22 * 60, last ? minutes(last.time) + 105 : 18 * 60);
  const slot = start >= 21 * 60 ? "After dinner" : start >= 18 * 60 ? "Evening" : start >= 15 * 60 ? "Afternoon" : "Morning";
  const pick = await findFor(token, trip, e.index, near, e.date, start, slot, e.wish || undefined);
  if (!pick) return { days: trip.days, notice: `Nothing open near there${e.wish ? ` for "${e.wish}"` : ""} that day.` };
  day.stops.push({ time: clock(start), slot: e.wish ? e.wish.slice(0, 30) : slot, placeId: pick.placeId, kind: pick.kind, ...(pick.because ? { because: pick.because.slice(0, 140) } : {}) });
  delete day.why;
  return { days: save(day), pick };
}

type Op =
  | { op: "nights"; city: string; nights: number }
  | { op: "add_city"; name: string; country?: string; nights: number; after?: string }
  | { op: "remove_city"; city: string }
  | { op: "area"; city: string; area: string }
  | { op: "swap"; date: string; slot: string; wish?: string }
  | { op: "remove_stop"; date: string; slot: string }
  | { op: "add_stop"; date: string; wish: string };

// The chat inside a trip: Venice reads the request against the plan (in
// slots, never place names) and says what to change; Feta makes the change.
// About ₹2 a message, plus Feta's search for each stop it finds.
export async function tripChat(token: string, trip: Trip, message: string): Promise<{ reply: string; trip: Trip; found: Pick[] }> {
  const plan = trip.cities
    .map((c, i) => {
      const days = ((trip.days ?? {})[String(i)] ?? []).map((d) => `${d.date} (${d.label}): ${d.stops.map((s) => `${s.time} ${s.slot.toLowerCase()}`).join(", ")}`);
      return `${i + 1}. ${c.name}, ${c.nights} nights${c.base ? `, staying in ${c.base}` : ""}${days.length ? `\n   Days: ${days.join(" | ")}` : ""}`;
    })
    .join("\n");
  // Test mode spends nothing: a vegetarian ask swaps the first planned dinner.
  const fakeDay = Object.values(trip.days ?? {}).flat()[0];
  const ask: { reply?: string; ops?: Op[] } = FAKE
    ? { reply: "Swapped it.", ops: /veg/i.test(message) && fakeDay ? [{ op: "swap", date: fakeDay.date, slot: fakeDay.stops.find((s) => /dinner/i.test(s.slot))?.slot ?? fakeDay.stops[0]?.slot ?? "", wish: "vegetarian" }] : [] }
    : await veniceJson<{ reply?: string; ops?: Op[] }>(
    [
      {
        role: "system",
        content: `You change a trip plan for Feta, a travel app, when the traveller asks. Reply with only JSON: {"reply": one or two short sentences saying what you changed (or asking one question if it's unclear), "ops": [changes]}.
Changes you can make: {"op":"nights","city","nights"} · {"op":"add_city","name","country","nights","after": a city on the route or ""} · {"op":"remove_city","city"} · {"op":"area","city","area": where to stay there} · {"op":"swap","date","slot","wish": what they want instead, in a few words} · {"op":"remove_stop","date","slot"} · {"op":"add_stop","date","wish"}.
Use the dates and slots exactly as in the plan. Never name a specific place: Feta finds the places. Don't promise prices. If nothing needs changing, "ops": [].`,
      },
      { role: "user", content: `The trip: ${trip.title}${trip.start_date ? ` from ${trip.start_date}` : ""}.\n${plan}\n\nThey ask: ${message.slice(0, 400)}` },
    ],
    900,
  );
  let next: Trip = { ...trip, cities: [...trip.cities], days: { ...(trip.days ?? {}) } };
  const found: Pick[] = [];
  const notes: string[] = [];
  const cityAt = (name: string) => next.cities.findIndex((c) => c.name.toLowerCase() === String(name ?? "").toLowerCase());
  let routeChanged = false;
  // The route and areas change first: a changed route plans its days again
  // anyway, so a stop found for a day before it (about ₹7 each) would be
  // thrown away, and named in the reply though it isn't on the trip.
  const ops = (ask.ops ?? []).slice(0, 6);
  const stopOp = (o: Op) => o.op === "swap" || o.op === "remove_stop" || o.op === "add_stop";
  for (const o of [...ops.filter((o) => !stopOp(o)), ...ops.filter(stopOp)]) {
    if (stopOp(o) && routeChanged) continue;
    if (o.op === "nights" && cityAt(o.city) >= 0) {
      next.cities[cityAt(o.city)] = { ...next.cities[cityAt(o.city)], nights: Math.max(1, Math.min(30, Math.round(Number(o.nights) || next.cities[cityAt(o.city)].nights))) };
      routeChanged = true;
    } else if (o.op === "add_city" && o.name) {
      const [c] = cleanRoute({ cities: [{ name: o.name, country: o.country ?? next.cities[0]?.country, nights: o.nights, story: "", focus: "" }] }).cities;
      const after = o.after ? cityAt(o.after) : -1;
      next.cities.splice(after >= 0 ? after + 1 : next.cities.length, 0, c);
      routeChanged = true;
    } else if (o.op === "remove_city" && cityAt(o.city) >= 0 && next.cities.length > 1) {
      next.cities.splice(cityAt(o.city), 1);
      routeChanged = true;
    } else if (o.op === "area" && cityAt(o.city) >= 0 && typeof o.area === "string" && o.area.trim()) {
      const i = cityAt(o.city);
      next.cities[i] = { ...next.cities[i], base: o.area.trim().slice(0, 40) };
      const stays = { ...next.stays };
      delete stays[String(i)];
      next.stays = stays;
      // Its days are planned again from the new area, as on the stays screen.
      const days = { ...(next.days ?? {}) };
      delete days[String(i)];
      next.days = days;
    } else if (o.op === "swap" || o.op === "remove_stop" || o.op === "add_stop") {
      const i = Object.entries(next.days ?? {}).find(([, ds]) => ds.some((d) => d.date === o.date))?.[0];
      if (i === undefined) continue;
      const day = (next.days ?? {})[i].find((d) => d.date === o.date)!;
      const stop = o.op === "add_stop" ? undefined : day.stops.findIndex((s) => s.slot.toLowerCase() === String(o.slot).toLowerCase());
      if (o.op !== "add_stop" && (stop === undefined || stop < 0)) continue;
      const r = await editStop(token, next, { index: Number(i), date: o.date, op: o.op === "swap" ? "swap" : o.op === "remove_stop" ? "remove" : "add", stop, wish: "wish" in o ? o.wish : undefined });
      next = { ...next, days: r.days };
      if (r.pick) found.push(r.pick);
      if (r.notice) notes.push(r.notice);
    }
  }
  // A changed route plans its stays, travel and days again, as editing it on the route screen does.
  if (routeChanged) next = { ...next, title: tripTitle(next.title, next.cities), transport: null, stays: {}, days: {} };
  const named = found.length ? ` ${found.map((p) => p.name).join(", ")}.` : "";
  return { reply: `${String(ask.reply ?? "Done.").slice(0, 300)}${named}${notes.length ? ` ${notes.join(" ")}` : ""}`.trim(), trip: next, found };
}
