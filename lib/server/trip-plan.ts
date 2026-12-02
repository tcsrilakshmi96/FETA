import "server-only";

import { FAKE } from "@/lib/server/fake-places";
import { cleanRoute, type RouteIn } from "@/lib/server/trip";
import { veniceJson } from "@/lib/server/venice";

// Plan a trip (founder, 1 Dec 2026: "i want to use venice for this trip
// search"): Venice suggests where to stay in a place and plans the route, in
// Feta's own words. Venice never receives Google content; hotels and the
// places on each day come from Google, separately.

export type Area = { name: string; why: string };

// The famous areas to stay in a place ("Goa" → North Goa, South Goa,
// Panjim), best first, for the dropdown after "Where to?". About ₹2.
export async function areasFor(place: string, country: string): Promise<Area[]> {
  // Test mode spends nothing: made-up areas.
  if (FAKE) return [{ name: `North ${place}`, why: "cafés, markets and nightlife" }, { name: `South ${place}`, why: "quiet beaches" }, { name: `Old ${place}`, why: "old town and food" }];
  const reply = await veniceJson<{ areas?: Partial<Area>[] }>(
    [
      {
        role: "system",
        content:
          'You help travellers choose where to stay. Reply with only JSON: {"areas": [{"name": the area as locals and maps call it, "why": under 8 words on what it\'s like, e.g. "cafés, markets and nightlife"}]}. 3 to 5 areas, the most popular first. For a country or a large region, give its best places to base yourself (cities or regions); for a small town, its 2 or 3 parts, or [] if it has none worth choosing.',
      },
      { role: "user", content: `Where to stay in ${place}${country ? `, ${country}` : ""}?` },
    ],
    600,
  );
  return (reply.areas ?? [])
    .filter((a) => typeof a.name === "string" && a.name.trim())
    .slice(0, 5)
    .map((a) => ({ name: String(a.name).trim().slice(0, 40), why: String(a.why ?? "").trim().slice(0, 60) }));
}

export type TripAsk = {
  place: string;
  country: string;
  area: string | null; // where they'd like to stay, if they chose one area
  areas: string[]; // two or more areas they ticked: those are the stops
  start: string | null; // YYYY-MM-DD, or null when flexible
  nights: number;
  who: "solo" | "partner" | "friends" | "family" | "kids";
  people: number;
  budget: string; // in their words, e.g. "₹2,000–₹6,000 a night"
  likes: string; // what Feta knows they like, in Feta's words
  into: string[]; // what they're into on this trip ("Beaches", "Food and cafés")
};

