import { carriesLink, trustedEventLink } from "@/lib/event-links";
// What code checks in Ask Feta's answers (app/api/ask/route.ts): only the
// things the chat model kept getting wrong. Kept apart so the quality check
// (npm run eval) can test them without calling the model.

// Whether a reply ends by asking them something, so it needs answers to tap.
export function asksQuestion(reply: string) {
  const sentences = reply.trim().split(/(?<=[.!?])\s+/);
  return /\?["”')]*\s*$/.test(sentences[sentences.length - 1] ?? "");
}

export const MEALS = ["breakfast", "brunch", "lunch", "dinner"] as const;
export type Meal = (typeof MEALS)[number];
type FoodSearch = { category?: string; note?: string; meal?: string | null; time?: string | null; tweaks?: string[] };

// A date night includes dinner unless they said otherwise (tester, 23 Nov
// 2026: "Both. Saturday. He eats meat and loves craft beer, I'm veg" got two
// breweries and a comedy club). The model is asked for a dinner search; when
// it sends a date's evening without one, its food search is the dinner, or
// a dinner search joins its plan when there is room. talk: what they said
// in this chat, latest last.
export function withDinner<T extends FoodSearch>(searches: T[], talk: string[]): (T & FoodSearch)[] {
  const recent = talk.slice(-4).join(" \n ");
  const date = /\b(date|date night|anniversary|romantic|valentine)\b/i.test(recent);
  const otherwise = /\b(already (ate|eaten|had dinner)|after dinner|had dinner|eaten already|(just|only) (drinks|a drink|dessert|coffee)|no dinner|skip dinner|not hungry)\b/i.test(recent);
  if (!date || otherwise || !searches.length) return searches;
  if (searches.some((s) => s.category !== "experiences" && MEALS.includes(s.meal as Meal))) return searches;
  const food = searches.find((s) => s.category !== "experiences");
  if (food) return searches.map((s) => (s === food ? { ...s, meal: "dinner" } : s));
  return searches.length < 2 ? [{ ...searches[0], category: "food_drinks", meal: "dinner", note: "romantic", time: null, tweaks: [] }, ...searches] : searches;
}

// The words of a chat reply only (founder, 25 Nov 2026: a reply showed
// `<invoke name="x"></invoke>` four times). The model now and then writes
// tool-call markup into its words instead of filling "search"; any tag is
// dropped, and the blank lines it leaves are closed up.
export function plainReply(text: string): string {
  return text
    .replace(/<([a-z][\w:-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/?[a-z][\w:-]*\b[^>]*\/?>/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// How many days a message asks for ("3 days in Porto", "a week in Japan",
// "two nights in Goa", "a weekend away"), or 0 when it names none. Code's
// own reading of their words, for trips the model talks about without
// making (founder's Opus trial, 25 Nov 2026).
const WORD_NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, few: 3 };
export function tripDays(message: string): number {
  const text = message.toLowerCase();
  if (/\b(long )?weekend (away|trip|getaway)\b|\bweekend in\b/.test(text)) return 2;
  let most = 0;
  for (const m of text.matchAll(/\b(\d{1,2}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|couple|few)(?: of)?[ -](days?|nights?|weeks?)\b/g)) {
    const n = /\d/.test(m[1]) ? Number(m[1]) : WORD_NUMBERS[m[1]];
    most = Math.max(most, m[2].startsWith("week") ? n * 7 : n);
  }
  return most;
}

// Home's picks as Ask Feta gets them (ask-client.ts onScreen): checked, at
// most 4 of each, refs "eat1"–"eat4" and "do1"–"do4" only. Where a pick is
// (lat, lng) is used only to search near it, never told to the chat model,
// and nothing else from Google comes with it (audit, 27 Nov 2026: price level
// and km apart reached Venice; founder's yes, 29 Nov 2026).
export type HomePick = { ref: string; placeId: string; kind: string; serves: string[]; fetaPick: boolean; lat?: number; lng?: number };
export function homePicks(raw: unknown): HomePick[] {
  if (!Array.isArray(raw)) return [];
  const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : undefined);
  return raw
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && /^(eat|do)[1-4]$/.test(String((p as { ref?: unknown }).ref)) && typeof (p as { placeId?: unknown }).placeId === "string")
    .slice(0, 8)
    .map((p) => ({
      ref: String(p.ref),
      placeId: String(p.placeId).slice(0, 300),
      kind: ["EAT", "DRINK", "DO", "EVENT"].includes(String(p.kind)) ? String(p.kind) : "EAT",
      serves: (Array.isArray(p.serves) ? p.serves : []).filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 60)).slice(0, 6),
      fetaPick: p.fetaPick === true,
      lat: num(p.lat),
      lng: num(p.lng),
    }));
}


// A web page Ask Feta may link to as where it found something (founder,
// 24 Dec 2026: web search on for Ask): a plain web address only (https, or
// http), with a real site name, no sign-in details, no address of the
// phone or a private network, and no other web address carried inside it
// the way redirects do (carriesLink, as share pages check).
export function safeWebLink(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 500) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && !["80", "443"].includes(u.port))) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(host)) return null;
  if (carriesLink(u.href)) return null;
  return u.href;
}

