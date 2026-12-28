import "server-only";

import { trustedRating } from "@/lib/server/rating";
import { eventLinkLabel } from "@/lib/event-links";

import { distanceKm, formatDistance, type City } from "@/lib/cities";
import { FILTER_IDS, filterLabel } from "@/lib/filters";
import { spendBounds } from "@/lib/currency";
import { isVegDiet, optionsFor, QUESTIONS, spendRange, spendText, type Answers } from "@/lib/onboarding";
import { paidFetch } from "@/lib/server/costs";
import { FAKE, fakeRank } from "@/lib/server/fake-places";
import type { Intent } from "@/lib/server/intents";
import { photoRef, placePhotoRef } from "@/lib/server/photo-ref";
import { bestPhoto, type Place } from "@/lib/server/places";
import { sideById } from "@/lib/swipes";

export type Category = "food_drinks" | "experiences";
export type When = "tonight" | "weekend";
export type Kind = "EAT" | "DRINK" | "DO" | "EVENT";
export type Verdict = "Worth a detour" | "Good if you're nearby" | "Skip unless";

// What Feta knows about the user, read from the database.
export type Taste = {
  answers: Answers;
  lines: string[]; // profile lines still in use (never trip-only ones)
  lineKeys?: string[]; // each line's key, in the same order ("cuisines", "you:do:…")
  own?: string[]; // the lines in their own words (typed, chat, You), searched for (taste-reader.ts)
  yes: string[]; // swipe card ids the user said "Yes, me" to
  no: string[];
  openLate?: boolean; // the "Open later" tweak
  filters?: string[]; // filters on for this list (lib/filters.ts), checked place by place
  saved?: string[]; // Feta's reasons for places they saved lately
  skipped?: string[]; // why they skipped places lately ("Too pricey")
  notInto?: string[]; // kinds of place they said no to ("Not into brewpubs" on a skip): Google types, never shown again
  unlearned?: string[]; // what Feta picked up from loved places that they removed in You (`loved:<food|do>:<label>`), never searched again
  // Places they've been and rated (My places, check-in): counts, and their
  // own words about ones they loved or didn't.
  places?: { loved: number; regulars: number; notForThem: number; lovedNotes: string[]; dislikedNotes: string[] };
  // Places they love (place IDs, newest first, with food_drinks or
  // experiences when known), and, for the picks only, what those places are
  // like, read live from Google for this search (never stored, never sent
  // to Venice).
  loved?: { id: string; category: string | null }[];
  lovedPlaces?: string[];
};

// ---------- Tweaks ----------

// The Filters dropdown (lib/filters.ts; founder, 24 Dec 2026): the old
// tweaks are filters too, under the same ids.
export const TWEAKS = FILTER_IDS;
export type Tweak = string;

export const TWEAK_LABELS: Record<string, string> = Object.fromEntries(FILTER_IDS.map((id) => [id, id === "fancier" ? "Fancier: dressier, more polished places" : filterLabel(id)]));

const DIET_FILTER: Record<string, string> = { diet_vegetarian: "vegetarian", diet_vegetarian_eggs: "vegetarian_eggs", diet_vegan: "vegan", diet_jain: "jain" };

// Cheaper, Fancier (testers, 13 Nov 2026: "show fancier places"), Any
// budget, Closer, Open later and a diet change the hard filters for this
// list; the rest are checked place by place (filterBroken), and the
// searches follow them too (TWEAK_SEARCH).
export function applyTweaks(taste: Taste, tweaks: Tweak[]): Taste {
  const answers = { ...taste.answers };
  // Cheaper and Fancier move their spend range down or up a level.
  const shift = (by: number, otherwise: string[]) => {
    const r = spendRange(answers);
    if (!r) return otherwise;
    const clamp = (n: number) => Math.min(5, Math.max(1, n + by));
    return Array.from({ length: clamp(r.high) - clamp(r.low) + 1 }, (_, i) => `level_${clamp(r.low) + i}`);
  };
  if (tweaks.includes("cheaper")) answers.spend = shift(-1, ["level_1", "level_2"]);
  if (tweaks.includes("fancier")) answers.spend = shift(1, ["level_4", "level_5"]);
  if (tweaks.includes("any_budget")) answers.spend = ["depends"];
  if (tweaks.includes("closer")) {
    answers.distance = answers.distance === "city" ? "ride_5km" : answers.distance === "ride_5km" ? "walk_2km" : "closer_1km";
  }
  const diet = tweaks.map((t) => DIET_FILTER[t]).find(Boolean);
  if (diet) answers.diet = diet;
  const filters = tweaks.filter((t) => PLACE_RULES[t]);
  return { ...taste, answers, openLate: tweaks.includes("open_later"), ...(filters.length ? { filters } : {}) };
}

// What each filter asks of a place, from Google's own yes/no answers (asked
// for only while one is on: they're in Google's Atmosphere price, like veg),
// her tags (a Notion place's facts read as the same answers, list-place.ts),
// or the place's type. Unknown never passes: a filter is a promise.
const tagged = (place: Place, re: RegExp) => (place.feta?.tags ?? []).some((t) => re.test(t));
const typed = (place: Place, re: RegExp) => [place.primaryType ?? "", ...(place.types ?? [])].some((t) => re.test(t));
const OUTSIDE = /park|garden|beach|hiking|trail|lake|zoo|nature|campground|marina|viewpoint|observation_deck|botanical|playground|farm|vineyard|ski/;
const PLACE_RULES: Record<string, (place: Place, category: Category) => boolean> = {
  date: (p) => tagged(p, /^(date|romantic|date night|date spot)$/) || (p.reservable === true && (p.servesWine === true || p.servesCocktails === true)),
  groups: (p) => p.goodForGroups === true || tagged(p, /^(groups|group|friends|big groups)$/),
  kids: (p, c) => p.goodForChildren === true || p.menuForChildren === true || tagged(p, /^(family|kids|kid friendly|family friendly|children)$/) || (c === "experiences" && typed(p, /zoo|aquarium|amusement|playground|planetarium|science|children/)),
  pets: (p) => p.allowsDogs === true || tagged(p, /^(pet friendly|dog friendly|pets|dogs)$/),
  wheelchair: (p) => p.accessibilityOptions?.wheelchairAccessibleEntrance === true,
  outdoors: (p) => p.outdoorSeating === true || tagged(p, /^(outdoor|outdoors|outdoor seating|garden|terrace|rooftop|rooftops|al fresco)$/),
  rooftop: (p) => tagged(p, /^(rooftop|rooftops)$/) || /\b(rooftop|roof top|terrace)\b/i.test(p.displayName?.text ?? ""),
  live_music: (p) => p.liveMusic === true || tagged(p, /^(live_music|live music|jazz|gigs)$/),
  bookings: (p) => p.reservable === true,
  cocktails: (p) => p.servesCocktails === true || typed(p, /cocktail/) || tagged(p, /^(cocktails|cocktail bar|mixology|speakeasy)$/),
  lively: (p) => typed(p, /^(bar|pub|night_club|cocktail_bar|wine_bar|brewpub|beer_hall|karaoke)$/) || tagged(p, /^(buzzing|lively|night_out|party|nightlife)$/),
  casual: (p) => !tagged(p, /^(fine dining|dressed_up)$/) && !typed(p, /fine_dining/) && !["PRICE_LEVEL_EXPENSIVE", "PRICE_LEVEL_VERY_EXPENSIVE"].includes(p.priceLevel ?? ""),
  type_cafe: (p) => typed(p, /^(cafe|coffee_shop|tea_house|cafeteria)$/),
  type_restaurant: (p) => typed(p, /restaurant$|^(diner|bistro|food_court|steak_house)$/),
  type_bar: (p) => typed(p, /^(bar|pub|wine_bar|cocktail_bar|brewpub|beer_hall|beer_garden|gastropub|bar_and_grill|lounge_bar)$/),
  type_dessert: (p) => typed(p, /dessert|ice_cream|confection|chocolate|donut/),
  type_bakery: (p) => typed(p, /bakery|patisserie/),
  places_only: () => true,
  events_only: () => false,
  classes: (p) => typed(p, /art_studio|workshop|cooking|school|class|dance|yoga|pottery/),
  free: (p) => p.priceLevel === "PRICE_LEVEL_FREE" || (!p.priceLevel && typed(p, /^(park|city_park|national_park|garden|botanical_garden|beach|hiking_area|historical_landmark|monument|plaza|market|observation_deck)$/)),
  indoors: (p) => !typed(p, OUTSIDE),
  outside: (p) => typed(p, OUTSIDE),
};