// The route: the places to stay, in order, with nights adding up to the
// trip, a two-line story each and the areas to stay in. About ₹2–4.
export async function routeFor(ask: TripAsk) {
  if (FAKE) {
    if (ask.areas.length > 1) return cleanRoute({ title: ask.place, start: ask.start, who: ask.who, cities: ask.areas.map((a, i) => ({ name: a, country: ask.country, nights: i === ask.areas.length - 1 ? ask.nights - Math.floor(ask.nights / ask.areas.length) * (ask.areas.length - 1) : Math.floor(ask.nights / ask.areas.length), story: "Made-up stop for testing.", focus: "beaches and cafés", areas: [] })) });
    if (ask.area) return cleanRoute({ title: ask.place, start: ask.start, who: ask.who, cities: [{ name: ask.place, country: ask.country, nights: ask.nights, story: "Made-up stop for testing.", focus: ask.into.join(", ").toLowerCase() || "beaches and cafés", areas: [], base: ask.area }] });
    const first = Math.ceil(ask.nights / 2);
    return cleanRoute({ title: ask.place, start: ask.start, who: ask.who, cities: [{ name: ask.place, country: ask.country, nights: first, story: "Made-up stop for testing.", focus: "beaches and cafés", areas: [], base: ask.area }, ...(ask.nights > 1 ? [{ name: "Gokarna", country: ask.country, nights: ask.nights - first, story: "Made-up second stop.", focus: "quiet beaches", areas: [] }] : [])] });
  }
  const reply = await veniceJson<RouteIn>(
    [
      {
        role: "system",
        content: `You plan trips for Feta, a going-out app. Reply with only JSON:
{"title": the place, e.g. "Goa" or "Japan", "cities": [{"name", "country", "nights": a number, "story": two short sentences, 30 words at most, on why it's worth it for them, tied to what they like and the season (never invent who they're with or a taste they didn't give), "focus": 3 to 6 words, "areas": where to stay there when it matters, 2 to 4 [{"name", "why": under 8 words}], best fit first, else [] for a small town}]}
Rules: the nights add up to exactly ${ask.nights}.${ask.areas.length > 1 ? ` They chose these places to stay: ${ask.areas.join(", ")}. Plan exactly these as the stops, one each, named as given, in the most sensible travel order, with the nights split by what each deserves (at least 1 each).` : ""}${ask.area ? ` They chose to stay in ${ask.area}: plan exactly one stop for all ${ask.nights} nights, the town or city ${ask.area} is in or ${ask.area} itself if it is a town (day trips from it are fine in the story).` : ""} A city or a small region is one stop unless it clearly splits (Goa → North Goa and South Goa for 4 nights or more). A country or a big region gets a sensible route of 2 to 5 stops in travel order. Never choose a destination they didn't name.`,
      },
      {
        role: "user",
        content: `Plan ${ask.nights} nights in ${ask.place}${ask.country ? `, ${ask.country}` : ""}${ask.start ? ` from ${ask.start}` : " (dates flexible)"}, for ${ask.people} ${ask.people === 1 ? "person" : "people"} (${ask.who}).${ask.area ? ` They'd like to stay in ${ask.area}.` : ""} Budget: ${ask.budget}.${ask.into.length ? ` On this trip they're into: ${ask.into.join(", ")}; the route, the stories and each stop's "focus" follow that.` : ""}${ask.likes ? ` They like: ${ask.likes}.` : ""}`,
      },
    ],
    2000,
  );
  const route = cleanRoute({ ...reply, start: ask.start, who: ask.who });
  // One area chosen is one stop there, for every night (founder, 2 Dec 2026:
  // "i had chosen 1 area, but it has suggested 2 areas").
  if (ask.area && route.cities.length > 1) {
    const words = placeWords(ask.area);
    const keep = route.cities.find((c) => placeWords(c.name).some((w) => words.includes(w))) ?? route.cities[0];
    route.cities = [{ ...keep, nights: ask.nights }];
  }
  // Several areas ticked are exactly the stops: any other stop is dropped and
  // a missing one added, the nights still adding up (founder, 2 Dec 2026).
  if (ask.areas.length > 1) {
    // Each stop serves one ticked area: its own name first, then shared
    // place words ("North Goa" and "South Goa" both read as "goa", so the
    // same stop must never stand for both).
    const used = new Set<(typeof route.cities)[number]>();
    const claim = (c: (typeof route.cities)[number] | undefined) => (c && used.add(c), c);
    const exact = ask.areas.map((a) => claim(route.cities.find((c) => !used.has(c) && c.name.trim().toLowerCase() === a.trim().toLowerCase())));
    const kept = ask.areas.map((a, i) => exact[i] ?? claim(route.cities.find((c) => !used.has(c) && placeWords(c.name).some((w) => placeWords(a).includes(w)))) ?? { ...cleanRoute({ cities: [{ name: a, country: ask.country, nights: 1, story: "", focus: "" }] }).cities[0] });
    const order = route.cities.map((c) => kept.indexOf(c)).filter((i) => i >= 0);
    const ordered = [...order.map((i) => kept[i]), ...kept.filter((_, i) => !order.includes(i))];
    const total = ordered.reduce((n, c) => n + c.nights, 0);
    let left = ask.nights;
    route.cities = ordered.map((c, i) => {
      const n = i === ordered.length - 1 ? Math.max(1, left) : Math.max(1, Math.round((c.nights / Math.max(1, total)) * ask.nights));
      left -= n;
      return { ...c, nights: n };
    });
  }
  // What they're into steers each day's things to do.
  if (ask.into.length) route.cities = route.cities.map((c) => ({ ...c, focus: c.focus || ask.into.join(", ").toLowerCase().slice(0, 80) }));
  // A story ends at a full sentence, never cut off mid-word (Goa, 2 Dec 2026).
  route.cities = route.cities.map((c) => ({ ...c, story: wholeSentences(c.story, 220) }));
  // The area they chose is where they stay, in the stop it belongs to: by
  // the names in it ("Calangute & Baga" is in the stop with Baga), or the
  // only stop there is.
  if (ask.area && route.cities.length) {
    const words = placeWords(ask.area);
    const at = route.cities.length === 1 ? 0 : route.cities.findIndex((c) => [c.name, ...(c.areas ?? []).map((a) => a.name)].some((n) => placeWords(n).some((w) => words.includes(w))));
    if (at >= 0 && placeWords(route.cities[at].name).join(" ") !== words.join(" ")) route.cities[at] = { ...route.cities[at], base: ask.area };
  }
  return route;
}

// The words that name places ("Calangute & Baga" → calangute, baga).
function placeWords(name: string) {
  return name
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length > 2 && !["and", "the", "north", "south", "east", "west", "old", "new", "beach", "city"].includes(w));
}

// Up to n characters, ending at the last full sentence.
export function wholeSentences(text: string, n: number) {
  if (text.length <= n) return text;
  const cut = text.slice(0, n);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 40 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}