// The sources shown under a chat reply: only pages the model says it used
// that its web search really read (never a link it made up), safe ones on a
// site Feta trusts (her guides, the known ticket and listing sites,
// Instagram; `trustedEventLink`, as share pages; founder, 24 Dec
// 2026: "trusted sites only"), or a booking or travel site (`travelSite`), at most 4, each with the site's name.
// Booking and travel sites Ask Feta may also link to as where it found a
// price or a date (founder, 24 Dec 2026: "add booking sites and travel
// sites"): restaurant booking, stays, flights, trains and buses, tours.
// Exact sites only, as `trustedEventLink` (a "www.", "m." or "in." in front
// is fine); Google only for Google Flights and Hotels pages.
const TRAVEL_SITES = new Set([
  // restaurant booking
  "opentable.com", "opentable.co.uk", "resy.com", "sevenrooms.com", "exploretock.com", "thefork.com", "quandoo.com", "chope.co", "tablecheck.com", "eazydiner.com",
  // stays
  "booking.com", "agoda.com", "expedia.com", "expedia.co.in", "expedia.co.uk", "hotels.com", "airbnb.com", "airbnb.co.in", "airbnb.co.uk", "vrbo.com", "hostelworld.com", "trivago.com", "trivago.in", "tripadvisor.com", "tripadvisor.in", "tripadvisor.co.uk",
  // flights, trains and buses
  "skyscanner.com", "skyscanner.net", "skyscanner.co.in", "kayak.com", "kayak.co.in", "kayak.co.uk", "momondo.com", "makemytrip.com", "goibibo.com", "cleartrip.com", "ixigo.com", "yatra.com", "easemytrip.com", "irctc.co.in", "redbus.in", "trainline.com", "omio.com", "12go.asia", "rome2rio.com", "flixbus.com",
  // tours and activities
  "getyourguide.com", "viator.com", "headout.com", "thrillophilia.com", "tiqets.com",
]);
export function travelSite(url: string): boolean {
  if (!/^https:\/\//.test(url) || carriesLink(url)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.replace(/\.$/, "").replace(/^(www|m|in)\./, "");
  if (host === "google.com" || host === "google.co.in") return /^\/travel\/(flights|hotels)(\/|$)/.test(u.pathname);
  return TRAVEL_SITES.has(host);
}

export function webSources(cited: unknown, read: { url: string; title?: string }[]): { url: string; site: string }[] {
  const key = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/[/#?]+$/, "").toLowerCase();
  const pages = new Map(read.map((r) => [key(r.url), r.url]));
  const out: { url: string; site: string }[] = [];
  for (const c of Array.isArray(cited) ? cited : []) {
    const page = typeof c === "string" ? pages.get(key(c)) : undefined;
    const url = page ? safeWebLink(page) : null;
    if (!url || !(trustedEventLink(url) || travelSite(url)) || out.some((o) => o.url === url)) continue;
    out.push({ url, site: new URL(url).hostname.replace(/^www\./, "") });
    if (out.length === 4) break;
  }
  return out;
}

// A chat search in a place they're travelling to reaches across that place,
// up to a day trip out (80 km), not their everyday distance at home (tester,
// 24 Dec 2026: "beginner ski lessons in Gulmarg" on a Kashmir trip found
// nothing, "more than 15 km away"), food and things to do alike (founder,
// 24 Dec 2026: wider everywhere, Feta's own cities too); nearest still
// comes first.
type Where = { source: string; city: { id: string } };
export function tripWide(origin: Where, homeCityId: string | null | undefined): boolean {
  return origin.source === "city" && origin.city.id !== homeCityId;
}

// A reply that used the web stays short (founder, 24 Dec 2026: answers with
// web results read long): its first 4 sentences, the figure and where it's
// from first, as the brief asks. A sentence ends at . ! or ? before a
// capital, so "Rs. 500" or "approx. 2" isn't cut.
export function shortWebReply(reply: string, max = 4): string {
  const sentences = reply.trim().split(/(?<=[.!?])\s+(?=[A-Z"“‘(])/);
  return sentences.length <= max ? reply.trim() : sentences.slice(0, max).join(" ").trim();
}

// A reply written before its search came back can't say the places are
// coming when none were found (tester, 24 Dec 2026: "They'll show just
// below" above "The places that fit you are more than 15 km away"): any
// sentence that says so is dropped, and the reason shows in its place.
export function withoutPromise(reply: string): string {
  const sentences = reply.trim().split(/(?<=[.!?])\s+/);
  const promise = /\b(below|underneath|show(s|ing)? (up|you|here|them)|(will|'ll) (show|appear|pop up|come up)|here (are|is) (a few|some|three|two|the)|take a look|have a look|check (them|these) out)\b/i;
  return sentences.filter((x) => !promise.test(x)).join(" ").trim();
}

// Options belong only to the reply that asks the question they answer
// (tester, 24 Dec 2026: "Yes, find one / No, thanks" stayed under every
// later reply, as the model copied them from its earlier replies): a reply
// that asks nothing has none, and a reply never offers again the same
// options the person has just answered from.
export function freshOptions(options: string[], reply: string, before: string[], message: string): string[] {
  if (!asksQuestion(reply)) return [];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.some((y) => y.toLowerCase() === x.toLowerCase()));
  const answered = before.some((o) => o.toLowerCase() === message.trim().toLowerCase());
  return answered && same(options, before) ? [] : options;
}

// Web search for a chat reply: always for a question about a price, a fare,
// a package, a menu, tickets or dates, else the model decides ("auto").
// Live test, 24 Dec 2026: on "auto", "What is the cost per person for the
// tasting menu at Thevar?" wasn't looked up, and the answer was "I couldn't
// confirm"; the package and flight questions were.
export function webSearchFor(message: string): "on" | "auto" {
  return /\b(price[sd]?|pricing|cost[s]?|how much|fares?|flights?|tickets?|packages?|menus?|rates?|fees?|entry|book(ing)?|open(ing)? (dates?|hours|times)|timings?|schedule|when (is|does|do|are)|what dates?|₹|rs\.?|inr|usd|\$|€|£)\b|[₹$€£]/i.test(message) ? "on" : "auto";
}