// The filters a place doesn't meet, by label.
export function filtersMissed(place: Place, filters: string[] | undefined, category: Category): string[] {
  return (filters ?? []).filter((f) => PLACE_RULES[f] && !PLACE_RULES[f](place, category)).map(filterLabel);
}

// The filters that need Google's yes/no answers (its Atmosphere price).
const ATMOS = new Set(["date", "groups", "kids", "pets", "wheelchair", "outdoors", "live_music", "bookings", "cocktails"]);
export const needsAtmosphere = (tweaks: string[]) => tweaks.some((t) => ATMOS.has(t));

// An event can meet only some filters: its price, its words, what it is.
const EVENT_RULES: Record<string, (text: string, free: boolean) => boolean> = {
  free: (_t, free) => free,
  kids: (t) => /\b(kids?|children|family|families|all ages)\b/i.test(t),
  date: (t) => /\b(date|couples?|romantic|candle ?light|wine)\b/i.test(t),
  groups: () => true,
  classes: (t) => /\b(class|classes|workshop|course|lesson|masterclass)\b/i.test(t),
  events_only: () => true,
};
const EVENT_NEUTRAL = new Set(["cheaper", "closer", "any_budget", "open_later"]);
// Events stay in the list only when every filter on is one an event can be
// checked for; "Places to go" leaves them out.
export const eventsCanMeet = (tweaks: string[]) => !tweaks.includes("places_only") && tweaks.every((t) => EVENT_NEUTRAL.has(t) || t in EVENT_RULES);
export function eventFits(e: { title: string; priceText: string }, tweaks: string[]): boolean {
  const free = /\bfree\b/i.test(e.priceText) || /^\D*0([.,]0+)?\D*$/.test(e.priceText.trim());
  return tweaks.every((t) => EVENT_NEUTRAL.has(t) || (EVENT_RULES[t]?.(`${e.title}`, free) ?? false));
}

// An event found on the web. Its details come from the event's own listing
// (not Google Maps), so they can be kept with the set.
export type EventInfo = {
  title: string;
  venueName: string;
  date: string;
  endDate?: string; // runs several days (a pop-up, a market)
  time: string;
  priceText: string;
  url: string;
  site: string;
  searchHtml: string; // Google's Search Suggestions chip, shown unaltered
  venuePlaceId?: string;
  distanceKm?: number;
  ahead?: boolean; // found across the coming week (booked ahead: a class, a tasting, a hike)
  fromList?: boolean; // found on one of the city's sites from her list
  pin?: { lat: number; lng: number }; // from her Notion map pin
  picture?: string; // the event's own picture (her Notion events)
  next?: string; // shown as the next one of this kind ("live music"), as none is on in its window
};

// Saved per set: place IDs and Feta's own words only (plus event listings).
// For an event, placeId is "event:<its page address>".
export type StoredPick = {
  placeId: string;
  kind: Kind;
  verdict: Verdict;
  skipUnless?: string;
  because: string;
  event?: EventInfo;
  fetaNote?: string; // the founder's own words, for a Feta pick
  spare?: boolean; // backup for "Show me more", not shown at first
  lovedBy?: number; // Feta users who recommend it (counted live, not stored)
  local?: boolean; // a local favourite (feta-places.ts)
  foundOn?: FoundOn; // a creator's video or post recommends it (feta-places.ts)
  featured?: FeaturedIn; // a city guide recommends it (featured.ts)
  serves?: string[]; // what they shared that it matched ("cuisine_thai", "loved_0"), for Choose for me
};

// Picks shown at first per category; the rest of the ranked places are
// kept as backup for "Show me more" (founder's decision, 12 Nov 2026).
export const SHOW = 8;
// Very popular places allowed among the 8 shown ("New to you" rule).
const MAX_POPULAR = 2;

// Sent to the phone for one card.
export type Pick = StoredPick & {
  name: string;
  area: string;
  distanceKm: number;
  chips: string[];
  googleLine: string; // empty for events, which show the Search chip instead
  rating?: number; // Google's stars and how many reviews, shown with the Google Maps credit
  ratingCount?: number;
  mapsUri: string;
  directionsUri: string;
  book: { label: string; url: string } | null; // India: District / BookMyShow; events: the ticket page
  website?: string | null; // the venue's own site
  naverUri?: string; // South Korea: "Open in Naver Map" leads, Google Maps second
  country?: string; // for km or miles on the phone
  // uri is empty until the phone asks for it with ref (only once on screen).
  photo: { uri: string; ref?: string; credit: string; creditUri?: string } | null;
  // More of the place's Google photos for the details (ambience, food, often
  // the menu), fetched only when swiped to (about ₹0.6 each).
  morePhotos?: { uri: string; ref: string; credit: string; creditUri?: string }[];
  type?: string; // Google's main type ("brewpub"), so a skip can say "Not into brewpubs"
  priceLevel?: number; // Google's 1–4, so a skip can say "Too pricey"
  // For Plan my evening: where it is and when it next closes (live, not stored).
  lat?: number;
  lng?: number;
  closesAt?: string;
  // Weekly hours in the place's local time: [day 0–6, open minutes, close minutes].
  hours?: [number, number, number][];
};

// ---------- What to search for ----------

// Places that serve some veg food but are mainly about meat or fish (a
// steakhouse, a biryani or kebab house) are not picks for vegetarians
// (founder's decision, 12 Nov 2026, "Option B"); Gemini also flags ones
// these words miss. Never "pure veg": that can't be confirmed.
// The words are in the languages of the places' own names (persona test,
// Lisbon, 23 Nov 2026: a churrasqueira, a marisqueira and a bacalhau
// tavern passed, since Google says they serve vegetarian food), and they
// still hold when Gemini's ranking is down.
const MEAT_PLACE_TYPES = ["steak_house", "barbecue_restaurant", "chicken_restaurant", "chicken_wings_restaurant", "korean_barbecue_restaurant"];
const FISH_PLACE_TYPES = ["seafood_restaurant", "fish_and_chips_restaurant"];
// Since 30 Nov 2026 Gemini no longer ranks everyday picks, so these words
// (and a Notion place's own tags, list-place.ts) are the whole check (audit,
// 30 Nov 2026): wider, in the words places use for themselves.
const MEAT_NAMES = "biryani|biriyani|kebabs?|kababs?|kebap|d[oö]ner|gyros?|souvlaki|k[oö]fte|chicken|mutton|meats?|steaks?|steakhouse|smokehouse|carvery|ribs|wings|bbq|barbe?que|butcher|shawarma|grill house|beef|pork|lamb|churras\\w*|rodizio|asador|parrilla|frango|pollos?|leit[aã]o|bifanas?|yakiniku|yakitori|tonkatsu|boucherie|rotisserie|lechon|birria|carnitas|barbacoa|haleem|nihari|military hotel|naati|non[- ]?veg";
const FISH_NAMES = "seafood|fish|fishery|marisqu\\w*|mariscos?|bacalhau|peixes?|pescados?|polvo|sardinh\\w*|cevicher\\w*|poissonnerie|oysters?|crabs?|lobsters?|prawns?|shrimps?|clams?|sushi|sashimi|omakase";
const NON_VEG_TYPES = [...MEAT_PLACE_TYPES, ...FISH_PLACE_TYPES];
const NON_VEG_WORDS = new RegExp(`\\b(${MEAT_NAMES}|${FISH_NAMES})\\b`, "i");

export function mainlyNonVeg(place: Place) {
  return NON_VEG_TYPES.includes(place.primaryType ?? "") || NON_VEG_WORDS.test(place.displayName?.text ?? "");
}

// "No beef" / "No pork" (they eat meat otherwise): places that are mainly
// about it are dropped by type and name; Gemini is told too. Never a promise.
const AVOID_WORDS: Record<string, RegExp> = {
  beef: /\b(beef|steaks?|steakhouse|brisket)\b/i,
  pork: /\b(pork|bacon|pig|lechon|tonkatsu|carnitas|char siu|charcuterie|bifanas?|leit[aã]o)\b/i,
};

export function mainlyAvoided(place: Place, avoid: string[] = []) {
  return avoid.some((a) => (a === "beef" && place.primaryType === "steak_house") || AVOID_WORDS[a]?.test(place.displayName?.text ?? ""));
}

