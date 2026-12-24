// What Feta read from a sentence typed in Search (founder, 24 Dec 2026),
// shown as the "Feta read it as" pills: Where · What · When · Kind. Shared
// by the phone and the server, no AI here: the Gemini reader
// (lib/server/search-reader.ts) answers in this shape, cleaned by
// cleanReading, and readByRules is Feta's own reading for test mode and
// when the reader can't be reached.
import type { City } from "@/lib/cities";
import { originFromCity, type Origin } from "@/lib/origin";
import { guessSearch } from "@/lib/search";

export type ReadWhen = "tonight" | "weekend" | "week";
export type ReadKind = "events" | "places" | "both";
export type Reading = {
  where: string | null; // a city, region or country they named
  what: string; // a few words to search for; "" when wide
  when: ReadWhen;
  kind: ReadKind;
  food: boolean; // somewhere to eat or drink
  wide: boolean; // "cool things", "fun this weekend": their own interests decide
};

// One or two words skip the reader, as before: they're searched as typed.
export const isSentence = (typed: string) => typed.trim().split(/\s+/).filter(Boolean).length >= 3;

const WHENS: ReadWhen[] = ["tonight", "weekend", "week"];
const KINDS: ReadKind[] = ["events", "places", "both"];
const short = (v: unknown, n: number) =>
  typeof v === "string"
    ? v
        .replace(/[\u0000-\u001f<>{}\[\]`]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, n)
    : "";

// The reader's answer, made safe to use: known values only, short words,
// and the place and time taken out of what's searched for.
export function cleanReading(raw: unknown, typed: string): Reading {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const where = short(r.where, 60).replace(/^(the|in)\s+/i, "") || null;
  const wide = r.wide === true;
  let what = short(r.what, 60).replace(/^["“']+|["”']+$/g, "");
  if (where) what = what.replace(new RegExp(`\\s*\\b(in|at|around|near)?\\s*${escape(where)}\\b`, "i"), "").trim();
  if (!what && !wide) what = short(typed, 60);
  const food = r.food === true;
  // Somewhere to eat with no time said is for today, not "this week".
  const said = WHENS.includes(r.when as ReadWhen) ? (r.when as ReadWhen) : "week";
  const when = food && said === "week" ? "tonight" : said;
  // Food & drinks never searches events: a place to eat is a place.
  const kind = food ? "places" : KINDS.includes(r.kind as ReadKind) ? (r.kind as ReadKind) : "both";
  return { where, what: wide ? "" : what, when, kind, food, wide };
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Feta's own reading (no AI, ₹0): the place after "in", the time from its
// words, events from words for things happening, wide from "cool things".
const LEAD = /^(what|where|which|show me|find( me)?|any|are there|is there|i want|i'm looking for|looking for|tell me)\b( (are|is|can i (find|go|see)|to (do|go|see)))?( the| some| any)?\s+/i;
const WHEN_WORDS = /\b(tonight|today|right now|now|this weekend|weekend|on (saturday|sunday)|saturday|sunday|this week|next week|this month)\b/gi;
const EVENT_WORDS = /\b(happening|events?|on|gigs?|concerts?|shows?|festivals?|pop-?ups?|markets?|parties|party|screenings?|meet-?ups?|workshops?)\b/i;
const PLACE_WORDS = /\b(places?|restaurants?|caf[eé]s?|bars?|pubs?|museums?|galler(y|ies)|parks?|shops?|stores?|spas?|beaches)\b/i;
const WIDE = /^(cool|fun|good|best|interesting|nice|great|exciting|unique|new)?\s*(things?|stuff|plans?)( to do)?( happening)?$|^what'?s (on|happening)$|^(things to do|happening)$/i;

export function readByRules(typed: string): Reading {
  let t = typed.trim().replace(/[?!.]+$/, "");
  let when: ReadWhen = "week";
  const w = t.match(WHEN_WORDS)?.[0]?.toLowerCase() ?? "";
  if (/tonight|today|now/.test(w)) when = "tonight";
  else if (/weekend|saturday|sunday/.test(w)) when = "weekend";
  t = t.replace(WHEN_WORDS, " ").replace(/\s+/g, " ").trim();
  const at = /\s+\b(?:in|at|around)\s+([\p{L}][\p{L} .'-]{1,40})$/iu.exec(t);
  const where = at ? at[1].trim() : null;
  if (at) t = t.slice(0, at.index).trim();
  const what = t.replace(LEAD, "").replace(/\b(for me|near me|nearby|around here)\b/gi, "").replace(/\s+/g, " ").trim();
  const wide = WIDE.test(what) || what === "";
  const food = !wide && guessSearch(what).category === "food_drinks";
  const kind: ReadKind = food ? "places" : wide || (EVENT_WORDS.test(what) && !PLACE_WORDS.test(what)) ? "events" : PLACE_WORDS.test(what) ? "places" : "both";
  const topic = what.replace(/\s+((is|are)\s+)?(on|happening|going on)$/i, "").replace(/\s+\b(happening|going on)\b/gi, "").trim();
  return cleanReading({ where, what: topic, when, kind, food, wide }, typed);
}

// The pills' words.
export const WHEN_LABEL: Record<ReadWhen, string> = { tonight: "Tonight", weekend: "This weekend", week: "This week" };
export const KIND_LABEL: Record<ReadKind, string> = { events: "Events first", both: "Events + places", places: "Places only" };

// What /api/search answers: the reading, the city its Where is (a city
// Feta knows), else why it searched where they are.
export type SearchRead = { reading: Reading; city: City | null; unknown?: string };

// The list a reading searches (the picks list, components/Picks.tsx): the
// city named, as "anywhere in <city>", else where they are; events across
// this week, events first or places only. A wide ask is that city's everyday
// list (no typed words), made from what they're into, like Home's.
export type ReadList = { origin: Origin; when: "tonight" | "weekend"; typed: { text: string; week?: boolean; kind?: "events" | "places" } | null };
export function listFor(read: SearchRead, here: Origin): ReadList {
  const r = read.reading;
  const there = read.city && read.city.id !== here.city.id ? originFromCity(read.city) : here;
  return {
    origin: there,
    when: r.when === "tonight" ? "tonight" : "weekend",
    typed: r.wide ? null : { text: r.what, ...(r.when === "week" ? { week: true } : {}), ...(r.kind !== "both" ? { kind: r.kind } : {}) },
  };
}