export function needsDietCheck(answers: Answers) {
  return isVegDiet(answers.diet);
}

// Pescatarians: places mainly about meat (fish and seafood are fine).
const MEAT_TYPES = [...MEAT_PLACE_TYPES, "hamburger_restaurant", "brazilian_restaurant"];
const MEAT_WORDS = new RegExp(`\\b(${MEAT_NAMES}|burgers?|wings)\\b`, "i");

export function mainlyMeat(place: Place) {
  return MEAT_TYPES.includes(place.primaryType ?? "") || MEAT_WORDS.test(place.displayName?.text ?? "");
}

// Diet as a hard filter (founder, 15 Nov 2026): vegetarian diets need
// Google's "serves vegetarian food"; in India, where most places do, a
// place with no answer either way passes too, with a "not confirmed" chip.
// Places mainly about meat or fish never pass.
export function dietOk(place: Place, answers: Answers, country: string) {
  if (isVegDiet(answers.diet)) {
    if (mainlyNonVeg(place) || place.servesVegetarianFood === false) return false;
    return place.servesVegetarianFood === true || country === "IN";
  }
  if (answers.diet === "pescatarian" && mainlyMeat(place)) return false;
  return !mainlyAvoided(place, answers.avoid);
}

// How adventurous they are with food (research, 13 Nov 2026): the novelty
// card, or, when they didn't choose a side, what they do: keep going back
// to regulars, or keep loving places once. Only nudges the ranking.
export type NoveltyLean = "familiar" | "new" | "mix";

export function noveltyLean(taste: Taste): NoveltyLean {
  const familiar = taste.yes.includes("familiar");
  const fresh = taste.yes.includes("new_to_me");
  if (familiar !== fresh) return familiar ? "familiar" : "new";
  const p = taste.places;
  if (p && p.regulars >= 3 && p.regulars * 2 >= p.loved) return "familiar";
  if (p && p.loved >= 5 && p.regulars <= 1) return "new";
  return "mix";
}

// Very popular places allowed among the 8: fewer for someone who loves
// finding new things, more for someone who likes their usual done well.
export function popularCap(taste: Taste) {
  const lean = noveltyLean(taste);
  return lean === "new" ? 1 : lean === "familiar" ? 3 : MAX_POPULAR;
}

// ---------- Hard filters, enforced in code ----------

// day_trip: only when they ask in chat to go further out (a hike, a beach).
const DISTANCE_KM: Record<string, number> = { closer_1km: 1, walk_2km: 2, ride_5km: 5, city: 15, day_trip: 80 };

export function distanceLimitKm(answers: Answers) {
  return DISTANCE_KM[answers.distance ?? ""] ?? 5;
}

// Hikes and outdoor adventures can be a trip out (founder, 21 Nov 2026: "yes,
// with a message saying it's away"): up to a day trip, at the weekend.
export const TRIP_OUT_KM = DISTANCE_KM.day_trip;

// Their distance is a limit, never stretched (founder, 19 Nov 2026: "i only
// wanna go somewhere in 5km" and got places 10 km away "worth a short ride"),
// except for a hike or an adventure at the weekend (TRIP_OUT_KM).
export function tooFar(km: number, answers: Answers) {
  return km > distanceLimitKm(answers);
}

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_FREE: 0,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

// Highest Google price level (1–4) each spend level allows.
const MAX_PRICE_LEVEL = [0, 1, 1, 2, 3, 4];

// Whether a place costs more than the most they'll spend (founder, 19 Nov
// 2026: the top of their range is a limit, the bottom isn't; a great
// cheaper place is still a fit). Google's actual price range (per person)
// beats its rough price label; a place with neither is "unknown" and passes,
// except fine dining, which is very expensive whether or not Google says so
// (persona test, Lisbon, 23 Nov 2026: a tasting-menu place with no price
// passed a mid-range budget).
function priceFit(place: Place, answers: Answers, city: City): "fits" | "over" | "unknown" {
  const start = place.priceRange?.startPrice?.currencyCode === city.currency ? Number(place.priceRange.startPrice.units) : NaN;
  const google = PRICE_LEVELS[place.priceLevel ?? ""] ?? (place.primaryType === "fine_dining_restaurant" ? 4 : undefined);
  if (!Number.isFinite(start) && google === undefined) return "unknown";
  const r = spendRange(answers);
  if (!r) return "fits";
  if (Number.isFinite(start)) {
    const high = r.high <= 4 ? spendBounds(city.currency)[r.high - 1] : Infinity;
    return start > high ? "over" : "fits";
  }
  return google > MAX_PRICE_LEVEL[r.high] ? "over" : "fits";
}

const ALCOHOL_TYPES = ["bar", "pub", "night_club", "wine_bar", "cocktail_bar", "bar_and_grill", "liquor_store", "brewery", "brewpub", "beer_hall", "beer_garden", "gastropub"];

// Everything Food & drinks searches for: all of it, near you.
export const FOOD_DRINK_TYPES = [
  "restaurant", "cafe", "coffee_shop", "bakery", "tea_house", "juice_shop",
  "dessert_shop", "ice_cream_shop", "bar", "pub", "wine_bar", "cocktail_bar",
];

// What's popular nearby for Things to do, the same way food looks at
// popular places to eat and drink when they've chosen few things. Sights by
// their own kind (landmarks, beaches, markets), not "tourist_attraction":
// in a live check (Bengaluru, 17 Nov 2026) it brought a courthouse, a carpet
// shop and a mall.
export const DOING_TYPES = [
  "art_gallery", "museum", "performing_arts_theater", "cultural_center", "art_studio", "historical_landmark",
  "park", "botanical_garden", "hiking_area", "beach", "market", "aquarium",
  "bowling_alley", "amusement_center", "amusement_park", "sports_complex",
];

// What a place found by "popular nearby" must mainly be: Google matches
// the nearby search on any of a place's types, so a mall or a carpet shop
// tagged "market", or a metro station tagged "landmark", came back for
// things to do (live check, Bengaluru, 17 Nov 2026).
const DOING_PRIMARY = /museum|gallery|theat|auditorium|concert_hall|cultural|art_studio|historical|monument|(^|_)park$|garden|hiking|beach|(^|_)market$|aquarium|zoo|bowling|amusement|sports|stadium|arena|planetarium|observation_deck/;

export function mainlyOf(place: Place, category: Category) {
  if (category === "food_drinks") return isMainlyFoodOrDrink(place);
  const t = place.primaryType ?? "";
  return DOING_PRIMARY.test(t) && !/station|transit|parking/.test(t);
}

// Bars belong in Food & drinks, never in Things to do (founder, 19 Nov 2026:
// "show bars in fnb section not in the event section"); karaoke and live
// music nights there come as events. Nightclubs are a thing to do.
function isMainlyBar(place: Place) {
  return ALCOHOL_TYPES.includes(place.primaryType ?? "") && place.primaryType !== "night_club";
}

// Experiences never show a place that is mainly for eating or drinking
// (nightclubs still count as an experience).
function isMainlyFoodOrDrink(place: Place) {
  const t = place.primaryType ?? "";
  // Breweries and beer halls too (a brewery came back as a thing to do).
  return t.endsWith("_restaurant") || FOOD_DRINK_TYPES.includes(t) || ["food_court", "meal_takeaway", "brewery", "brewpub", "beer_hall", "beer_garden", "bar_and_grill", "gastropub"].includes(t);
}

export const POPULAR_REVIEWS = 3000;

// Shops and offices, not places to go out to.
const NEVER_PICKS = [
  "liquor_store", "convenience_store", "grocery_store", "supermarket", "gas_station", "store", "department_store", "shopping_mall",
  // Hotels are not a night out (their restaurants count when Google lists the restaurant itself).
  "hotel", "lodging", "resort_hotel", "motel", "guest_house", "bed_and_breakfast", "hostel", "inn", "extended_stay_hotel", "budget_japanese_inn", "japanese_inn",
  // Offices and services: nowhere to spend an evening (persona test, 23 Nov
  // 2026: Plan my evening sent people to tour companies' offices at 10 pm).
  "travel_agency", "tour_agency", "tour_operator", "tourist_information_center", "event_planner", "real_estate_agency", "insurance_agency", "corporate_office", "consultant", "employment_agency", "lawyer", "accounting", "car_rental", "transportation_service",
  // Delivery only: nowhere to sit (persona re-test, 23 Nov 2026: a vegan
  // cloud kitchen for a group dinner).
  "meal_delivery",
];

// Places you hire or order from rather than go out to, by name (persona
// re-test, 23 Nov 2026: "Private Theatre Venues for Celebration", a cloud
// kitchen, a band for hire).
const NOT_A_NIGHT_OUT = /\b(cloud kitchen|delivery only|for hire|on hire|for celebrations?|private theat(?:re|er)s?|party halls?|banquet halls?|caterers?|catering)\b/i;
export const neverAPickType = (type: string) => NEVER_PICKS.includes(type);

// Somewhere to go out to, for this list: one rule for every screen (founder,
// 23 Nov 2026: simplify; the rules had grown one blocked word at a time).
// Never a shop, office, hotel, delivery kitchen or place you hire; for things
// to do, never a shop, a bar, a café or restaurant unless something they're
// into happens there (foodDrinkOk), and a place Google can't type only when
// it's what they chose (untypedOk).
// drinkOk: a rooftop or hidden bar they chose under things to do, found
// for that choice (founder, 26 Nov 2026: "search them in both").
export function somewhereToGo(place: Place, category: Category, ok: { foodDrinkOk?: (p: Place) => boolean; drinkOk?: (p: Place) => boolean; untypedOk?: (p: Place) => boolean } = {}) {
  if (neverAPickType(place.primaryType ?? "") || NOT_A_NIGHT_OUT.test(place.displayName?.text ?? "")) return false;
  if (category !== "experiences") return true;
  if (/_store$/.test(place.primaryType ?? "")) return false;
  if (isMainlyFoodOrDrink(place) && !ok.drinkOk?.(place) && (isMainlyBar(place) || !ok.foodDrinkOk?.(place))) return false;
  if (!place.primaryType && !ok.untypedOk?.(place)) return false;
  if (hostVenue(place)) return false;
  return true;
}

// A place that only hosts things (a stadium, an amphitheatre, a cultural
// centre, a theatre or concert hall): on its own it says nothing, so in
// Things to do it never shows as a place, only through what's on there
// (tester, 30 Nov 2026: "why are these shown to me instead of what is
// happening there?", Sri Kanteerava Stadium for sports to play, UB City
// Amphitheatre and Alliance Française for art).
const HOST_TYPES = /^(stadium|arena|amphitheatre|event_venue|convention_center|auditorium|cultural_center|performing_arts_theater|concert_hall|opera_house|philharmonic_hall|live_music_venue|dance_hall|community_center|banquet_hall)$/;
const HOST_WORDS = /\b(stadium|arena|amphitheat(re|er)|auditorium|convention (centre|center)|exhibition (centre|center)|cultural (centre|center)|concert hall|opera house|alliance fran[cç]aise|goethe[- ]institut|max mueller bhavan|ranga ?shankara|ravindra kalakshetra)\b/i;
export function hostVenue(place: Place) {
  return HOST_TYPES.test(place.primaryType ?? "") || HOST_WORDS.test(place.displayName?.text ?? "");
}
export const notANightOut = (place: Place) => !somewhereToGo(place, "food_drinks");

// Global fast-food chains (founder, 21 Nov 2026, after a Taco Bell: "yes,
// unless that's the only option"). Kept only when nothing else found fits
// something they asked for (curate.ts, chainsOnlyIfNeeded).
const FAST_FOOD_CHAINS = /\b(mc ?donald'?s|kfc|kentucky fried|burger king|taco bell|domino'?s|pizza hut|subway|wendy'?s|popeyes|papa john'?s|little caesars|carl'?s jr|hardee'?s|jack in the box|arby'?s|chick-fil-a|sonic drive-in|del taco|dunkin'?)\b/i;

export function fastFoodChain(place: Place) {
  return FAST_FOOD_CHAINS.test((place.displayName?.text ?? "").normalize("NFKC").replace(/[’`]/g, "'"));
}

// Words that don't tell two places apart ("Café Savoy" vs "Café Imperial").
const GENERIC = new Set(["the", "cafe", "café", "restaurant", "bar", "pub", "kitchen", "house", "coffee", "bakery", "bistro", "brasserie", "trattoria", "osteria", "pizzeria", "la", "le", "les", "el", "il", "da", "de", "di", "der", "die", "das", "new", "old", "little", "royal", "grand", "sri", "shree", "hotel"]);

// "Dishoom Covent Garden" and "Dishoom Carnaby" are one chain: a set shows
// one branch at most.
export function brandOf(name: string) {
  const words = name.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.find((w) => !GENERIC.has(w) && w.length > 2) ?? words.join(" ");
}

// Places Feta never recommends on quality: rated below 3.8, or with fewer
// than 5 reviews (often a house, an office or an address, not a place to go).
// A live run (Bengaluru, 18 Nov 2026) offered a ★1.8 dessert shop and "257,
// Sri Lakshmi Nrusimha" as a thing to do; a ★3.7 Taco Bell with few reviews
// got through the old "20 or more reviews" exception (founder, 21 Nov 2026).
export { trustedRating };

export function poorlyKnown(place: Place) {
  const count = place.userRatingCount ?? 0;
  return count < 5 || (place.rating !== undefined && place.rating < 3.8);
}

// fetaNote: set when this is one of the founder's own places ("Feta pick").
// intents: what the person asked for that this place is (intents.ts).
// lovedBy: how many Feta users recommend it (Feta Favourites).
// local: recommended by locals (the founder's research).
// featured: a city guide recommends it, with the article's link and Google's
// Search chip (the guide was found with Grounding with Google Search).
export type FeaturedIn = { guide: string; url: string; searchHtml: string };
// foundOn: a creator's YouTube video or Instagram post recommends it, from the
// founder's Notion picks (founder, 29 Nov 2026: "just say found on youtube,
// or instagram"; never who), with the link to that video or post.
export type FoundOn = { site: "YouTube" | "Instagram"; url: string };
// outside: a place searched for by name that breaks their usual rules says
// so on its card ("Above your usual budget"), instead of being hidden.
// fresh: added to her lists in the last 14 days. wildcard: Feta's one
// "something new for you" of the set, outside what they chose.
export type Candidate = { place: Place; km: number; fetaNote?: string; intents?: string[]; lovedBy?: number; local?: boolean; foundOn?: FoundOn; featured?: FeaturedIn; outside?: string[]; listServes?: string[]; fresh?: boolean; wildcard?: string };

// How many places each hard filter removed, to explain an empty result.
export type DropCounts = Record<"seen" | "far" | "price" | "diet" | "alcohol" | "hours" | "other", number>;

export function emptyDrops(): DropCounts {
  return { seen: 0, far: 0, price: 0, diet: 0, alcohol: 0, hours: 0, other: 0 };
}

// Returns places that pass every hard filter. Unknown price passes only for
// spend levels 1–3 (up to ₹1,500 in India): small places with no price on
// Google are usually cheap (founder's decision). Diet: dietOk. Unknown hours
// fail. foodDrinkOk: a bar or café that Experiences keeps because it is the
// thing to do (karaoke, a rooftop, board games).
export type FilterOpts = { taste: Taste; category: Category; when: When; origin: { lat: number; lng: number }; exclude: Set<string>; city: City; foodDrinkOk?: (place: Place) => boolean; drinkOk?: (place: Place) => boolean; anyHours?: boolean; at?: At; evening?: boolean; fullHour?: boolean; reachKm?: (place: Place) => number; untypedOk?: (place: Place) => boolean };

export function applyHardFilters(places: Place[], opts: FilterOpts, drops: DropCounts = emptyDrops()): Candidate[] {
  const out: Candidate[] = [];
  for (const place of places) {
    drops.seen++;
    const broken = rulesBroken(place, opts);
    if (broken.length) {
      drops[broken[0].why]++;
      continue;
    }
    out.push({ place, km: placeKm(place, opts.origin) });
  }
  return out;
}

export const placeKm = (place: Place, origin: { lat: number; lng: number }) => (place.location ? distanceKm(origin, { lat: place.location.latitude, lng: place.location.longitude }) : Infinity);

// Every hard rule a place breaks, in the order the filter checks them (the
// first is what an empty list's message counts). line: what a place they
// searched for by name says instead of being hidden (founder, 23 Nov 2026:
// "Bar Leone" asked for by name always shows, with why Feta wouldn't
// normally pick it); null when there's nothing worth saying.
type Broken = { why: Exclude<keyof DropCounts, "seen">; line: string | null };

export function rulesBroken(place: Place, opts: FilterOpts): Broken[] {
  const { answers } = opts.taste;
  const out: Broken[] = [];
  if (opts.exclude.has(place.id)) out.push({ why: "other", line: null });
  if (!place.location) return [...out, { why: "other", line: null }];
  if (place.businessStatus && place.businessStatus !== "OPERATIONAL")
    out.push({ why: "other", line: place.businessStatus === "CLOSED_PERMANENTLY" ? "Closed for good, says Google Maps" : "Closed for now, says Google Maps" });
  if (!somewhereToGo(place, opts.category, opts)) out.push({ why: "other", line: null });
  if (opts.taste.notInto?.includes(place.primaryType ?? "")) out.push({ why: "other", line: "A kind of place you said you're not into" });
  if (!place.feta && poorlyKnown(place)) out.push({ why: "other", line: "Fewer or lower reviews than Feta usually picks" });
  const km = placeKm(place, opts.origin);
  if (opts.reachKm ? km > opts.reachKm(place) : tooFar(km, answers)) out.push({ why: "far", line: "Further than you usually go" });
  if (priceFit(place, answers, opts.city) === "over") out.push({ why: "price", line: "Above your usual budget" });
  const missed = filtersMissed(place, opts.taste.filters, opts.category);
  if (missed.length) out.push({ why: "other", line: `Not known to be: ${missed.join(", ").toLowerCase()}` });
  // Diet applies to every place to eat or drink, also one kept under things
  // to do or in a day plan (testers, 26 Nov 2026: a vegetarian got food
  // places that way); a park has no diet data and isn't checked.
  if ((opts.category === "food_drinks" || isMainlyFoodOrDrink(place)) && !dietOk(place, answers, opts.city.country)) out.push({ why: "diet", line: "May not suit how you eat · check with staff" });
  // A restaurant that also has a bar is fine for someone who doesn't drink.
  if (answers.drinks === "no_alcohol" && ALCOHOL_TYPES.includes(place.primaryType ?? "")) out.push({ why: "alcohol", line: "Mainly a bar" });
  // A day plan checks each stop's hours for its own day and time (itinerary.ts).
  // A time asked for in chat ("tomorrow morning") is checked for that time;
  // things to do with no hours on Google (a trail, a lake) pass.
  if (
    !opts.anyHours &&
    !place.feta?.hoursUnknown &&
    (opts.at
      ? place.regularOpeningHours?.periods?.length
        ? !openFor(place, opts.at.weekday, opts.at.start, opts.at.minutes)
        : opts.category === "food_drinks"
      : (opts.when === "tonight" && !openTonight(place, opts.city, { evening: opts.evening, category: opts.category, fullHour: opts.fullHour })) ||
        (opts.when === "weekend" && !opensOnWeekend(place, opts.category)) ||
        (opts.taste.openLate && opts.when === "tonight" && !opensLate(place, opts.city)))
  )
    out.push({ why: "hours", line: opts.at ? "Not open at that time" : `Not open ${slotWord(opts.when, opts.city)}` });
  return out;
}

export function spendUpperBound(answers: Answers, city: City): number | null {
  const r = spendRange(answers);
  // Levels travel: "₹500–1,500" at home means the same kind of place, at
  // local prices, in Lisbon.
  return r && r.high <= 4 ? spendBounds(city.currency)[r.high - 1] : null;
}

// The first slot follows the city's own clock (founder, 24 Nov 2026: "what
// if someone wants to go for breakfast or lunch?"; it meant 7 to 10 pm all
// day, so a morning in San Francisco found no museum or park). From 5 pm to
// 5 am it's "Tonight": open now. Earlier it's "Today": open for at least an
// hour in the next 5 hours (breakfast at 8, a museum at 10, lunch at noon).
// The value stays "tonight" in code and in stored sets.
const AHEAD = 5 * 60;

function cityNow(city: City) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: city.timeZone })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  const hour = Number(parts.hour) % 24;
  return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday), minutes: hour * 60 + Number(parts.minute) };
}

export function tonightMeansNow(city: City) {
  // Until 5 am it's still the night (audit, 24 Nov 2026: from 3 am "Today"
  // looked at 3 to 8 am, when almost nothing is open).
  return nightAt(city, new Date());
}

// Today's opening period that covers at least an hour of the next 5 hours
// (one from yesterday that runs past midnight counts too).
function hoursAhead(place: Place, city: City): [number, number] | null {
  const { day, minutes } = cityNow(city);
  const to = minutes + AHEAD;
  const found = (weeklyHours(place) ?? [])
    .flatMap(([d, open, close]): [number, number][] => (d === day ? [[open, close]] : d === (day + 6) % 7 && close > 24 * 60 ? [[0, close - 24 * 60]] : []))
    .filter(([open, close]) => Math.min(close, to) - Math.max(open, minutes) >= 60)
    .sort((a, b) => b[1] - a[1])[0];
  return found ?? null;
}

// The first slot in words: "today" by day, "tonight" from 5 pm.
export function slotWord(when: When, city: City) {
  return when === "weekend" ? "this weekend" : tonightMeansNow(city) ? "tonight" : "today";
}

// Open in the first slot: now, in the evening; in the next few hours, by
// day. evening: an ask that means this evening even by day ("dinner
// tonight" in Ask Feta, Plan my evening): open an hour between 7 and 10 pm.
// By day, a thing to do Google has no hours for (a park, a trail) counts as
// open; a place to eat or drink without hours doesn't, as with a chosen time.
// fullHour: a list made by day shown after 5 pm keeps only places open at
// least another hour (audit, 24 Nov 2026: a café closing at 6 came back
// under Tonight).
const EVENING = [19 * 60, 22 * 60];
export function openTonight(place: Place, city: City, opts: { evening?: boolean; category?: Category; fullHour?: boolean } = {}) {
  if (tonightMeansNow(city)) {
    if (place.currentOpeningHours?.openNow !== true) return false;
    const close = place.currentOpeningHours?.nextCloseTime;
    return !opts.fullHour || !close || new Date(close).getTime() - Date.now() >= 3600 * 1000;
  }
  const week = weeklyHours(place);
  if (opts.evening) {
    const { day } = cityNow(city);
    return (week ?? []).some(([d, open, close]) => d === day && Math.min(close, EVENING[1]) - Math.max(open, EVENING[0]) >= 60);
  }
  return week ? hoursAhead(place, city) !== null : opts.category === "experiences";
}

// Whether a moment fell in the night slot (5 pm to 5 am) in the city.
export function nightAt(city: City, at: Date) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: city.timeZone }).format(at));
  return hour >= 17 || hour < 5;
}

// "Open later": still open at 11 pm tonight (an evening wish; by day it doesn't apply).
function opensLate(place: Place, city: City) {
  if (!tonightMeansNow(city)) return true;
  const close = place.currentOpeningHours?.nextCloseTime;
  if (!close) return false;
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: city.timeZone }).format(new Date(close)));
  const hoursAway = (new Date(close).getTime() - Date.now()) / 3600000;
  return hour >= 23 || hour < 5 || hoursAway >= 6;
}

// A day and time asked for: weekday (0 Sunday), minutes after midnight, how long.
export type At = { weekday: number; start: number; minutes: number };

const WEEK = 7 * 24 * 60;

// Open on that weekday from "start" for "minutes", by the place's weekly hours.
export function openFor(place: Place, day: number, start: number, minutes: number) {
  const periods = place.regularOpeningHours?.periods ?? [];
  const from = day * 24 * 60 + start;
  return periods.some(({ open, close }) => {
    if (!close) return true; // open all day, every day
    const o = open.day * 1440 + (open.hour ?? 0) * 60 + (open.minute ?? 0);
    let c = close.day * 1440 + (close.hour ?? 0) * 60 + (close.minute ?? 0);
    if (c <= o) c += WEEK;
    return [from, from + WEEK].some((f) => f >= o && f + minutes <= c);
  });
}

// As by day and at a time asked for: a thing to do Google has no hours for
// (a trail, a lake, a park) counts as open; a place to eat or drink doesn't.
function opensOnWeekend(place: Place, category: Category) {
  const periods = place.regularOpeningHours?.periods;
  if (!periods?.length) return category === "experiences";
  const days = periods.map((p) => p.open.day);
  return days.includes(6) || days.includes(0);
}

// From the place's main type only: many Indian eateries also carry "cafe".
const DRINK_PRIMARY = [...ALCOHOL_TYPES, "coffee_shop", "tea_house", "juice_shop"];

export function kindOf(place: Place, category: Category): Kind {
  if (category === "experiences") return "DO";
  return DRINK_PRIMARY.includes(place.primaryType ?? "") ? "DRINK" : "EAT";
}

// A plain explanation of an empty result, from the filter that removed most.
export function whyNothing(drops: DropCounts, answers: Answers, when: When, country?: string): string {
  const tail = when === "tonight" ? "Try This weekend, a different area, or Show me more." : "Try a different area, or Show me more.";
  if (drops.seen === 0) return `Google Maps didn't find anything like this near you. ${tail}`;
  const [top] = (["far", "price", "diet", "hours", "alcohol"] as const)
    .map((k) => [k, drops[k]] as const)
    .sort((a, b) => b[1] - a[1]);
  const limit = distanceLimitKm(answers);
  const reasons: Record<string, string> = {
    far: `The places that fit you are more than ${formatDistance(limit, country)} away.`,
    price: "The places near you are above your usual spend.",
    diet: needsDietCheck(answers) ? "Nothing that fits near you has vegetarian food confirmed on Google." : "The places near you are mostly about food you skip.",
    hours: when === "tonight" ? "The places that fit you nearby are closed right now." : "The places that fit you nearby aren't open at the weekend.",
    alcohol: "The places near you are mostly bars, and you said no alcohol.",
  };
  // Nothing failed a filter: they were shops, hotels, the other category,
  // or places already saved, skipped or been to (testers saw "already saved
  // or skipped" when they had saved nothing).
  return `${top[1] > 0 ? reasons[top[0]] : "None of the places near you fit this right now."} ${tail}`;
}

// ---------- Gemini chooses and explains ----------

function label(questionId: string, optionId: string | null, city: City) {
  const q = QUESTIONS.find((x) => x.id === questionId);
  if (!q || !optionId) return null;
  return optionsFor(q, city.currency, city.country).find((o) => o.id === optionId)?.label ?? null;
}

// A short taste summary built only from Feta's own data.
function likes(taste: Taste, which: "yes" | "no") {
  const ids = which === "yes" ? taste.yes : taste.no;
  return ids
    .filter((id) => !id.startsWith("cuisine_") || which === "yes")
    .map((id) => sideById(id, taste.answers)?.label.replace(/^[A-Za-z ]+: /, ""))
    .filter(Boolean)
    .join("; ");
}

export function tasteSummary(taste: Taste, city: City) {
  const a = taste.answers;
  const multi = (id: string, values: string[]) => values.map((v) => label(id, v, city)).filter(Boolean).join(", ");
  return [
    a.diet && `Eats: ${label("diet", a.diet, city)}${a.halal ? ", halal only" : ""}`,
    a.avoid?.length && `Doesn't eat: ${a.avoid.join(", ")} (avoid places mainly about it)`,
    a.distance && `Distance: ${label("distance", a.distance, city)}`,
    spendText(a, city.currency) && `Spend per person: ${spendText(a, city.currency)}`,
    a.who.length > 0 && `Usually goes out with: ${multi("who", a.who)}`,
    a.drinks && `Drinks: ${label("drinks", a.drinks, city)}`,
    a.interests.length > 0 && `Into: ${multi("interests", a.interests)}`,
    // The this-or-that choices as plain likes and dislikes, so a reason
    // never cites the side they turned down.
    likes(taste, "yes") && `Chose: ${likes(taste, "yes")}`,
    likes(taste, "no") && `Said no to: ${likes(taste, "no")} (never use these as a reason)`,
    taste.lines.length > 0 && `What they like: ${taste.lines.join("; ")}`,
    taste.saved?.length && `Places they saved lately, and why: ${taste.saved.join(" | ")}`,
    taste.skipped?.length && `Why they skipped places lately: ${taste.skipped.join(", ")}`,
    taste.lovedPlaces?.length &&
      `Places they love (find new places like these in spirit, price and vibe; never these themselves): ${taste.lovedPlaces.join("; ")}`,
    taste.places?.lovedNotes.length && `What they love about places they keep going to, in their words: ${taste.places.lovedNotes.join(" | ")}`,
    taste.places?.dislikedNotes.length && `Why places weren't for them, in their words: ${taste.places.dislikedNotes.join(" | ")}`,
    taste.places && taste.places.loved + taste.places.notForThem > 0 &&
      `They've rated ${taste.places.loved + taste.places.notForThem + 0} places they've been (${taste.places.loved} loved, ${taste.places.regulars} regulars, ${taste.places.notForThem} not for them).`,
  ]
    .filter(Boolean)
    .join("\n");
}

function describe(c: Candidate, i: number, category: Category) {
  const p = c.place;
  return [
    `${i}. ${p.displayName?.text ?? "Unknown"}`,
    `kind ${kindOf(p, category)}`,
    p.primaryType && `type ${p.primaryType.replace(/_/g, " ")}`,
    `${c.km.toFixed(1)} km`,
    p.priceLevel && `price ${p.priceLevel.replace("PRICE_LEVEL_", "").toLowerCase()}`,
    p.rating && `rating ${p.rating} from ${p.userRatingCount ?? 0} reviews (weighed: ${trustedRating(p)})`,
    (p.userRatingCount ?? 0) >= POPULAR_REVIEWS && "VERY POPULAR",
    c.fetaNote !== undefined && `FETA PICK, the founder's own favourite${c.fetaNote ? `: "${c.fetaNote}"` : ""}`,
    c.lovedBy && `FETA FAVOURITE, loved by ${c.lovedBy} Feta ${c.lovedBy === 1 ? "user" : "users"} with a similar taste`,
    c.foundOn && `RECOMMENDED in a ${c.foundOn.site} ${c.foundOn.site === "YouTube" ? "video" : "post"}`,
    c.local && "LOCAL FAVOURITE, recommended by locals",
    c.featured && `FEATURED in ${c.featured.guide}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export type Ranked = { index: number; verdict: Verdict; skipUnless?: string; because: string; serves?: string[] };

export async function chooseWithGemini(opts: {
  candidates: Candidate[];
  taste: Taste;
  city: City;
  category: Category;
  when: When;
  tweaks?: Tweak[];
  note?: string;
  intents?: Intent[];
  dayPlan?: boolean;
}): Promise<Ranked[]> {
  const { candidates, category, when, city } = opts;
  const wanted = (opts.intents ?? []).filter((i) => i.explicit);
  const asked = [...(opts.tweaks ?? []).map((t) => TWEAK_LABELS[t]), ...(opts.note ? [`"${opts.note}"`] : [])];
  const prompt = `You are Feta, a friend with great taste who picks places for one person in ${city.name}, ${city.countryName}.

About them:
${tasteSummary(opts.taste, city)}

They want ${category === "food_drinks" ? "somewhere to eat or drink" : "something to do"} ${opts.dayPlan ? "on a day out exploring the place (breakfast to dinner; the sights matter as much as their usual interests)" : slotWord(when, city) === "today" ? "today, in the next few hours (it's daytime there now: breakfast, lunch, cafés and daytime places fit)" : slotWord(when, city)}.${asked.length ? `\nRight now they asked for: ${asked.join(", ")}. Weigh this heavily, and mention it in "because" where it fits.` : ""}
Every place below already fits their diet, budget, distance, drinks and opening hours, so choose on taste and fit.

${wanted.length ? `What they want most (id in brackets): ${wanted.map((i) => `[${i.id}] ${i.label}`).join("; ")}.\n` : ""}
Places:
${candidates.map((c, i) => describe(c, i, category)).join("\n")}

${category === "food_drinks" && needsDietCheck(opts.taste.answers) ? `They are vegetarian. A place with good vegetarian dishes on a mixed menu fits them as well as a vegetarian-only one: never favour a place just for being vegetarian-only. Never rank a place that is mainly about meat or fish (a biryani house, a kebab or grill place, a steakhouse, a seafood place, a fried-chicken chain). A place with real vegetarian choices (most burger, pizza and café places) is fine. List every mainly meat or fish place's number in "nonVeg".\n\n` : ""}${
    {
      new: `They love trying new things: favour ${category === "food_drinks" ? "places and cuisines" : "places and kinds of thing to do"} that would be new to them, and lesser-known finds over the obvious.\n\n`,
      familiar: `They like their usual done really well: favour excellent, well-loved versions of ${category === "food_drinks" ? "their favourite cuisines" : "what they're into"} over novelty.\n\n`,
      mix: "",
    }[noveltyLean(opts.taste)]
  }Places marked FETA PICK are the founder's own favourites, FETA FAVOURITE ones were loved by other Feta users with a similar taste, LOCAL FAVOURITE ones are recommended by locals, and FEATURED ones by a city guide: rank the ones that suit this person highly, any that don't as you would any other place, and a "because" may mention it.

Rank the best ${SHOW + 6} for them (fewer if fewer genuinely suit them), best first. Rules:
- Judge how good a place is by its weighed rating, never its raw stars: a few perfect reviews mean less than thousands of good ones.
- Prefer finds over the obvious: at most ${popularCap(opts.taste)} places marked VERY POPULAR in the top ${SHOW}, and not first.
${wanted.length ? `- Cover what they want most: the best place for each id above near the top, and most of the top ${SHOW} for those things, mixed rather than one kind.\n- "serves": the ids above that this place genuinely is (a Thai restaurant is [cuisine_thai]; a karaoke bar is [interest_karaoke]). [] if none.` : "- Mix kinds of place rather than several of one kind."}
- "because": one line, at most 110 characters, starting "Because you", naming the one thing they chose, said or love that THIS place serves (one of those in "serves"; never a this-or-that card pick, never something under "Said no to"; if it serves none, leave "because" empty) that genuinely fits THIS place and ${when === "weekend" ? "the weekend" : slotWord(when, city) === "today" ? "going out today" : "an evening out tonight"} (never cite breakfast for dinner, or a bar for someone who doesn't drink). Never say a place is safe for a diet or allergy.
- "verdict" must be honest, like a friend who doesn't oversell:
  - "Good if you're nearby" is the normal verdict for a solid fit. Use it for most places.
  - "Worth a detour" is rare: only for an exceptional match to what they told you. At most one place in a set.
  - "Skip unless" when it only fits part of what they like, with "skipUnless" finishing the sentence in at most 7 words (e.g. "you want somewhere loud"). Use it whenever a place is a compromise.
- No hype words.`;

  // Test mode: a simple ranking in code, so the rest of the steps still run.
  if (FAKE) return fakeRank(candidates, wanted);
  const res = await paidFetch(
    "gemini_rank",
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
    {
      method: "POST",
      // A stalled ranking can't take the whole request with it (backend audit,
      // 23 Nov 2026): the list goes out in Feta's own order instead.
      signal: AbortSignal.timeout(25000),
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              nonVeg: { type: "ARRAY", items: { type: "INTEGER" } },
              ranked: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    index: { type: "INTEGER" },
                    verdict: { type: "STRING", enum: ["Worth a detour", "Good if you're nearby", "Skip unless"] },
                    skipUnless: { type: "STRING" },
                    because: { type: "STRING" },
                    serves: { type: "ARRAY", items: { type: "STRING" } },
                  },
                  required: ["index", "verdict", "because"],
                },
              },
            },
            required: ["ranked"],
          },
          thinkingConfig: { thinkingLevel: "low" },
        },
      }),
    },
  );
  if (!res.ok) throw new Error(`Gemini failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const text: string = data.candidates?.[0]?.content?.parts?.find((p: { text?: string }) => p.text)?.text ?? "{}";
  const parsed = JSON.parse(text) as { ranked?: Ranked[]; nonVeg?: number[] };
  // Places Gemini says are mainly meat or fish are dropped for vegetarians.
  const nonVeg = new Set(needsDietCheck(opts.taste.answers) && category === "food_drinks" ? (parsed.nonVeg ?? []) : []);
  const out = (parsed.ranked ?? []).filter(
    (r, i, all) => Number.isInteger(r.index) && r.index >= 0 && r.index < candidates.length && !nonVeg.has(r.index) && all.findIndex((x) => x.index === r.index) === i,
  ) as Ranked[] & { nonVeg?: string[] };
  out.nonVeg = [...nonVeg].filter((i) => candidates[i]).map((i) => candidates[i].place.id);
  return out;
}

// ---------- Building a card ----------

export function areaName(place: Place, city: City) {
  const parts = place.addressComponents ?? [];
  // Skip number-only names (block numbers in, say, Tokyo addresses) and
  // ones Google only has in another script (Arabic area names in Dubai).
  const readable = (t: string) => !/^[\d\s-]+$/.test(t) && !/[^\p{Script=Latin}\p{N}\p{P}\p{Zs}]/u.test(t);
  const pick = (type: string) => parts.find((p) => p.types?.includes(type) && readable(p.longText))?.longText;
  return pick("sublocality_level_1") ?? pick("neighborhood") ?? pick("sublocality") ?? pick("locality") ?? city.name;
}

function timeIn(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(iso));
}

// The live Google line, always ending in the unchanged words "Google Maps".
function googleLine(place: Place, when: When, city: City) {
  // Her list places: their own checked timings, so no Google words (30 Nov 2026).
  // Hours Google gave for one of hers keep Google's words.
  if (place.feta) return place.feta.hoursUnknown ? "Hours not available" : place.feta.hoursFromGoogle ? googleHoursLine(place, when, city) : listedLine(place, when, city);
  return googleHoursLine(place, when, city);
}
const listedLine = (place: Place, when: When, city: City) => googleHoursLine(place, when, city).replace(/ · checked on Google Maps$/, "");
function googleHoursLine(place: Place, when: When, city: City) {
  if (when === "tonight" && !tonightMeansNow(city) && place.currentOpeningHours?.openNow !== true) {
    const hours = hoursAhead(place, city);
    const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const until = hours && hours[1] < ALWAYS_OPEN ? ` until ${clock(hours[1])}` : "";
    return hours ? `Opens ${clock(hours[0])}${until} · checked on Google Maps` : "Open today · checked on Google Maps";
  }
  if (when === "tonight") {
    const close = place.currentOpeningHours?.nextCloseTime;
    const known = close && city.timeZone !== "UTC";
    return `Open now${known ? ` · closes ${timeIn(close, city.timeZone)}` : ""} · checked on Google Maps`;
  }
  const days = new Set((weeklyHours(place) ?? []).map(([d]) => d));
  const open = days.has(6) && days.has(0) ? "Open Sat and Sun" : days.has(6) ? "Open Saturday" : "Open Sunday";
  return `${open} · checked on Google Maps`;
}

// Matched chips are written by code from verified facts, never by the AI.
// With "Anywhere in <city>" there is no distance chip: kilometres from the
// city's centre point mean nothing to them.
function chips(c: Candidate, taste: Taste, city: City, wholeCity = false): string[] {
  // What a place searched for by name breaks comes first; a diet line there
  // replaces the usual diet chip.
  const out: string[] = [...(c.outside ?? [])];
  const diet = taste.answers.diet;
  const dietSaid = out.some((l) => l.startsWith("May not suit how you eat"));
  if (needsDietCheck(taste.answers) && isMainlyFoodOrDrink(c.place) && !dietSaid) {
    const confirmed = c.place.servesVegetarianFood === true && !c.place.feta?.vegUnconfirmed;
    if (diet === "jain") out.push("Jain: ask for no onion, garlic or root veg · not confirmed");
    else if (diet === "vegan") out.push("Vegan options · not confirmed, check with staff");
    else out.push(confirmed ? "Veg-friendly ✓" : "Veg options · not confirmed, check with staff");
  }
  // Google has no halal data, so it is never claimed, only flagged honestly.
  if (taste.answers.halal && c.place.types?.some((t) => t.includes("restaurant") || t.includes("food") || t === "cafe")) {
    out.push("Halal · not confirmed, check with staff");
  }
  // The ✓ only when the price is known to be in their range. Said as their
  // budget, not a price (user test, 24 Nov 2026: "£90+ ✓" on a £20 café read
  // as what it costs).
  if (spendRange(taste.answers) && isMainlyFoodOrDrink(c.place) && priceFit(c.place, taste.answers, city) === "fits") out.push("In your budget ✓");
  // A real catch, as a fact (founder, 29 Nov 2026, in place of "Skip unless…"):
  // it closes within the next 75 minutes.
  const close = c.place.currentOpeningHours?.nextCloseTime;
  if (close && tonightMeansNow(city) && city.timeZone !== "UTC" && new Date(close).getTime() - Date.now() < 75 * 60000) out.push(`Closes at ${timeIn(close, city.timeZone)}`);
  if (!wholeCity) out.push(tooFar(c.km, taste.answers) ? `${formatDistance(c.km, city.country)} away${c.outside?.length ? "" : " · a trip out"}` : `${formatDistance(c.km, city.country)} ✓`);
  return out;
}

// Booking brands only where they operate: District for tables in India.
// Elsewhere the card leads with the map, and the venue's own website.
function booking(kind: Kind, place: Place, city: City) {
  if (city.country !== "IN" || (kind !== "EAT" && kind !== "DRINK")) return null;
  const name = place.displayName?.text ?? "";
  const q = encodeURIComponent(name.includes(city.name) ? name : `${name} ${city.name}`);
  return { label: "Book on District", url: `https://www.district.in/search?q=${q}` };
}

function naverSearch(name: string, city: City) {
  return city.country === "KR" ? `https://map.naver.com/p/search/${encodeURIComponent(name)}` : undefined;
}

// A photo address already fetched, or a reference the phone fetches later.
function lazyPhoto(uri: string | null | undefined, name: string | undefined, credit?: { displayName: string; uri?: string }): Pick["photo"] {
  const base = { credit: credit?.displayName ?? "Google Maps", creditUri: credit?.uri };
  if (uri) return { uri, ...base };
  if (uri === undefined && name) return { uri: "", ref: photoRef(name), ...base };
  return null;
}

export function buildPick(
  c: Candidate,
  stored: StoredPick,
  opts: { taste: Taste; when: When; city: City; photo?: string | null; wholeCity?: boolean },
): Pick {
  const p = c.place;
  const name = p.displayName?.text ?? "This place";
  const best = bestPhoto(p);
  const credit = best?.authorAttributions?.[0];
  return {
    ...stored,
    name,
    area: areaName(p, opts.city),
    distanceKm: opts.wholeCity ? 0 : Math.round(c.km * 10) / 10,
    chips: chips(c, opts.taste, opts.city, opts.wholeCity),
    googleLine: googleLine(p, opts.when, opts.city),
    rating: p.rating,
    ratingCount: p.userRatingCount,
    mapsUri: p.googleMapsUri ?? `https://www.google.com/maps/place/?q=place_id:${p.id}`,
    // Coordinates, with the place ID: a name alone can open a different place.
    directionsUri: `https://www.google.com/maps/dir/?api=1&destination=${p.location ? `${p.location.latitude},${p.location.longitude}` : encodeURIComponent(name)}&destination_place_id=${p.id}`,
    book: booking(stored.kind, p, opts.city),
    website: p.websiteUri ?? null,
    naverUri: naverSearch(name, opts.city),
    country: opts.city.country,
    photo: p.feta ? (p.feta.picture ? { uri: p.feta.picture, ref: placePhotoRef(p.id), credit: "Their website" } : opts.photo ? { uri: opts.photo, credit: "Google Maps" } : { uri: "", ref: placePhotoRef(p.id), credit: "Google Maps" }) : lazyPhoto(opts.photo, best?.name, credit),
    morePhotos: (p.photos ?? [])
      .filter((ph) => ph.name !== best?.name)
      .slice(0, 7)
      .map((ph) => ({ uri: "", ref: photoRef(ph.name), credit: ph.authorAttributions?.[0]?.displayName ?? "Google Maps", creditUri: ph.authorAttributions?.[0]?.uri })),
    lat: p.location?.latitude,
    lng: p.location?.longitude,
    closesAt: p.currentOpeningHours?.nextCloseTime,
    hours: weeklyHours(p),
    type: p.primaryType,
    priceLevel: PRICE_LEVELS[p.priceLevel ?? ""],
  };
}

// Opening periods as [day, open minute, close minute] (a close after
// midnight counts as 24:00 + minutes), for checking a planned time.
// A place open around the clock (Google gives one period with no close) is
// open every day until the next day's end (audit, 24 Nov 2026: as one Sunday
// period, day plans and Plan a night thought it closed Tuesday to Saturday).
export const ALWAYS_OPEN = 48 * 60;
export function weeklyHours(p: Place): [number, number, number][] | undefined {
  const periods = p.regularOpeningHours?.periods;
  if (!periods?.length) return undefined;
  return periods.flatMap((pe): [number, number, number][] => {
    if (!pe.close) return [0, 1, 2, 3, 4, 5, 6].map((d) => [d, 0, ALWAYS_OPEN]);
    const open = (pe.open.hour ?? 0) * 60 + (pe.open.minute ?? 0);
    let close = (pe.close.hour ?? 0) * 60 + (pe.close.minute ?? 0);
    if (pe.close.day !== pe.open.day) close += 24 * 60;
    return [[pe.open.day, open, close]];
  });
}

// ---------- Event cards ----------

function eventWhen(e: EventInfo, today: string) {
  // Midnight means the listing gave only a date (events cached before this was read that way).
  if (e.time === "00:00") e = { ...e, time: "" };
  // A morning class today is "Today", not "Tonight".
  const dayName = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  // Several days: "Until Sun 30" once it's on, else "Fri 28 – Sun 30".
  if (e.endDate && e.endDate > e.date) return e.date <= today ? `Until ${dayName(e.endDate)}` : `${dayName(e.date)} – ${dayName(e.endDate)}`;
  const day = e.date === today ? (!e.time || Number(e.time.slice(0, 2)) < 17 ? "Today" : "Tonight") : dayName(e.date);
  if (!e.time) return day;
  const [h, m] = e.time.split(":").map(Number);
  return `${day} · ${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

export function buildEventPick(
  stored: StoredPick & { event: EventInfo },
  opts: { taste: Taste; city: City; today: string; venue: Place | null; photo?: string | null; wholeCity?: boolean },
): Pick {
  const e = stored.event;
  const limit = distanceLimitKm(opts.taste.answers);
  const km = opts.wholeCity ? undefined : e.distanceKm;
  const maxSpend = spendUpperBound(opts.taste.answers, opts.city);
  const chips = [eventWhen(e, opts.today), e.priceText && `${e.priceText}${maxSpend !== null && /\d/.test(e.priceText) ? " ✓" : ""}`, km !== undefined && `${formatDistance(km, opts.city.country)}${km <= limit ? " ✓" : " away"}`].filter(Boolean) as string[];
  const destination = e.venuePlaceId
    ? `destination=${encodeURIComponent(e.venueName)}&destination_place_id=${e.venuePlaceId}`
    : e.pin
      ? `destination=${e.pin.lat},${e.pin.lng}`
      : `destination=${encodeURIComponent(`${e.venueName}, ${opts.city.name}`)}`;
  // The venue's own cover photo: a visitor's photo is often their dinner,
  // not the stage (tester, 22 Nov 2026: a food plate on a concert card).
  const best = opts.venue?.photos?.[0];
  const credit = best?.authorAttributions?.[0];
  return {
    ...stored,
    name: e.title,
    area: e.venueName,
    distanceKm: km !== undefined ? Math.round(km * 10) / 10 : 0,
    chips,
    googleLine: "",
    mapsUri: opts.venue?.googleMapsUri ?? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${e.venueName}, ${opts.city.name}`)}`,
    directionsUri: `https://www.google.com/maps/dir/?api=1&${destination}`,
    book: { label: eventLinkLabel(e.site), url: e.url },
    naverUri: naverSearch(e.venueName, opts.city),
    country: opts.city.country,
    photo: e.picture ? { uri: e.picture, credit: "Their website" } : lazyPhoto(opts.photo, best?.name, credit),
    lat: opts.venue?.location?.latitude ?? e.pin?.lat,
    lng: opts.venue?.location?.longitude ?? e.pin?.lng,
  };
}

// ---------- Honest verdicts ----------

// The weakest pick in a set gets "Skip unless…" when there is a real,
// checkable compromise, worded from facts rather than left to the AI.
export function compromiseFor(c: Candidate, taste: Taste, when: When, city: City): string | null {
  const limit = distanceLimitKm(taste.answers);
  const close = c.place.currentOpeningHours?.nextCloseTime;
  if (when === "tonight" && tonightMeansNow(city) && close && new Date(close).getTime() - Date.now() < 75 * 60000) return "you can get there in the next hour";
  if (c.km > limit * 0.7) return `you're already near ${areaName(c.place, city)}`;
  if ((c.place.userRatingCount ?? 0) >= POPULAR_REVIEWS) return "you don't mind a crowd";
  return null;
}
