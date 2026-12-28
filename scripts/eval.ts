// The quality check (founder, 15 Nov 2026: "personalised suggestion is the
// product"). Runs realistic profiles through the same curation steps as the
// app (lib/server/curate.ts) against made-up places (test mode, ₹0) and
// checks that the picks match what each person chose and never break a
// hard rule. Every change to picks must pass: npm run eval.
//
// Live mode (EVAL_LIVE=1) runs the same profiles on real Google and Gemini
// for a final check before release (about ₹50; ask the founder first). In
// live mode the expectations that name test places are skipped.

import { asksQuestion, freshOptions, homePicks, plainReply, safeWebLink, shortWebReply, travelSite, tripDays, tripWide, webSearchFor, webSources, withDinner, withoutPromise } from "@/lib/ask-rules";
import { kindOfPlace } from "@/lib/place-words";
import type { Place } from "@/lib/server/places";
import { wholeSentences } from "@/lib/server/trip-plan";
import { buildItinerary } from "@/lib/server/itinerary";
import { parseRange, stayKind, stayRange } from "@/lib/stay-budget";
import { cleanRoute, savedDay, tripStart } from "@/lib/server/trip";
import { hotelPricesLink, stayDates, stayGuests } from "@/lib/trip-links";
import { EMPTY_ANSWERS, QUESTIONS, type Answers } from "@/lib/onboarding";
import { CUISINE_SEARCH, INTEREST_SEARCH, SIDE_SEARCH } from "@/lib/server/catalog";
import { searchCities } from "@/lib/server/cities";
import { becauseFor, curate, eventsFirst, KIND_MAX, listOrder, namedPlace, pickFrom, selectPicks } from "@/lib/server/curate";
import { cityCalendar, eventOver, eventPasses, landsOnSame, searchChip } from "@/lib/server/events";
import { activityHere, allIntents, planSearches, servesLabels, type Intent } from "@/lib/server/intents";
import { nearestFirst } from "@/lib/nearest";
import { FILTER_IDS, filterLabel } from "@/lib/filters";
import { applyHardFilters, applyTweaks, eventFits, eventsCanMeet, hostVenue, somewhereToGo, trustedRating, rulesBroken, dietOk, mainlyAvoided, notANightOut, distanceLimitKm, TRIP_OUT_KM, kindOf, mainlyMeat, mainlyNonVeg, popularCap, POPULAR_REVIEWS, weeklyHours, openTonight, type Candidate, type Category, type Pick, type Taste, type Tweak, type When } from "@/lib/server/picks";
import { planEvenings } from "@/lib/plan";
import { planIsOver, planNight, roomForOne, type NightPlace } from "@/lib/night-plan";
import { CATALOGUE, fakeDetails } from "@/lib/server/fake-places";
import { AT_A_BAR, forThingsToDo, inSentence, plainRead, readTaste } from "@/lib/server/taste-reader";
import { tasteFingerprint } from "@/lib/server/taste";
import { cuisinesFor, swipeCards } from "@/lib/swipes";
import { readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { anonDb, LimitReached, paidFetch, withCosts } from "@/lib/server/costs";
import { STYLES, brandPrice, lookProblem, pieceLink, shopLink, tooAlike } from "@/lib/style";
import { guessSearch, piecesMatch } from "@/lib/search";
import { cleanReading, isSentence, listFor, readByRules } from "@/lib/search-reading";
import { readSearch } from "@/lib/server/search-reader";
import { cityNamed } from "@/lib/server/cities";
import { originFromCity } from "@/lib/origin";
import { readSpots } from "@/lib/server/style";
import { listFit, listServes, TAG_IDS, vibeClash, vibeOf } from "@/lib/server/list-tags";
import { featuredToCheck } from "@/lib/server/engine";
import { creatorLink } from "@/lib/server/feta-places";
import { cityOf, factTags, googlePlaceId, listSource, minPriceOf, notionTags, ownWebsite, pinOf, POST_LINK } from "@/lib/server/notion-sync";
import { listPlace, parseTimings } from "@/lib/server/list-place";
import { notionEventLists } from "@/lib/server/notion-events";
import { leftNotice, limitNotice, resetTime } from "@/lib/limits";
import { scopeCounts, todayScope } from "@/lib/profile-scope";
import { shareSafe } from "@/lib/share-safe";
import { trustedEventLink } from "@/lib/event-links";
import { OUT, schemaJson } from "./schema";

const LIVE = process.env.EVAL_LIVE === "1";

type Persona = {
  name: string;
  city: string;
  category: Category;
  when?: When;
  searchedBefore?: string[][]; // what their recent sets searched, newest first
  answers: Partial<Answers>;
  yes?: string[];
  lines?: string[];
  loved?: string[]; // places they love, as Feta describes them
  tweaks?: Tweak[];
  notInto?: string[]; // Google types skipped as "Not into …"
  note?: string;
  dayPlan?: boolean;
  // Expectations.
  covers?: string[]; // intent ids that must be among the 8
  half?: boolean; // at least half of the 8 are for what they chose
  never?: RegExp; // test place names that must never show
  some?: RegExp; // at least one of these test places must show
  rule?: (name: string, primary: string) => string | null; // a hard rule, checked live too
  min?: number; // at least this many picks
  most?: Record<string, number>; // at most this many picks for one intent
  founder?: RegExp; // test places that are the founder's
  founderMin?: number; // at least this many of them show (the ones that fit come before Google's)
  local?: RegExp; // test places that are local favourites
  localMin?: number; // at least this many of them show
  fromLists?: string[]; // choices Feta's lists already serve, so not searched on Google
  featured?: RegExp; // test places a city guide features
  featuredMin?: number;
};

const base: Answers = { ...EMPTY_ANSWERS, distance: "ride_5km", spend: ["level_2", "level_3"], drinks: "sometimes" };
const noBar = (_: string, primary: string) => (/^(bar|pub|night_club|wine_bar|cocktail_bar|brewery)$/.test(primary) ? "a bar for someone who doesn't drink" : null);

const PERSONAS: Persona[] = [
  {
    name: "Founder: vegetarian in Bengaluru, loves Thai and Korean, typed SE Asian",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_thai", "cuisine_korean", "hole_in_wall"],
    lines: ["Also loves SE Asian"],
    covers: ["cuisine_thai", "cuisine_korean", "said_0"],
    half: true,
    never: /Gangnam BBQ|Kebab|Biryani|Smoke House|Coastal Catch|Wings|Pork/,
    some: /Lemongrass|Seoul Kitchen|Pho Saigon|Burma Lane/,
    rule: (n) => (/bbq|barbecue|kebab|biryani|steak|chicken|mutton|seafood|fish/i.test(n) ? "mainly meat or fish for a vegetarian" : null),
  },
  {
    // Founder, 21 Nov 2026: out with Feta, it showed a Taco Bell. A global
    // fast-food chain only when it's the only option.
    name: "Mexican tonight: Casa Taco, never a fast-food chain",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything" },
    note: "mexican",
    never: /Taco Bell/,
    some: /Casa Taco/,
  },
  {
    // Founder, 23 Nov 2026: her places show only when they're for something
    // the person chose ("why is a sports bar fitting a vegetarian?").
    name: "Curated layer: the founder's places for what they chose come first, and only those",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_thai", "cuisine_korean"],
    founder: /Go Native|Element Sattvik|Coastal Thali|Tiffin Roastery|Slice Theory|Seoul Kitchen|Gangnam BBQ/,
    covers: ["cuisine_thai", "cuisine_korean"],
    founderMin: 1, // Seoul Kitchen: Korean
    never: /Gangnam BBQ|Go Native|Element Sattvik|Coastal Thali|Tiffin Roastery|Slice Theory/, // meat-led, or nothing they chose
  },
  {
    name: "Lists first: Thai her lists already serve isn't searched on Google",
    answers: { spend: ["depends"] },
    city: "Bengaluru",
    category: "food_drinks",
    yes: ["cuisine_thai", "cuisine_korean"],
    local: /Lemongrass Thai Kitchen|Baan Siam/,
    localMin: 2,
    fromLists: ["cuisine_thai"],
    covers: ["cuisine_thai", "cuisine_korean"],
  },
  {
    name: "Local favourites that fit come before Google's",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_south_indian", "cuisine_italian", "cuisine_indo_chinese"],
    local: /Tiffin Roastery|Slice Theory|Brahmin Tiffin|Wok This Way/,
    localMin: 3,
    covers: ["cuisine_south_indian", "cuisine_italian", "cuisine_indo_chinese"],
  },
  {
    name: "Places a city guide features that fit come before Google's",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_south_indian", "cuisine_italian", "cuisine_indo_chinese"],
    featured: /Tiffin Roastery|Slice Theory|Brahmin Tiffin|Wok This Way/,
    featuredMin: 3,
    covers: ["cuisine_south_indian", "cuisine_italian", "cuisine_indo_chinese"],
  },
  {
    name: "Founder: 4 cuisines ticked and loves cafes: the cafes still shape the first set",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_thai", "cuisine_korean", "cuisine_italian", "cuisine_south_indian"],
    loved: ["Third Wave Coffee (coffee shop, mid-priced, ★4.5)", "Dyu Art Cafe (cafe, mid-priced, ★4.6)"],
    covers: ["cuisine_thai", "loved_0"],
    half: true,
    some: /Brew Lab|Quiet Pages|Tiffin Roastery/,
  },
  {
    // Founder, 19 Nov 2026: "i only wanna go somewhere in 5km" and got
    // places 10 km away "worth a short ride". Within 1 km, few fit: a short
    // list, never further.
    name: "Distance is a limit: within 1 km stays within 1 km, even when few fit",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything", distance: "closer_1km" },
    yes: ["cuisine_thai", "cuisine_korean"],
  },
  {
    // Founder, 19 Nov 2026: "if the choices in You are changed, is it
    // impacting the choices given?" Six cuisines, the first four searched
    // in the last set, then Korean turned on in You: Korean comes now.
    name: "A cuisine just turned on in You is searched in the very next set",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything" },
    yes: ["cuisine_south_indian", "cuisine_italian", "cuisine_north_indian", "cuisine_thai", "cuisine_mexican", "cuisine_korean"],
    searchedBefore: [["cuisine_south_indian", "cuisine_italian", "cuisine_north_indian", "cuisine_thai"]],
    covers: ["cuisine_korean", "cuisine_mexican"],
  },
  {
    // Founder's own test, 19 Nov 2026: she ticked only ₹1,500–3,000, the
    // bottom of the range dropped every cheaper veg place and left bars.
    name: "Spend: only a pricey level ticked still shows great cheaper places (the top is the limit)",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian", spend: ["level_4"] },
    yes: ["cuisine_south_indian"],
    covers: ["cuisine_south_indian"],
    some: /Tiffin Roastery|Vidyarthi Corner|Brahmin Tiffin Room/,
  },
  {
    name: "Vegetarian in London, Thai: strict abroad (no 'not sure' places)",
    city: "London",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_thai"],
    covers: ["cuisine_thai"],
    never: /Lemongrass|Seoul Kitchen|Chettinad/,
    some: /Baan Siam|Thai Basil|Pho Saigon/,
  },
  {
    name: "Pescatarian in London, Japanese and Middle Eastern",
    city: "London",
    category: "food_drinks",
    answers: { diet: "pescatarian" },
    yes: ["cuisine_japanese", "cuisine_middle_eastern"],
    covers: ["cuisine_japanese", "cuisine_middle_eastern"],
    never: /Smoke House|Wings|Kebab|Pork|Biryani|Gangnam/,
    rule: (n, p) => (/steak|barbecue|chicken|burger/.test(p) || /steak|bbq|kebab|chicken|burger|pork|beef/i.test(n) ? "meat for a pescatarian" : null),
  },
  {
    name: "Italian lover, eats everything: Italian leads but not 8 of 8",
    city: "London",
    category: "food_drinks",
    answers: { diet: "everything" },
    yes: ["cuisine_italian"],
    covers: ["cuisine_italian"],
    half: true,
  },
  {
    name: "Four cuisines: each gets a spot",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything" },
    yes: ["cuisine_mexican", "cuisine_japanese", "cuisine_bakery", "cuisine_indo_chinese"],
    covers: ["cuisine_mexican", "cuisine_japanese", "cuisine_bakery", "cuisine_indo_chinese"],
    half: true,
  },
  {
    name: "Small budget: nothing pricey",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything", spend: ["level_1"] },
    yes: ["dressed_up"],
    never: /Gilded Fork|Smoke House|Baan Siam|Sakura|Skyline/,
  },
  {
    // Founder, 19 Nov 2026: bars belong in Food & drinks, never Things to do;
    // karaoke nights come as events.
    name: "Things to do: karaoke, rooftops, board games, sports (no bars)",
    city: "Bengaluru",
    category: "experiences",
    answers: { interests: ["karaoke", "rooftops", "board_games", "games_sports"], drinks: "love_bars" },
    covers: ["interest_board_games", "interest_games_sports"],
    half: true,
    never: /Mic Drop|Lakeside Karaoke|Skyline Rooftop/,
    rule: noBar,
  },
  {
    name: "Food & drinks: into hidden bars and rooftops, so they're searched here",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything", interests: ["hidden_bars", "rooftops"], drinks: "love_bars", spend: ["level_3", "level_4"] },
    yes: ["cuisine_italian"],
    covers: ["interest_hidden_bars", "interest_rooftops", "cuisine_italian"],
    some: /The Hidden Door/,
  },
  {
    name: "Things to do, no alcohol: rooftops and comedy, no bars",
    city: "Bengaluru",
    category: "experiences",
    answers: { interests: ["rooftops", "comedy", "hidden_bars", "nightlife"], drinks: "no_alcohol" },
    covers: ["interest_comedy"],
    never: /Hidden Door|Pulse Club|Skyline|Copper Tap/,
    rule: noBar,
  },
  {
    name: "Things to do: loves a pottery studio and a comedy club, one interest (loved places shape to-do too)",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["outdoors"] },
    loved: ["Clay Studio (art studio, ★4.8)", "Laugh Lab (comedy club, ★4.6)"],
    covers: ["interest_outdoors", "loved_0", "loved_1"],
  },
  {
    name: "Quality: never a badly rated place or one with almost no reviews",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything" },
    yes: ["cuisine_bakery"],
    covers: ["cuisine_bakery"],
    never: /Sad Sweets/,
  },
  {
    name: "Quality, things to do: an address with 2 reviews is not a workshop",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["workshops"] },
    never: /Lakshmi Nilaya/,
  },
  {
    // Founder, 19 Nov 2026: no filler once they've shared anything; events
    // for what they're into lead things to do in the app.
    name: "Things to do, one interest: only what fits, nothing merely popular nearby",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["art_culture"] },
    covers: ["interest_art_culture"],
    never: /Strike Bowling|Escape Room|Mic Drop|Sunday Flea/,
  },
  {
    // Ask Feta test, 19 Nov 2026: live music brought a brewery as a thing to do.
    name: "Things to do, into live music: music venues, never a brewery or bar",
    city: "Bengaluru",
    category: "experiences",
    answers: { interests: ["live_music"], drinks: "love_bars" },
    never: /Copper Tap|Blue Note/,
    rule: noBar,
  },
  {
    // Founder's test, 19 Nov 2026: into karaoke and stand-up, things to do
    // tonight came back as bars.
    name: "Bengaluru tonight, into karaoke and stand-up: karaoke and comedy, no random bars",
    city: "Bengaluru",
    category: "experiences",
    answers: { interests: ["karaoke", "comedy"] },
    covers: ["interest_comedy"],
    never: /Blue Note|Skyline Rooftop|Dice & Dine|Mic Drop|Copper Tap/,
    rule: noBar,
  },
  {
    name: "Things to do, nothing chosen, tonight: evening things, not closed galleries or restaurants",
    city: "Bengaluru",
    category: "experiences",
    answers: {},
    min: 3,
    never: /Tiffin|Vidyarthi|Dosa/,
  },
  {
    name: "Nothing chosen yet: still 8 good places",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything" },
    min: 8,
  },
  {
    name: "Typed in You: into pickleball and stand-up (weekend)",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["art_culture"] },
    lines: ["Into pickleball", "Loves stand-up comedy nights"],
    covers: ["interest_art_culture", "said_0", "said_1"],
    some: /Smash Pickleball/,
  },
  {
    // Round 6: pottery took 5 of 8 and tea 4 of 8; no one thing passes 3
    // when they chose more than one.
    name: "Variety: Thai and Korean lover gets at most 3 Thai",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "everything" },
    yes: ["cuisine_thai", "cuisine_korean"],
    covers: ["cuisine_thai", "cuisine_korean"],
    most: { cuisine_thai: 3, cuisine_korean: 3 },
  },
  {
    // Founder, 21 Nov 2026: "never pottery, horse riding or cooking class".
    name: "Try something new: pottery and horse riding, chosen inside their groups",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["workshops", "class_pottery", "adventures", "adv_riding"] },
    covers: ["interest_class_pottery", "interest_adv_riding"],
    some: /Wheel and Kiln/,
  },
  {
    // Founder, 21 Nov 2026: hikes and adventures may be a trip out, saying so.
    name: "Horse riding at the weekend may be a trip out; nothing else may",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["adventures", "adv_riding", "art_culture"] },
    covers: ["interest_adv_riding"],
    some: /Ridge Trail Stables/,
  },
  {
    name: "Horse riding tonight stays within their distance",
    city: "Bengaluru",
    category: "experiences",
    answers: { interests: ["adventures", "adv_riding"] },
    never: /Ridge Trail Stables/,
  },
  {
    name: "A trip's day plan stays near the stay: horse riding 38 km away is no trip out (Varkala showed Kollam)",
    city: "Bengaluru",
    category: "experiences",
    when: "weekend",
    answers: { interests: ["adventures", "adv_riding"] },
    dayPlan: true,
    never: /Ridge Trail Stables/,
  },
  {
    name: "Day plan (Calicut-style trip day): sights, not only evening places",
    city: "Bengaluru",
    category: "experiences",
    answers: { interests: ["live_music"] },
    note: "beach and local culture",
    dayPlan: true,
    covers: ["plan_sights", "plan_heritage", "plan_outdoors"],
    some: /Sunset Beach|Old Fort/,
  },
  {
    name: "Day plan food: breakfast and local food as well as favourites",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_thai"],
    dayPlan: true,
    covers: ["plan_breakfast", "plan_local", "cuisine_thai"],
    some: /Morning Dosa House/,
  },
  {
    // Persona test, 23 Nov 2026: a vegetarian in Bengaluru chose South
    // Indian, Japanese, Korean and bakeries and typed Burmese, and got 8
    // bakeries in a row from the local favourites; South Indian and Korean
    // never showed and no banner said so.
    name: "Bengaluru vegetarian, five choices, local favourites mostly bakeries: every choice, bakeries a few",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_south_indian", "cuisine_japanese", "cuisine_korean", "cuisine_bakery"],
    lines: ["Also loves Burmese"],
    local: /Glen's|Lavonne|CakeBox|Corner House|Daily Crumbs|Sweet Chariot|Crumb Bakery|Sugar Spoon/,
    covers: ["cuisine_south_indian", "cuisine_japanese", "cuisine_korean", "cuisine_bakery", "said_0"],
    most: { cuisine_bakery: 2 },
    half: true,
  },
  {
    // Core rule audit, 23 Nov 2026: no alcohol drops bars in Food & drinks too.
    name: "Doesn't drink, Italian tonight: no bar, pub or brewery",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { drinks: "no_alcohol" },
    yes: ["cuisine_italian"],
    covers: ["cuisine_italian"],
    rule: noBar,
  },
  {
    // "Not into Thai restaurants" from a skip: never one again.
    name: "Skipped as not into Thai: no Thai place comes back",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_korean", "cuisine_italian"],
    notInto: ["thai_restaurant"],
    never: /Thai/,
  },
  {
    // Founder's test, 23 Nov 2026: someone who hadn't shared anything yet got
    // "Rhythm Riders Band for Hire" as a thing to do on Home.
    name: "Shared nothing yet, things to do: no band for hire or office",
    city: "Bengaluru",
    category: "experiences",
    answers: {},
    never: /Band for Hire/,
  },
  {
    // Persona test, 23 Nov 2026: a vegetarian traveller in Lisbon got fine
    // dining and meat-heavy places. Google says most Portuguese places serve
    // vegetarian food; their names (churrasqueira, marisqueira, bacalhau,
    // bifanas) say they're about meat or fish. Fine dining with no price on
    // Google is still above a mid-range budget.
    name: "Vegetarian traveller in Lisbon, local food: no churrasqueira or bacalhau, no fine dining over budget",
    city: "Lisbon",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_local", "cuisine_italian", "dressed_up"],
    covers: ["cuisine_local", "cuisine_italian"],
    never: /Churrasqueira|Marisqueira|Bacalhau|Bifanas|Alma Atelier|Gilded Fork/,
    some: /Jardim Verde/,
  },
  {
    name: "Asked in chat: rooftop dinner",
    city: "Bengaluru",
    category: "food_drinks",
    answers: { diet: "vegetarian" },
    yes: ["cuisine_south_indian"],
    note: "rooftop dinner",
    covers: ["asked", "cuisine_south_indian"],
    some: /Terrace Twelve|Skyline/,
  },
];

// Plan my evening (persona test, 23 Nov 2026: a bakery as dinner, a café
// as "something to do", a band for hire as a venue, tour companies'
// offices at 10 pm): plans built from a vegetarian's picks (South Indian
// and bakeries; live music, comedy and art), as the phone builds them.
const PLAN_FOOD: Persona = {
  name: "plan food",
  city: "Bengaluru",
  category: "food_drinks",
  answers: { diet: "vegetarian" },
  yes: ["cuisine_bakery", "cuisine_south_indian", "quiet_cafe"],
  local: /Glen's|Lavonne|CakeBox|Corner House|Daily Crumbs|Sweet Chariot|Crumb Bakery|Sugar Spoon/,
};
const PLAN_DO: Persona = { name: "plan do", city: "Bengaluru", category: "experiences", answers: { interests: ["live_music", "comedy", "art_culture"] }, yes: ["unwind"] };
const MEAL_TYPES = /restaurant$/;
const OFFICE = /agency|planner|office|consultant/;

async function planCheck() {
  const picksFor = async (p: Persona): Promise<Pick[]> => {
    const r = await run(p);
    return r.shown.map(({ candidate: c, ranked }) => ({
      placeId: c.place.id,
      kind: kindOf(c.place, p.category),
      verdict: ranked?.verdict ?? "Good if you're nearby",
      because: "",
      ...(c.intents?.length ? { serves: c.intents } : {}),
      name: c.place.displayName?.text ?? "?",
      area: "",
      distanceKm: c.km,
      chips: [],
      googleLine: "",
      mapsUri: "",
      directionsUri: "",
      book: null,
      photo: null,
      type: c.place.primaryType,
      lat: c.place.location?.latitude,
      lng: c.place.location?.longitude,
      hours: weeklyHours(c.place),
    }));
  };
  const [food, doing] = await Promise.all([picksFor(PLAN_FOOD), picksFor(PLAN_DO)]);
  // A Friday at 5 pm on the phone's clock.
  const plans = planEvenings(food as never, doing as never, "tonight", new Date(2026, 10, 27, 17, 0));
  const fails: string[] = [];
  if (!plans.length) fails.push("no plan at all");
  for (const plan of plans) {
    const [a, b] = plan.stops.map((s) => s.pick as unknown as Pick);
    const dinner = [a, b].find((s) => s.kind === "EAT");
    if (dinner && !MEAL_TYPES.test(dinner.type ?? "")) fails.push(`${dinner.name} (${dinner.type}) as dinner`);
    for (const s of [a, b]) {
      if (s.kind === "DO" && !s.type) fails.push(`${s.name}: no Google type, not a place to go`);
      if (s.kind === "DO" && OFFICE.test(s.type ?? "")) fails.push(`${s.name}: an office as something to do`);
      if (s.kind === "DO" && /cafe|coffee|bakery|restaurant/.test(s.type ?? "") && !(s.serves ?? []).some((id) => !id.startsWith("side_"))) fails.push(`${s.name}: a café as something to do`);
    }
  }
  const lines = plans.map((p) => p.stops.map((s) => `${s.time.getHours()}:${String(s.time.getMinutes()).padStart(2, "0")} ${s.pick.name} [${s.pick.kind} ${(s.pick as unknown as Pick).type}]`).join(" → "));
  return { fails, lines };
}

// A time zone where it's this hour now, so a check doesn't depend on when
// the eval runs (25 Nov 2026: at 9:40 am in Bengaluru, "Today" rightly left
// out bars that open at 6, and four evening personas failed).
function zoneAt(hour: number) {
  const off = ((hour - new Date().getUTCHours() + 36) % 24) - 12; // -12..11
  return off === 0 ? "UTC" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
}

async function run(p: Persona) {
  // The personas are written for the evening: their city at 8 pm.
  const city = { ...searchCities(p.city, 1)[0], timeZone: zoneAt(20) };
  const taste: Taste = {
    answers: { ...base, ...p.answers },
    lines: p.lines ?? [],
    own: p.lines ?? [],
    yes: p.yes ?? [],
    no: [],
    lovedPlaces: p.loved,
    ...(p.notInto ? { notInto: p.notInto } : {}),
  };
  const extra = await readTaste(taste, city, p.category);
  const found = await curate({
    taste,
    city,
    origin: { lat: city.lat, lng: city.lng },
    category: p.category,
    when: p.when ?? "tonight",
    tweaks: p.tweaks ?? [],
    note: p.note,
    exclude: new Set(),
    needsDiet: p.category === "food_drinks" && ["vegetarian", "vegetarian_eggs", "jain", "vegan"].includes(p.answers.diet ?? ""),
    need: 8,
    rotation: 0,
    searchedBefore: p.searchedBefore,
    extra,
    dayPlan: p.dayPlan,
    // Feta's lists in test mode: the made-up places the persona names are
    // "on a list", checked against the same hard filters before any search.
    favourites:
      p.founder || p.local || p.featured
        ? async () => {
            const label = (c: Candidate): Candidate | null => {
              const name = c.place.displayName?.text ?? "";
              return p.founder?.test(name)
                ? { ...c, fetaNote: "test" }
                : p.local?.test(name)
                  ? { ...c, local: true }
                  : p.featured?.test(name)
                    ? { ...c, featured: { guide: "Time Out", url: "https://www.timeout.com/test", searchHtml: "" } }
                    : null;
            };
            const onList = CATALOGUE.map((row, i) => [row[0], i] as const)
              .filter(([name]) => p.founder?.test(name) || p.local?.test(name) || p.featured?.test(name))
              .map(([, i]) => fakeDetails(`fake_${city.lat.toFixed(4)}_${city.lng.toFixed(4)}_${i}_c`)!);
            const passed = applyHardFilters(onList, { taste, category: p.category, when: p.when ?? "tonight", origin: { lat: city.lat, lng: city.lng }, exclude: new Set(), city });
            return { looked: passed.map((c) => label(c)!), mark: label };
          }
        : undefined,
  });
  const picked = pickFrom(found, { room: 8, small: false, popularCap: popularCap(taste) });
  const shown = picked.chosen.slice(0, picked.shown);
  const fails: string[] = [];
  const names = shown.map((c) => c.candidate.place.displayName?.text ?? "?");
  const covered = new Set(shown.flatMap((c) => c.candidate.intents ?? []));
  // "said_0", "loved_1": the first or second of what they typed or love
  // (those are named by what they are, not by number).
  const coverId = (id: string) => {
    const m = /^(said|loved)_(\d+)$/.exec(id);
    return m ? (found.intents.filter((i) => i.source === (m[1] === "said" ? "typed" : "loved"))[Number(m[2])]?.id ?? id) : id;
  };
  for (const id of p.covers ?? []) if (!covered.has(coverId(id))) fails.push(`nothing for ${id}`);
  const explicit = found.intents.filter((i) => i.explicit).map((i) => i.id);
  const isFor = (c: { intents?: string[] }) => (c.intents ?? []).some((id) => explicit.includes(id));
  const forChoices = shown.filter((c) => isFor(c.candidate)).length;
  // Half, or every one that passed the hard filters if there were fewer.
  const available = found.pool.filter(isFor).length;
  if (p.half && forChoices < Math.min(Math.ceil(shown.length / 2), available)) fails.push(`only ${forChoices} of ${shown.length} are for what they chose (${available} passed)`);
  if (!LIVE && p.never) for (const n of names) if (p.never.test(n)) fails.push(`showed ${n}`);
  if (!LIVE && p.some && !names.some((n) => p.some!.test(n))) fails.push(`none of ${p.some.source}`);
  if (p.min && shown.length < p.min) fails.push(`only ${shown.length} picks`);
  for (const [id, n] of Object.entries(p.most ?? {})) {
    const count = shown.filter((c) => c.candidate.intents?.includes(id)).length;
    if (count > n) fails.push(`${count} picks for ${id}, more than ${n}`);
  }
  for (const c of shown) {
    const why = p.rule?.(c.candidate.place.displayName?.text ?? "", c.candidate.place.primaryType ?? "");
    if (why) fails.push(`${c.candidate.place.displayName?.text}: ${why}`);
    if (taste.answers.diet === "vegetarian" && p.category === "food_drinks" && mainlyNonVeg(c.candidate.place)) fails.push(`${c.candidate.place.displayName?.text}: mainly meat or fish`);
    if (taste.answers.diet === "pescatarian" && mainlyMeat(c.candidate.place)) fails.push(`${c.candidate.place.displayName?.text}: meat`);
  }
  if (new Set(names).size !== names.length) fails.push("a place twice");
  // Curated places come before Google's (founder, 19 Nov 2026).
  const curated = shown.map((c) => c.candidate.fetaNote !== undefined || !!c.candidate.lovedBy || !!c.candidate.local || !!c.candidate.featured);
  if (curated.lastIndexOf(true) > curated.indexOf(false) && curated.includes(false)) fails.push("a Google place shown before a curated one");
  // Their distance is a limit (founder, 19 Nov 2026: within 5 km, got 10 km).
  // Only a hike or an adventure at the weekend may be a trip out.
  const tripOut = (c: { intents?: string[] }) => (p.when ?? "tonight") === "weekend" && found.intents.some((i) => i.def.far && c.intents?.includes(i.id));
  for (const c of shown) if (c.candidate.km > (tripOut(c.candidate) ? TRIP_OUT_KM : distanceLimitKm(taste.answers))) fails.push(`${c.candidate.place.displayName?.text}: ${c.candidate.km.toFixed(1)} km, beyond their ${distanceLimitKm(taste.answers)} km`);
  // No filler: once they've shared anything, each place is for something
  // they chose, said or love, or a curated place.
  if (explicit.length)
    for (const c of shown)
      if (!c.candidate.intents?.length && c.candidate.fetaNote === undefined && !c.candidate.lovedBy && !c.candidate.local && !c.candidate.featured)
        fails.push(`${c.candidate.place.displayName?.text}: filler, fits nothing they shared`);
  const feta = shown.filter((c) => c.candidate.fetaNote !== undefined).length;
  if (p.founderMin && feta < p.founderMin) fails.push(`only ${feta} of the founder's places`);
  const locals = shown.filter((c) => c.candidate.local).length;
  if (p.localMin && locals < p.localMin) fails.push(`only ${locals} local favourites`);
  for (const id of p.fromLists ?? []) if (!found.fromLists?.includes(id)) fails.push(`${id} searched on Google though her lists serve it`);
  const guides = shown.filter((c) => c.candidate.featured).length;
  if (p.featuredMin && guides < p.featuredMin) fails.push(`only ${guides} places featured in a guide`);
  // Very popular places beyond the cap only when nothing less known was left.
  const isPopular = (c: { place: { userRatingCount?: number } }) => (c.place.userRatingCount ?? 0) >= POPULAR_REVIEWS;
  const popular = shown.filter((c) => isPopular(c.candidate) && !isFor(c.candidate)).length;
  const lessKnownLeft = found.pool.filter((c) => !isPopular(c) && !shown.some((s) => s.candidate === c)).length;
  if (popular > popularCap(taste) && lessKnownLeft > 0) fails.push(`${popular} very popular places while ${lessKnownLeft} less-known ones were left`);
  const reasons = shown.map((c) => `${c.candidate.place.displayName?.text} [${c.candidate.place.primaryType}${c.candidate.place.servesVegetarianFood === undefined ? ", veg unknown" : ""}] ${(c.candidate.intents ?? []).join(" ")} — ${c.ranked?.because ?? ""}`);
  return { fails, names, forChoices, reasons, shown, missing: picked.missing.map((m) => m.label), searched: found.intents.map((i) => (found.fromLists?.includes(i.id) ? `${i.query} (from her lists)` : i.query)) };
}

// Every choice on screen has search words (lib/server/catalog.ts).
function catalogueGaps() {
  const gaps: string[] = [];
  for (const c of [...cuisinesFor("IN"), ...cuisinesFor("GB")]) if (!CUISINE_SEARCH[c.id]) gaps.push(`cuisine ${c.id}`);
  for (const o of QUESTIONS.find((q) => q.id === "interests")!.options) if (!INTEREST_SEARCH[o.id]) gaps.push(`interest ${o.id}`);
  const notSearched = ["familiar", "new_to_me"]; // novelty only nudges the ranking
  for (const card of swipeCards(base)) if (card.type === "pair") for (const s of [card.a, card.b]) if (!notSearched.includes(s.id) && !SIDE_SEARCH[s.id]) gaps.push(`card side ${s.id}`);
  return gaps;
}

async function main() {
  let failed = 0;
  const gaps = catalogueGaps();
  if (gaps.length) {
    failed++;
    console.log(`✗ Choices with no search words: ${gaps.join(", ")}`);
  } else console.log("✓ Every choice on screen has search words");
  // Admin's database check reads this list; a new migration must be in it.
  if (readFileSync(OUT, "utf8") !== schemaJson()) {
    failed++;
    console.log(`✗ ${OUT} is out of date with the migrations: run npm run schema`);
  } else console.log("✓ The database check knows every migration");
  // "Because you…" names only what the place serves (tester, 22 Nov 2026:
  // "hole-in-the-wall spots" from a vibe-card tap, "a dance class" on a choreographer).
  const thai = { id: "cuisine_thai", label: "Thai & SE Asian", reason: "Because you love Thai & SE Asian food.", query: "thai restaurant", def: { searches: [] }, explicit: true, source: "cuisine", food: true } satisfies Intent;
  const side = { id: "side_dressed_up", label: "A dressed-up dinner for an occasion", reason: "Because you picked a dressed-up dinner for an occasion.", query: "fine dining", def: { searches: [] }, explicit: false, source: "side", food: true } satisfies Intent;
  const reasonFails = [
    becauseFor([side]) !== "" && "a vibe card used as a reason",
    becauseFor([thai]) !== thai.reason && "Feta's own reason missing",
    becauseFor([]) !== "" && "a reason for a place that serves nothing they chose",
  ].filter(Boolean);
  if (reasonFails.length) {
    failed++;
    console.log(`✗ Reasons: ${reasonFails.join(", ")}`);
  } else console.log("✓ Reasons name only what a place serves");
  // "No stand-up comedy" never sits above a comedy night or a comedy club
  // (tester, 23 Nov 2026): an event shown, or a place whose Google type is
  // that thing, counts as found.
  const comedy = { id: "interest_comedy", label: "Stand-up comedy", reason: "Because you're into stand-up comedy.", query: "stand-up comedy club", def: INTEREST_SEARCH.comedy, explicit: true, source: "interest", food: false } satisfies Intent;
  const club = { place: { id: "club", displayName: { text: "Laugh Store" }, primaryType: "comedy_club", types: ["comedy_club"] }, km: 1, local: true, intents: [comedy.id] } as Candidate;
  const found = (pool: Candidate[]) => ({ pool, ranked: [], intents: [comedy], drops: { seen: 0, far: 0, price: 0, diet: 0, alcohol: 0, hours: 0, other: 0 } });
  const bannerFails = [
    pickFrom(found([]), { room: 8, small: false, popularCap: 2, taken: [comedy.id] }).missing.length && "says none found above a comedy night",
    pickFrom(found([club]), { room: 8, small: false, popularCap: 2 }).missing.length && "says none found above a comedy club",
    !pickFrom(found([]), { room: 8, small: false, popularCap: 2 }).missing.length && "says nothing when nothing was found",
  ].filter(Boolean);
  if (bannerFails.length) {
    failed++;
    console.log(`✗ Banner: ${bannerFails.join(", ")}`);
  } else console.log("✓ The banner says a choice found nothing only when nothing shown serves it");
  // The founder's Notion picks (29 Nov 2026): found on YouTube or Instagram
  // comes after her own places and before local favourites and Google; a
  // creator's link opens only that site's video or post; tags read clean.
  const plainClub = { ...club, place: { ...club.place, id: "plain", displayName: { text: "Punchline" } }, local: false } as Candidate;
  const creatorClub = { ...club, place: { ...club.place, id: "creator", displayName: { text: "The Joke Room" } }, local: false, foundOn: { site: "YouTube", url: "https://www.youtube.com/watch?v=abc123xyz" } } as Candidate;
  const notionOrder = pickFrom(found([plainClub, club, creatorClub]), { room: 8, small: false, popularCap: 2 }).chosen.map((c) => c.candidate.place.id).slice(0, 3).join();
  const notionFails = [
    notionOrder !== "creator,club,plain" && `order ${notionOrder}`,
    !creatorLink("YouTube", "https://www.youtube.com/shorts/dYUhlR0mIuM") && "a YouTube short is refused",
    !creatorLink("Instagram", "https://www.instagram.com/reel/C1abcDEF/") && "an Instagram reel is refused",
    creatorLink("YouTube", "https://www.youtube.com/@BingeAndRoam") && "a channel link is allowed",
    creatorLink("YouTube", "javascript:alert(1)//youtube.com/watch?v=abcdef") && "a script link is allowed",
    creatorLink("Instagram", "https://evil.example/instagram.com/p/abcdef") && "another site is allowed",
    factTags({ "Kid friendly": { select: { name: "Yes" } }, "Pet friendly": { select: { name: "Not sure" } }, "Good for a date": { select: { name: "No" } } }).join() !== "kid friendly" && "her yes/no columns: only a Yes becomes a tag",
    notionTags("South_Indian, dosa ,  filter coffee,dosa") .join() !== "south_indian,dosa,filter coffee" && `tags ${notionTags("South_Indian, dosa ,  filter coffee,dosa").join()}`,
  ].filter(Boolean);
  if (notionFails.length) {
    failed++;
    console.log(`✗ Notion picks: ${notionFails.join(", ")}`);
  } else console.log("✓ Notion picks: found on YouTube comes before local favourites and Google, links and tags are safe");
  // The limit's reset in their own time, with "tomorrow" when it is
  // (tester, 23 Nov 2026: "more from 6:30 pm" at 9 pm in Lisbon).
  const at = (iso: string) => new Date(iso).getTime();
  const resetFails = [
    resetTime("Europe/Lisbon", at("2026-11-23T12:00:00Z")) !== "6:30 pm" && `Lisbon at noon: ${resetTime("Europe/Lisbon", at("2026-11-23T12:00:00Z"))}`,
    resetTime("Europe/Lisbon", at("2026-11-23T21:00:00Z")) !== "tomorrow at 6:30 pm" && `Lisbon at 9 pm: ${resetTime("Europe/Lisbon", at("2026-11-23T21:00:00Z"))}`,
    resetTime("Asia/Kolkata", at("2026-11-23T12:00:00Z")) !== "midnight" && `Bengaluru: ${resetTime("Asia/Kolkata", at("2026-11-23T12:00:00Z"))}`,
    resetTime("Pacific/Auckland", at("2026-11-23T05:00:00Z")) !== "tomorrow at 7:30 am" && `Auckland at 6 pm: ${resetTime("Pacific/Auckland", at("2026-11-23T05:00:00Z"))}`,
  ].filter(Boolean);
  if (resetFails.length) {
    failed++;
    console.log(`✗ Limit reset: ${resetFails.join(", ")}`);
  } else console.log("✓ The daily limit's reset says tomorrow when it is");
  // A change in You searches again only for the list it touches (tester,
  // 23 Nov 2026: a new cuisine used a search for Things to do too).
  const you: Taste = { answers: { ...base, interests: ["comedy"] }, lines: ["Favourite food: Thai", "Into stand-up comedy"], lineKeys: ["cuisines", "interests"], yes: ["cuisine_thai"], no: [] };
  const plusKorean: Taste = { ...you, lines: ["Favourite food: Thai, Korean", "Into stand-up comedy"], yes: ["cuisine_thai", "cuisine_korean"] };
  const plusKaraoke: Taste = { ...you, answers: { ...you.answers, interests: ["comedy", "karaoke"] }, lines: ["Favourite food: Thai", "Into stand-up comedy and karaoke"] };
  const cheaper: Taste = { ...you, answers: { ...you.answers, spend: ["1"] } };
  const fp = tasteFingerprint;
  const fingerprintFails = [
    fp(you, "experiences") !== fp(plusKorean, "experiences") && "a new cuisine searches Things to do again",
    fp(you, "food_drinks") === fp(plusKorean, "food_drinks") && "a new cuisine doesn't search Food again",
    fp(you, "food_drinks") !== fp(plusKaraoke, "food_drinks") && "a new interest searches Food again",
    fp(you, "experiences") === fp(plusKaraoke, "experiences") && "a new interest doesn't search Things to do again",
    (fp(you, "food_drinks") === fp(cheaper, "food_drinks") || fp(you, "experiences") === fp(cheaper, "experiences")) && "a budget change doesn't search both",
  ].filter(Boolean);
  if (fingerprintFails.length) {
    failed++;
    console.log(`✗ Changes in You: ${fingerprintFails.join(", ")}`);
  } else console.log("✓ A change in You searches again only for the list it touches");
  // A pop-up running several days shows while it's on (founder, 22 Nov 2026).
  const tz = "Europe/London";
  const cal = cityCalendar(tz);
  const shift = (n: number) => new Date(new Date(`${cal.today}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
  const ev = (date: string, endDate?: string, url = "https://www.instagram.com/p/test") => ({ title: "Pop-up", venueName: "Shoreditch", date, ...(endDate ? { endDate } : {}), time: "", priceText: "", minPrice: null, url });
  const popFails = [
    !eventPasses(ev(shift(-2), shift(2)), { when: "tonight", timeZone: tz, maxSpend: null }) && "a pop-up on now is missing",
    eventPasses(ev(shift(-2)), { when: "tonight", timeZone: tz, maxSpend: null }) && "a past one-day event shows",
    eventPasses(ev(shift(-5), shift(-1)), { when: "tonight", timeZone: tz, maxSpend: null }) && "a pop-up that ended shows",
    // Tester, 23 Nov 2026: events with no date shown.
    eventPasses(ev(""), { when: "week", timeZone: tz, maxSpend: null }) && "an event with no date shows",
    eventPasses(ev("TBA", shift(3)), { when: "week", timeZone: tz, maxSpend: null }) && "an event with a made-up date shows",
    eventPasses(ev(`${cal.today}T19:00`), { when: "tonight", timeZone: tz, maxSpend: null }) && "an event with a malformed date shows",
    !eventOver(ev(shift(-1)), tz) && "a past event stays in Want to try",
    eventOver(ev(shift(-3), shift(1)), tz) && "a pop-up still on leaves Want to try",
  ].filter(Boolean);
  if (popFails.length) {
    failed++;
    console.log(`✗ Pop-ups: ${popFails.join(", ")}`);
  } else console.log("✓ A pop-up running several days shows while it's on, with an Instagram link");
  // Linking out to a ticket site is fine; reading or scraping it isn't
  // (CLAUDE.md). Dropping BookMyShow and District links left Bengaluru with
  // no events at all (persona re-test, 23 Nov 2026).
  const sourceFails = [
    !eventPasses(ev(cal.today, undefined, "https://in.bookmyshow.com/events/standup/ET001"), { when: "tonight", timeZone: tz, maxSpend: null }) && "a BookMyShow ticket link is dropped",
    // The Search chip shows the searches: plain words, not "site:" (tester, 23 Nov 2026).
    /site:/.test(searchChip([{ type: "google_search_result", result: [{ search_suggestions: "<a>site:district.in comedy</a>" }, { search_suggestions: "<a>comedy Bengaluru this weekend</a>" }] }])) && "a chip shows a site: search",
  ].filter(Boolean);
  if (sourceFails.length) {
    failed++;
    console.log(`✗ Event sources: ${sourceFails.join(", ")}`);
  } else console.log("✓ Events may link to ticket sites, and the Search chip reads as plain words");
  // Style brands (review, 22 Nov 2026): Mumbai H&M opened Australia, London
  // Uniqlo opened India, and "In your budget" showed with no price behind it.
  const link = (website: string, proof: string | null, c: string, cn: string) => shopLink({ name: "B", website }, { presence_url: proof }, c, cn).href;
  const brandFails = [
    link("https://www2.hm.com/en_au/index.html", "https://www2.hm.com/en_in/index.html", "IN", "India") !== "https://www2.hm.com/en_in/index.html" && "Mumbai H&M doesn't open India",
    /uniqlo\.com\/in/.test(link("https://www.uniqlo.com/in/en/", null, "GB", "United Kingdom")) && "London Uniqlo opens India",
    /zara\.com\/(in|my)\//.test(link("https://www.zara.com/in/", "https://www.zara.com/sg/", "MY", "Malaysia")) && "Malaysia Zara opens another country",
    link("https://www.uniqlo.com/", null, "PT", "Portugal") === "https://www.uniqlo.com/" && "Lisbon Uniqlo opens a site that picks the country itself",
    /mens-shirt/.test(shopLink({ name: "Allen Solly", website: "https://allensolly.abfrl.in/" }, { presence_url: "https://allensolly.abfrl.in/c/mens-shirt" }, "IN", "India", "women").href) && "a womenswear shopper gets a men's page",
    shopLink({ name: "B", website: "https://www.fabindia.com/", origin_country: "IN" }, { presence_url: null }, "IN", "India").href !== "https://www.fabindia.com/" && "a homegrown brand's own site is missing",
    brandPrice({ price_feel: "budget", sample_price: 2499, sample_currency: "INR", checked_date: null }, ["c1"], "INR").fit !== "above" && "a ₹2,499 piece passes an under-₹1,500 budget",
    brandPrice({ price_feel: "budget", sample_price: null, sample_currency: null, checked_date: null }, ["c1"], "INR").fit !== "explore" && "an unpriced brand claims a budget fit",
    brandPrice({ price_feel: null, sample_price: 40, sample_currency: "USD", checked_date: null }, ["c2"], "GBP").fit !== "above" && "a brand with no price level or local price is shown",
    !lookProblem({ id: "x", style: "indian-fusion", title: "Indo Indo Evening", why: "", pieces: [{ slot: "one-piece", name: "Indigo cotton kurta set" }, { slot: "shoes", name: "Tan leather kolhapuris" }] }, ["indian-fusion"]) && "a look titled \"Indo Indo Evening\" passes",
    // Looks in a set never share a main piece, except one they own (tester, 30 Nov 2026: "repetition in the recs")
    ((a, b) => !tooAlike(a, b) || tooAlike(a, b, ["Black straight trousers"]))(
      { id: "a", style: "minimal", title: "Clean lines", why: "", pieces: [{ slot: "top", name: "White linen shirt" }, { slot: "bottom", name: "Black straight trousers" }, { slot: "shoes", name: "White sneakers" }] } as Parameters<typeof tooAlike>[0],
      { id: "b", style: "streetwear", title: "Easy layers", why: "", pieces: [{ slot: "layer", name: "Olive bomber jacket" }, { slot: "top", name: "Grey graphic tee" }, { slot: "bottom", name: "Black straight trousers" }, { slot: "shoes", name: "Chunky trainers" }] } as Parameters<typeof tooAlike>[0],
    ) && "two looks sharing the same trousers pass as different (or ones sharing their own trousers don't)",
  ].filter(Boolean);
  const nightFails: (string | false)[] = [
    !notANightOut({ displayName: { text: "Simplifry | Vegan Cloud Kitchen" }, primaryType: "vegan_restaurant" } as never) && "a cloud kitchen passes",
    !notANightOut({ displayName: { text: "The Binge Town - Private Theatre Venues for Celebration" }, primaryType: "" } as never) && "a private theatre for hire passes",
    notANightOut({ displayName: { text: "Comedy Theatre" }, primaryType: "performing_arts_theater" } as never) && "a real theatre is dropped",
  ].filter(Boolean);
  // Plan a night: two dinners ticked is one dinner and a plain "second dinner" (persona re-test, 23 Nov 2026).
  const eat = (name: string, lat: number): NightPlace => ({ placeId: name, name, area: "", kind: "EAT", light: false, lat, lng: 77.6, mapsUri: "" });
  const two = planNight([eat("Koriken", 12.97), eat("Vilva Bhavan", 12.971)], 1, 18 * 60);
  if (two.stops.length !== 1 || !/second dinner/.test(two.problems[0]?.why ?? "")) nightFails.push("two dinners stacked in Plan a night");
  // Plan an outing at lunch: the meal is at lunchtime, never pushed to dinner (tester, 30 Nov 2026).
  const lunch = planNight([eat("Mavalli Tiffin Rooms", 12.95)], 1, 12 * 60 + 30);
  if (lunch.stops[0]?.at === undefined || lunch.stops[0].at > 13 * 60 + 30) nightFails.push(`a lunch outing put the meal at ${lunch.stops[0]?.at} instead of lunchtime`);
  // What they said beats a guess: a price word read from loved places is never searched (traveller, 23 Nov 2026).
  const plain = plainRead({ label: "Upscale Asian Fine Dining", query: "upscale asian fine dining restaurant", from: "loved" });
  if (plain.length !== 1 || /upscale|fine/i.test(plain[0].label + plain[0].query)) nightFails.push(`"Upscale Asian Fine Dining" kept its price words (${JSON.stringify(plain)})`);
  if (nightFails.length) {
    failed++;
    console.log(`✗ Places to go out: ${nightFails.join(", ")}`);
  } else console.log("✓ Cloud kitchens and places for hire are never picks");
  if (brandFails.length) {
    failed++;
    console.log(`✗ Style brands: ${brandFails.join(", ")}`);
  } else console.log("✓ Style brands link to their country's store and claim a budget fit only with a real price");
  const evening = await planCheck();
  if (evening.fails.length) failed++;
  console.log(`${evening.fails.length ? "✗" : "✓"} Plan my evening: dinner is a meal, something to do is a place to go`);
  for (const l of evening.lines) console.log(`    ${l}`);
  for (const f of evening.fails) console.log(`    ✗ ${f}`);
  // Ask Feta (two persona testers, 23 Nov 2026): what code checks in a chat answer.
  // What they ask for carries their diet: [diet, what they asked, where, how it's searched].
  const diet: [string, string, string, RegExp][] = [
    ["vegetarian", "local food", "PT", /^local food with vegetarian options$/],
    ["vegan", "dinner near Indiranagar", "IN", /^dinner near Indiranagar$/],
    ["vegetarian", "vegan brunch", "PT", /^vegan brunch$/],
    ["everything", "local food", "PT", /^local food$/],
  ];
  const askFails = [
    !asksQuestion("Happy to plan it. Are you after somewhere to eat and drink, something to do, or both?") && "a question isn't seen as one, so it gets no options",
    asksQuestion("Why not? Here are three places for tonight.") && "a reply that doesn't end on a question asks for options",
    withDinner([{ category: "food_drinks", note: "craft beer, veg and meat" }, { category: "experiences", note: "comedy" }], ["Plan my date night", "Both. Saturday. He eats meat and loves craft beer, I'm veg"])[0].meal !== "dinner" && "a date night's food search isn't a dinner",
    withDinner([{ category: "experiences", note: "live music" }], ["date night tonight"]).filter((s) => s.meal === "dinner").length !== 1 && "a date night with only something to do gets no dinner",
    withDinner([{ category: "food_drinks", note: "cocktails" }], ["date night, we already ate, just drinks"])[0].meal && "a date that's only drinks is made a dinner",
    plainReply('Want to try something else?\n\n\n<invoke name="x">\n</invoke>\n\n<invoke name="x"></invoke>') !== "Want to try something else?" && "tool-call markup shows in a chat reply",
    plainReply("Dinner at 8 <3 then drinks") !== "Dinner at 8 <3 then drinks" && "a chat reply's own words are cut",
    tripDays("3 days in Porto next month, what should I do?") !== 3 && "\"3 days in Porto\" isn't read as 3 days",
    tripDays("A week in Japan in April") !== 7 && "\"a week in Japan\" isn't read as 7 days",
    tripDays("two nights in Goa") !== 2 && "\"two nights in Goa\" isn't read as 2",
    tripDays("Is Porto rainy in December?") !== 0 && "a question about a place is read as a trip",
    tripDays("Is Kyoto worth a day?") !== 1 && "\"worth a day\" is read as a trip of 2 days or more",
    // Options belong only to the reply that asks for them (tester, 24 Dec 2026: "Yes, find one / No, thanks" under every reply).
    freshOptions(["Yes, find one", "No, thanks"], "Booked the ski school for 10 am. Gulmarg gets busy at Christmas.", [], "Thanks").length && "a reply that asks nothing keeps options",
    freshOptions(["Yes, find one", "No, thanks"], "Want me to find a ski school?", ["Yes, find one", "No, thanks"], "Yes, find one").length && "options already answered come back under the next reply",
    freshOptions(["Yes, find one", "No, thanks"], "Want me to find a ski school?", [], "What else is there?").length !== 2 && "a new question loses its options",
    !/i === lastAssistant/.test(readFileSync("app/api/ask/route.ts", "utf8")) && "Ask's older replies go back to the model with their options",
    // "Show them again" on an earlier reply re-runs its own searches, adds no chat message, and never carries Home refs (tester, 24 Dec 2026).
    !/Show them again/.test(readFileSync("components/Ask.tsx", "utf8")) && "an earlier chat reply's places can't be shown again",
    !/if \(again\) return Response\.json[\s\S]*chat_messages"\)\.insert/.test(readFileSync("app/api/ask/route.ts", "utf8")) && "\"Show them again\" adds a new chat message",
    !/near: null, instead: null/.test(readFileSync("app/api/ask/route.ts", "utf8")) && "a kept chat search carries the day's Home refs",
    // A chat search on a trip reaches across the place (tester, 24 Dec 2026: ski lessons in Gulmarg "more than 15 km away").
    !tripWide({ source: "city", city: { id: "srinagar" } }, "bengaluru") && "ski lessons in Gulmarg on a trip keep the everyday 15 km",
    !tripWide({ source: "city", city: { id: "london" } }, "bengaluru") && "dinner in London on a trip keeps the everyday 15 km (founder: wider everywhere)",
    tripWide({ source: "city", city: { id: "bengaluru" } }, "bengaluru") && "a search at home reaches a day trip out",
    tripWide({ source: "area", city: { id: "bengaluru" } }, "bengaluru") && "a search near an area at home reaches a day trip out",
    shortWebReply("Thevar's tasting menu is about S$268. That's from their site. Prices can change. Book ahead. It fills up on weekends. Ask for the counter.").split(/(?<=\.)\s+/).length !== 4 && "a web answer in Ask runs past 4 sentences",
    shortWebReply("About Rs. 500 a head. It's from LBB. Prices change.") !== "About Rs. 500 a head. It's from LBB. Prices change." && "\"Rs. 500\" is cut as a sentence in a web answer",
    withoutPromise("Looking for beginner ski lessons in Gulmarg. They'll show just below.") !== "Looking for beginner ski lessons in Gulmarg." && "a chat reply says places will show when none were found",
    withoutPromise("Here are a few spots for tonight.") !== "" && "\"Here are a few\" stays when nothing was found",
    withoutPromise("Gulmarg gets busy at Christmas, so book early.") !== "Gulmarg gets busy at Christmas, so book early." && "advice is cut from a reply that found nothing",
    // Web search in Ask (founder, 24 Dec 2026): a source shows only if it is a safe web page its search really read.
    !safeWebLink("https://thevar.sg/menu/") && "a plain web page can't be a chat source",
    safeWebLink("javascript:alert(1)") && "a script link can be a chat source",
    safeWebLink("data:text/html,hi") && "a data link can be a chat source",
    safeWebLink("https://user:pass@example.com/") && "a link with sign-in details can be a chat source",
    safeWebLink("http://127.0.0.1/admin") && "an address on a private network can be a chat source",
    safeWebLink("http://localhost:3000/") && "the phone's own address can be a chat source",
    safeWebLink("https://example.com/out?u=https%3A%2F%2Fevil.example") && "a redirect carrying another address can be a chat source",
    webSources(["https://made-up.example/price"], [{ url: "https://thevar.sg/menu/" }]).length !== 0 && "a link the model made up shows as a chat source",
    webSources(["https://www.timeout.com/singapore/x"], [{ url: "https://timeout.com/singapore/x/" }])[0]?.site !== "timeout.com" && "a trusted page the search read isn't shown as a chat source",
    webSources(["https://randomblog.example.com/thevar"], [{ url: "https://randomblog.example.com/thevar" }]).length !== 0 && "a site Feta doesn't trust shows as a chat source (founder: trusted sites only)",
    webSources(["https://www.booking.com/hotel/in/x.html"], [{ url: "https://www.booking.com/hotel/in/x.html" }]).length !== 1 && "a booking site the search read isn't shown as a chat source",
    !travelSite("https://www.makemytrip.com/flights/") && "a travel site can't be a chat source",
    !travelSite("https://www.google.com/travel/flights?q=x") && "Google Flights can't be a chat source",
    travelSite("https://www.google.com/search?q=x") && "a Google search page can be a chat source",
    travelSite("https://booking.com.evil.example/") && "a look-alike of a booking site can be a chat source",
    travelSite("https://www.booking.com/out?u=https%3A%2F%2Fevil.example") && "a redirect on a booking site can be a chat source",
    webSources(["javascript:alert(1)"], [{ url: "javascript:alert(1)" }]).length !== 0 && "an unsafe page the search read shows as a chat source",
    webSources(["timeout.com", "lbb.in", "dice.fm", "ra.co", "klook.com"].map((x) => `https://${x}/a`), ["timeout.com", "lbb.in", "dice.fm", "ra.co", "klook.com"].map((x) => ({ url: `https://${x}/a` }))).length > 4 && "more than 4 sources show under a chat reply",
    webSearchFor("What is the cost per person for the tasting menu at Thevar in Singapore?") !== "on" && "a price question in Ask isn't always looked up on the web",
    webSearchFor("Flights Bengaluru to Srinagar late December, roughly how much?") !== "on" && "a flight question in Ask isn't always looked up on the web",
    webSearchFor("Plan my date night") !== "auto" && "a date night in Ask always runs a web search",
    !/veniceJsonWeb</.test(readFileSync("app/api/ask/route.ts", "utf8")) && "Ask Feta's chat reply doesn't have web search on",
    /enable_web_search/.test(readFileSync("lib/server/trip-plan.ts", "utf8") + readFileSync("lib/server/trip-edit.ts", "utf8")) && "web search is on outside Ask Feta's chat reply",
    kindOfPlace("portuguese_restaurant") !== "Portuguese restaurants" && "a people loses its capital in a skip reason",
    kindOfPlace("south_indian_restaurant") !== "South Indian restaurants" && "\"South Indian\" loses its capitals",
    kindOfPlace("vegan_restaurant") !== "vegan restaurants" && "\"vegan\" is capitalised like a people",
    kindOfPlace("seafood_restaurant") !== "seafood restaurants" && "\"seafood\" is capitalised",
    withDinner([{ category: "food_drinks", note: "cheap eats" }], ["something cheaper tonight"])[0].meal && "an everyday search is made a dinner",
    ...diet.map(([d, note, country, want]) => {
      const [c] = searchCities(country === "IN" ? "Bengaluru" : "Lisbon", 1);
      const q = allIntents({ answers: { ...base, diet: d }, lines: [], own: [], yes: [], no: [] }, { category: "food_drinks", city: c, tweaks: [], note, rotation: 0 }).find((i) => i.id === "asked")?.query ?? "";
      return !want.test(q) && `a ${d} asking for "${note}" in ${c.name} is searched as "${q}"`;
    }),
    // Founder, 26 Nov 2026: vegetarians saw only veg-only places, as every
    // cuisine was searched as "vegetarian <cuisine>".
    allIntents({ answers: { ...base, diet: "vegetarian" }, lines: [], own: [], yes: ["cuisine_north_indian", "cuisine_chinese"], no: [] }, { category: "food_drinks", city: searchCities("Bengaluru", 1)[0], tweaks: [], rotation: 0 }).filter((i) => i.source === "cuisine").some((i) => /vegetarian/i.test(i.query ?? "")) || !allIntents({ answers: { ...base, diet: "vegetarian" }, lines: [], own: [], yes: ["cuisine_north_indian"], no: [] }, { category: "food_drinks", city: searchCities("Bengaluru", 1)[0], tweaks: [], rotation: 0 }).some((i) => i.source === "cuisine") && "a vegetarian in India has \"vegetarian\" in their searches, so only veg-only places come back",
  ].filter(Boolean);
  if (askFails.length) {
    failed++;
    console.log(`✗ Ask Feta: ${askFails.join(", ")}`);
  } else console.log("✓ Ask Feta: a question comes with answers to tap, an ask carries their diet, a date night includes dinner");
  // Trip day plans (traveller in Lisbon, 23 Nov 2026): began at a time
  // already past, missed the castle, stopped at tour-company offices, a pub
  // by day and a park at 9:30 pm, two branches of one bakery, no way home.
  const allWeek: [number, number, number][] = [0, 1, 2, 3, 4, 5, 6].map((d) => [d, 0, 24 * 60]);
  const stop = (name: string, kind: "EAT" | "DRINK" | "DO", type: string, serves: string[] = []) =>
    ({ placeId: name, name, kind, type, serves, hours: allWeek, lat: 38.71, lng: -9.14, verdict: "Good if you're nearby", because: "", area: "", distanceKm: 1, chips: [], googleLine: "", mapsUri: "", directionsUri: "", book: null, photo: null }) as unknown as Parameters<typeof buildItinerary>[0][number];
  const dayPicks = [
    stop("Lisbon Walking Tours", "DO", "tour_agency", ["plan_sights"]),
    stop("Yellow Tuk Tuk Tours", "DO", "tourist_attraction", ["plan_sights"]),
    stop("The Irish Pub", "DO", "pub"),
    stop("Parque Eduardo VII", "DO", "park", ["plan_outdoors"]),
    stop("Manteigaria Chiado", "EAT", "bakery"),
    stop("Manteigaria Baixa", "EAT", "bakery"),
    stop("Tasca do Bairro", "EAT", "restaurant"),
    stop("Cervejaria Nova", "EAT", "restaurant"),
    stop("Casa do Fado", "DO", "performing_arts_theater"),
    stop("Museu do Azulejo", "DO", "museum"),
    stop("Castelo de São Jorge", "DO", "castle", ["plan_sights"]),
    stop("Pastelaria Doce", "EAT", "cafe"),
    stop("Taberna Velha", "EAT", "restaurant"),
  ];
  const startsAt = (t: string) => {
    const [, h, m, ap] = /^(\d+):(\d+) (am|pm)$/.exec(t) ?? [];
    return ((Number(h) % 12) + (ap === "pm" ? 12 : 0)) * 60 + Number(m);
  };
  const plan = buildItinerary(dayPicks, { start: "2026-11-28", days: 2, place: "Lisbon", from: 14 * 60, hotel: { lat: 38.72, lng: -9.15 } });
  const planStops = plan.days.flatMap((d) => d.stops.map((s) => ({ ...s, day: d.date })));
  const chainNames = planStops.filter((s) => /Manteigaria/.test(s.pick.name)).length;
  const dayFails = [
    planStops.some((s) => s.day === "2026-11-28" && startsAt(s.time) < 14 * 60) && "today's plan starts before now",
    planStops.some((s) => /Tours/.test(s.pick.name)) && "a tour-company office is a stop",
    planStops.some((s) => s.pick.type === "pub" && startsAt(s.time) < 18 * 60) && "a pub by day",
    planStops.some((s) => s.pick.type === "park" && startsAt(s.time) >= 17 * 60) && "a park after dark",
    chainNames > 1 && "two branches of one chain",
    !plan.days[0].stops.some((s) => /Castelo/.test(s.pick.name)) && "the castle (a top sight) left out of the first day",
    plan.days.some((d) => d.stops.length && !d.back) && "a day doesn't end back at the hotel",
    // Trips (testers, 26 Nov 2026): a stay budget from ₹500 a night, as a range;
    // no dates means a typical week from next week, never today.
    stayRange("INR").floor !== 500 && "a night's stay can't be set from ₹500",
    ...["EUR", "USD", "GBP", "JPY"].map((cur) => !/^[125]0*$/.test(String(stayRange(cur).floor)) && `an odd lowest stay budget (${cur} ${stayRange(cur).floor})`),
    !/hostel|guesthouse/.test(stayKind(1500, "INR")) && "₹1,500 a night searches for more than a hostel or guesthouse",
    !/luxury/.test(stayKind(40000, "INR")) && "₹40,000 a night doesn't search for luxury",
    parseRange("500-3000", "INR")?.max !== 3000 && "a range kept on the trip isn't read back",
    tripStart(null, "Asia/Kolkata", new Date("2026-11-27T10:00:00Z")) !== "2026-12-04" && "a trip with no dates starts today, not a typical week from next week",
    tripStart("2027-01-10", "Asia/Kolkata", new Date("2026-11-27T10:00:00Z")) !== "2027-01-10" && "a trip's own start date isn't kept",
    cleanRoute({ cities: [{ name: "Goa", nights: 4, areas: [{ name: "North Goa", why: "beaches and nightlife" }, { name: "South Goa", why: "quiet" }], base: "Anjuna" }] }).cities[0].base !== "Anjuna" && "the area chosen to stay in is lost from the route",
    // A stop keeps its place on the map, so its photo shows on the route (testers, 23 Dec 2026); nothing else is kept as one.
    cleanRoute({ cities: [{ name: "Kochi", nights: 2, placeId: "ChIJv8a-SlENCDsRkkGEpcqC1Qs" }] }).cities[0].placeId !== "ChIJv8a-SlENCDsRkkGEpcqC1Qs" && "a route stop loses its place on the map",
    "placeId" in cleanRoute({ cities: [{ name: "Kochi", nights: 2, placeId: "https://example.com/x y" }] }).cities[0] && "a route stop keeps something that isn't a place ID",
    // A trip day keeps why each stop is there, and an empty day says why (testers, 23 Dec 2026: "it's not showing what why?").
    (() => {
      const withWhy = { ...dayPicks[10], because: "Because you chose Culture and history" };
      const kept = savedDay(buildItinerary([withWhy], { start: "2026-11-28", days: 1, place: "Lisbon" }).days[0]);
      const mondaysOnly = { ...dayPicks[9], hours: [[1, 0, 24 * 60]] as [number, number, number][] };
      const sat = buildItinerary([mondaysOnly], { start: "2026-11-28", days: 1, place: "Lisbon", hotel: { lat: 38.72, lng: -9.15 } }).days[0];
      return kept.stops[0]?.because !== "Because you chose Culture and history" ? "a trip day forgets why a stop is there" : (sat.stops.length || !/open on Saturdays/.test(sat.why ?? "")) && "an empty trip day doesn't say why";
    })(),
    // A stay's "Check prices" opens Google Hotels for that stop's own nights and people (testers, 23 Dec 2026); never a price of Feta's.
    (() => {
      const trip = { start_date: "2027-03-10", who: "partner", cities: [{ nights: 2 }, { nights: 3 }] };
      const d = stayDates(trip, 1, "2027-01-01");
      const url = hotelPricesLink("Casa Test", "Fort Kochi, Kochi", d, stayGuests(trip.who));
      return (
        (d?.checkin !== "2027-03-12" || d?.checkout !== "2027-03-15") ? "a stay's dates aren't that stop's nights" :
        !url.startsWith("https://www.google.com/travel/hotels?") || !url.includes("checkin=2027-03-12") || !url.includes("adults=2") || !url.includes("Casa+Test") ? "Check prices doesn't open Google Hotels for the stay, dates and people" :
        stayDates({ ...trip, start_date: null }, 0, "2027-01-01") !== null || stayDates(trip, 0, "2027-06-01") !== null ? "a trip with no dates (or past ones) gets made-up dates" :
        stayGuests("friends") !== null && "friends get a guessed number of people"
      );
    })(),
  ].filter(Boolean);
  if (dayFails.length) {
    failed++;
    console.log(`✗ Day plans: ${dayFails.join(", ")}`);
  } else console.log("✓ Day plans start from now, lead with the sights, end at the hotel, and skip offices, pubs by day, parks after dark and repeat chains");
  // Core rules from CLAUDE.md that had no check (founder, 23 Nov 2026: "it
  // doesn't remember the core logic all the time"). Each breaks loudly here.
  const pl = (name: string, primaryType = "restaurant", veg: boolean | null = true) => ({ id: name, displayName: { text: name }, primaryType, types: [primaryType], servesVegetarianFood: veg }) as never;
  const withDiet = (d: string, extra: Partial<Answers> = {}) => ({ ...EMPTY_ANSWERS, diet: d, ...extra }) as Answers;
  const evPick = (id: string, serves: string) => ({ stored: { placeId: id, serves: [serves] } });
  const coreFails = [
    // Diets
    dietOk(pl("Pork Belly House"), withDiet("everything", { avoid: ["pork"] } as Partial<Answers>), "GB") && !mainlyAvoided(pl("Pork Belly House"), ["pork"]) && "no pork: a pork place passes",
    !mainlyAvoided(pl("Hawksmoor", "steak_house"), ["beef"]) && "no beef: a steak house passes",
    dietOk(pl("Smokehouse BBQ", "barbecue_restaurant"), withDiet("vegan"), "GB") && "vegan: a barbecue place passes",
    dietOk(pl("Kebab Corner"), withDiet("jain"), "IN") && "Jain: a kebab place passes",
    !rulesBroken({ ...(pl("Kebab Corner") as object), location: { latitude: 12.97, longitude: 77.6 } } as never, { taste: { answers: withDiet("vegetarian"), lines: [], yes: [], no: [] } as unknown as Taste, category: "experiences", when: "weekend", origin: { lat: 12.97, lng: 77.6 }, exclude: new Set(), city: searchCities("Bengaluru", 1)[0], anyHours: true, foodDrinkOk: () => true }).some((b) => b.why === "diet") && "a meat place under things to do skips the diet",
    !dietOk(pl("Udupi Grand", "south_indian_restaurant", null), withDiet("vegetarian"), "IN") && "vegetarian in India: a place with no answer is dropped",
    dietOk(pl("Trattoria Roma", "italian_restaurant", null), withDiet("vegetarian"), "GB") && "vegetarian abroad: a place with no answer passes",
    // Home's Eat and Do read as one outing (tester, 26 Nov 2026: 18 km apart)
    nearestFirst([{ placeId: "far", lat: 13.1, lng: 77.6 }, { placeId: "near", lat: 12.971, lng: 77.601 }] as never, { placeId: "eat", lat: 12.97, lng: 77.6 } as never)[0].placeId !== "near" && "the thing to do nearest the dinner isn't first",
    nearestFirst([{ placeId: "best", lat: 12.98, lng: 77.6 }, { placeId: "nearer", lat: 12.9701, lng: 77.6 }] as never, { placeId: "eat", lat: 12.97, lng: 77.6 } as never)[0].placeId !== "best" && "the best thing to do loses its place though it's already close",
    // Ask Feta knows Home's picks (tester, 26 Nov 2026), by ref and Feta's own words only
    homePicks([{ ref: "eat1", placeId: "a", kind: "EAT", serves: ["cuisine_thai"], lat: 12.97, lng: 77.6 }, { ref: "x9", placeId: "b" }, { ref: "do1", placeId: "c", kind: "EVENT", name: "Pizza class", lat: 13.1, lng: 77.6 }]).map((p) => p.ref).join() !== "eat1,do1" && "Ask takes a Home pick with a made-up ref",
    "name" in (homePicks([{ ref: "do1", placeId: "c", name: "Pizza class" }])[0] ?? {}) && "a Home pick's name reaches Ask's chat model",
    "priceLevel" in (homePicks([{ ref: "eat1", placeId: "a", priceLevel: 3 }])[0] ?? {}) && "a Home pick's Google price level reaches Ask's chat model",
    servesLabels({ answers: { ...EMPTY_ANSWERS }, lines: [], own: [], yes: ["cuisine_thai"], no: [] } as unknown as Taste, searchCities("Bengaluru", 1)[0])("cuisine_thai") === null && "Ask can't say what a Home pick was for",
    // Rooftops chosen under things to do are searched there (founder, 26 Nov 2026)
    !allIntents({ answers: { ...EMPTY_ANSWERS, interests: ["live_music", "rooftops"] }, lines: [], yes: [], no: [] } as Taste, { category: "experiences", city: searchCities("Bengaluru", 1)[0], tweaks: [], rotation: 0 }).some((i) => i.id === "interest_rooftops") && "Rooftops chosen under things to do isn't searched there",
    !somewhereToGo({ ...(pl("Skyline Rooftop", "bar") as object), types: ["bar"] } as never, "experiences", { drinkOk: () => true }) && "a rooftop bar found for Rooftops is dropped from things to do",
    somewhereToGo({ ...(pl("Corner Pub", "pub") as object), types: ["pub"] } as never, "experiences", { drinkOk: () => false }) && "a bar not chosen gets into things to do",
    // Ratings weighed by how many gave them (founder, 26 Nov 2026)
    !((trustedRating({ rating: 4.3, userRatingCount: 37900 }) ?? 0) > (trustedRating({ rating: 5, userRatingCount: 28 }) ?? 9)) && "5.0 from 28 reviews beats 4.3 from 37,900",
    // One loved place never takes every search (testers, 26 Nov 2026)
    (() => {
      const mk = (id: string, source: "loved" | "cuisine"): Intent => ({ id, label: id, reason: "", query: id, def: { searches: [id] }, explicit: true, source, food: true });
      const picked = planSearches([mk("loved_a", "loved"), mk("loved_b", "loved"), mk("loved_c", "loved"), mk("loved_d", "loved"), mk("cuisine_thai", "cuisine"), mk("cuisine_korean", "cuisine")], { category: "food_drinks", when: "tonight" });
      const ids = JSON.stringify(picked);
      return !(ids.includes("cuisine_thai") && ids.includes("cuisine_korean")) && "places they love crowd out their cuisines";
    })(),
    // Limits never mention money
    ...(["picks", "kept", "style", "ask"] as const).map((w) => /[₹$€£]|money|budget|credit|cost|spend|rupee/i.test(limitNotice(w, "Asia/Kolkata")) && `limit text "${w}" mentions money`),
    ...[0, 1, 3].map((n) => /[₹$€£]|money|budget|credit|cost|spend|rupee/i.test(leftNotice(n, "Europe/Lisbon")) && `searches-left text mentions money (${n})`),
    // An event link that redirects away from the event is wrong (founder, 23 Nov 2026: GoOut)
    landsOnSame("https://goout.net/en/bread-hot-wine/szabcde/", "https://goout.net/en/prague/events/") && "a link that lands on a listings page counts as the event",
    !landsOnSame("https://goout.net/en/bread-hot-wine/szabcde/", "https://goout.net/cs/bread-hot-wine/szabcde/") && "a link that lands on the same event in another language is dropped",
    // Tastings in Prague start with beer (founder, 23 Nov 2026)
    !/beer/.test(allIntents({ answers: { ...EMPTY_ANSWERS, interests: ["tastings"] }, lines: [], yes: [], no: [] } as Taste, { category: "experiences", city: searchCities("Prague", 1)[0], tweaks: [], rotation: 0 }).find((i) => i.id === "interest_tastings")?.query ?? "") && "Tastings in Prague don't start with beer",
    // Diet never on anything shareable
    /vegetarian|vegan|jain/i.test(JSON.stringify(shareSafe({ title: "Tonight", stops: [{ placeId: "a", kind: "EAT", because: "Because you asked for vegetarian dinner near Alfama." }, { placeId: "b", kind: "DO", because: "Because you love comedy." }] }))) && "a shared plan says their diet",
    !/love comedy/.test(JSON.stringify(shareSafe({ title: "Tonight", stops: [{ placeId: "b", kind: "DO", because: "Because you love comedy." }] }))) && "a shared plan loses a reason with no diet in it",
    // Trip-only and today-only lines
    scopeCounts("Lisbon · 12–15 Dec", null) && "a trip-only line reaches everyday picks",
    !scopeCounts("Lisbon · 12–15 Dec", "Lisbon · 12–15 Dec") && "a trip-only line is missing from its trip",
    !scopeCounts(todayScope(), null) && "a today-only line is missing today",
    scopeCounts(todayScope(new Date(Date.now() - 2 * 86400000)), null) && "an old today-only line still counts",
    // Events lead things to do, at most KIND_MAX of one kind
    eventsFirst([1, 2, 3, 4, 5].map((i) => evPick(`c${i}`, "comedy")), 8).length !== KIND_MAX && `more than ${KIND_MAX} events of one kind`,
    eventsFirst([evPick("a", "comedy"), evPick("b", "pottery"), evPick("c", "comedy")], 8).map((e) => e.stored.placeId).join() !== "a,b,c" && "events lose their order",
    // One branch per chain
    selectPicks([], [{ place: pl("Dishoom Covent Garden", "indian_restaurant"), km: 1, intents: ["cuisine_north_indian"] }, { place: pl("Dishoom Carnaby", "indian_restaurant"), km: 1, intents: ["cuisine_north_indian"] }] as Candidate[], { room: 8, small: false, popularCap: 2, explicit: [] }).filter((c) => !c.spare).length !== 1 && "two branches of one chain shown",
    // Plan a night: a closed day said plainly; Room for dessert never a second dinner
    !/closed on Sundays/.test(planNight([{ placeId: "x", name: "Closed Sun", area: "", kind: "DO", light: false, lat: 12.97, lng: 77.6, mapsUri: "", hours: [[1, 600, 1320]] }], 0, 18 * 60).problems[0]?.why ?? "") && "a place closed that day isn't said plainly",
    // How was tonight? A 7:30 plan is asked about at 11 pm, not at 8 pm; yesterday's any time
    !planIsOver({ day: "2026-11-25", startMinute: 19 * 60 + 30 }, "2026-11-25", 23 * 60) && "a 7:30 plan isn't asked about at 11 pm",
    planIsOver({ day: "2026-11-25", startMinute: 19 * 60 + 30 }, "2026-11-25", 20 * 60) && "a plan is asked about while it's still on",
    !planIsOver({ day: "2026-11-24", startMinute: 22 * 60 }, "2026-11-25", 9 * 60) && "yesterday's plan isn't asked about",
    roomForOne(planNight([{ placeId: "d", name: "Dinner Place", area: "", kind: "EAT", light: false, lat: 12.97, lng: 77.6, mapsUri: "" }], 5, 19 * 60), [{ placeId: "e", name: "Another Dinner", area: "", kind: "EAT", light: false, lat: 12.9701, lng: 77.6, mapsUri: "" }], 5) !== null && "Room for dessert offers a second dinner",
  ].filter(Boolean);
  // Filters (founder, 24 Dec 2026): a filter is a promise, checked from
  // Google's yes/no answers or her tags; unknown never passes; events stay
  // only for filters an event can be checked for.
  {
    const blr = searchCities("Bengaluru", 1)[0];
    const at = { location: { latitude: 12.97, longitude: 77.6 }, rating: 4.5, userRatingCount: 300 };
    const placeWith = (name: string, extra: object, type = "restaurant") => ({ ...(pl(name, type) as object), ...at, ...extra }) as never;
    const filtered = (tweaks: string[], category: Category = "food_drinks") => ({ taste: applyTweaks({ answers: withDiet("everything"), lines: [], yes: [], no: [] } as unknown as Taste, tweaks), category, when: "tonight" as When, origin: { lat: 12.97, lng: 77.6 }, exclude: new Set<string>(), city: blr, anyHours: true, foodDrinkOk: () => true });
    const passes = (p: never, tweaks: string[], category: Category = "food_drinks") => applyHardFilters([p], filtered(tweaks, category)).length === 1;
    const filterFails = [
      passes(placeWith("Mystery Diner", {}), ["kids"]) && "Kid friendly: a place with no answer passes",
      !passes(placeWith("Little Ones Cafe", { goodForChildren: true }), ["kids"]) && "Kid friendly: Google's yes is dropped",
      !passes(placeWith("Paws Cafe", { allowsDogs: true }), ["pets"]) && "Pet friendly: Google's yes is dropped",
      passes(placeWith("No Dogs Bistro", { allowsDogs: false }), ["pets"]) && "Pet friendly: Google's no passes",
      !passes({ ...(placeWith("Garden Table", {}) as object), feta: { listed: true, tags: ["pet friendly", "cafe"] } } as never, ["pets"]) && "Pet friendly: her tag doesn't count",
      passes(placeWith("Corner Pub", {}, "pub"), ["type_cafe"]) && "Café: a pub passes",
      !passes(placeWith("Bean There", {}, "cafe"), ["type_cafe"]) && "Café: a café is dropped",
      passes(placeWith("Kebab Corner", { servesVegetarianFood: false }), ["diet_vegetarian"]) && "Veg filter: a place with no veg passes",
      !passes(placeWith("Pricey Place", { priceLevel: "PRICE_LEVEL_VERY_EXPENSIVE" }), ["any_budget"]) && "Any budget: a pricey place is dropped",
      passes(placeWith("City Museum", {}, "museum"), ["outside"], "experiences") && "Outdoors: a museum passes",
      passes(placeWith("Old Fort", {}, "historical_landmark"), ["events_only"], "experiences") && "Events only: a place passes",
      !eventFits({ title: "Free family storytelling for kids", priceText: "Free" }, ["kids", "free"]) && "a free kids' event doesn't fit Kid friendly + Free",
      eventFits({ title: "Techno night", priceText: "₹800" }, ["kids"]) && "a techno night fits Kid friendly",
      eventsCanMeet(["pets"]) && "events stay in a Pet friendly list",
      !eventsCanMeet(["cheaper", "free"]) && "events leave a Free list",
      FILTER_IDS.some((id) => !filterLabel(id) || filterLabel(id) === id) && "a filter has no label",
      FILTER_IDS.includes("halal") && "a halal filter (Feta can't check it; founder, 24 Dec 2026)",
    ].filter(Boolean);
    if (filterFails.length) {
      failed++;
      console.log(`✗ Filters: ${filterFails.join(", ")}`);
    } else console.log("✓ Filters: kid and pet friendly, type, veg, budget, outdoors and events only held as promises; events only where they can be checked");
  }
  if (coreFails.length) {
    failed++;
    console.log(`✗ Core rules: ${coreFails.join(", ")}`);
  } else console.log("✓ Core rules: diets (no pork, no beef, vegan, Jain, India and abroad), limits never mention money, trip and today lines, events first, one branch per chain, Plan a night");
  // Search (founder, 23 Nov 2026): what they typed, their rules held for a
  // kind of place, a place named always shown first with the rules it
  // breaks, clothes words lead with brands, a piece matched to brands.
  {
    const [blr] = searchCities("Bengaluru", 1);
    const vegLow: Taste = { answers: { ...EMPTY_ANSWERS, diet: "vegetarian", spend: ["level_1"], distance: "city" } as Answers, lines: [], own: [], yes: [], no: [] };
    const vegMid: Taste = { ...vegLow, answers: { ...vegLow.answers, spend: ["level_2", "level_3"] } as Answers };
    // Searched for this evening, so the checks don't depend on the hour they run
    // (2 Dec 2026: at 6 am in Bengaluru an evening-only rooftop was rightly closed).
    const searchFor = (note: string, category: Category = "food_drinks", taste = vegLow) =>
      curate({ taste, city: blr, origin: { lat: blr.lat, lng: blr.lng }, category, when: "tonight", evening: true, tweaks: [], note, exclude: new Set(), needsDiet: category === "food_drinks", need: 8, rotation: 0, searches: 1, search: true });
    const fork = await searchFor("The Gilded Fork");
    const catchy = await searchFor("coastal catch");
    const catchyDo = await searchFor("Coastal Catch", "experiences");
    const kind = await searchFor("rooftop restaurant", "food_drinks", vegMid);
    const kindPicks = pickFrom(kind, { room: 8, small: false, popularCap: 3, only: "asked" });
    const opts = { taste: vegLow, category: "food_drinks" as Category, when: "tonight" as When, origin: { lat: blr.lat, lng: blr.lng }, exclude: new Set<string>(), city: blr };
    const sample = CATALOGUE.map((_, i) => fakeDetails(`fake_${blr.lat.toFixed(4)}_${blr.lng.toFixed(4)}_${i}_c`)!).filter(Boolean);
    const linen = [
      { name: "Linen House", text: "Linen House relaxed linen shirts and trousers" },
      { name: "Street Co", text: "Street Co oversized hoodies cargo pants" },
      { name: "Shirt Bar", text: "Shirt Bar crisp cotton shirts" },
    ];
    const want = (id: string, label: string, query: string, def: Intent["def"]): Intent => ({ id, label, reason: "", query, def, explicit: true, source: id.startsWith("cuisine") ? "cuisine" : "interest", food: id.startsWith("cuisine") });
    const wantMexican = want("cuisine_mexican", "Mexican", "mexican restaurant", CUISINE_SEARCH.mexican);
    const wantItalian = want("cuisine_italian", "Italian", "italian restaurant", CUISINE_SEARCH.italian);
    const wantMusic = want("interest_live_music", "Live music", "live music venue", INTEREST_SEARCH.live_music);
    const searchFails = [
      fork.named?.place.displayName?.text !== "The Gilded Fork" && "a place searched by name isn't kept",
      !fork.named?.outside?.includes("Above your usual budget") && "a named place above their budget doesn't say so",
      !catchy.named?.outside?.some((l) => /suit how you eat/.test(l)) && "a named meat-led place doesn't say it may not suit how they eat",
      catchy.named?.outside?.some((l) => /safe|pure veg/i.test(l)) && "a named place claims a diet is safe",
      !catchyDo.named?.outside?.some((l) => /suit how you eat/.test(l)) && "a place to eat searched from Things to do skips the diet line",
      !!kind.named && "a kind of place (rooftop restaurant) is treated as a name",
      kindPicks.shown === 0 && "a kind search (rooftop restaurant) finds nothing",
      namedPlace([pl("Rooftop Bar Prague", "bar")], "rooftop bar") && "\"rooftop bar\" names a place called Rooftop Bar",
      !namedPlace([pl("Bar Leone", "bar")], "bar leone") && "\"bar leone\" doesn't find Bar Leone",
      !namedPlace([pl("Café de Flore", "cafe")], "cafe de flore") && "accents stop a name matching",
      namedPlace([pl("Cubbon Park", "park")], "unique things happening in cubbon park") && "a search about what's on at a place is taken as its name",
      !namedPlace([pl("Hawksmoor", "steak_house")], "hawksmoor seven dials") && "a name with its area isn't found",
      kindPicks.chosen.slice(0, kindPicks.shown).some((c) => (c.candidate.place.priceLevel ?? "").includes("EXPENSIVE")) && "a kind search breaks their budget",
      kindPicks.chosen.slice(0, kindPicks.shown).some((c) => !c.candidate.intents?.includes("asked")) && "a search shows a place that isn't what was typed",
      // The rules a place breaks, in the filter's order: the first is what the filter counts.
      sample.some((pl0) => {
        const d = { seen: 0, far: 0, price: 0, diet: 0, alcohol: 0, hours: 0, other: 0 };
        const kept = applyHardFilters([pl0], opts, d).length === 1;
        const broken = rulesBroken(pl0, opts);
        return kept !== (broken.length === 0) || (!kept && d[broken[0].why] !== 1);
      }) && "rulesBroken and the hard filters disagree",
      !guessSearch("linen shirt").clothes && "\"linen shirt\" isn't clothes",
      guessSearch("pottery class").clothes && "\"pottery class\" is taken for clothes",
      guessSearch("ramen").category !== "food_drinks" && "\"ramen\" doesn't search food",
      guessSearch("horse riding").category !== "experiences" && "\"horse riding\" doesn't search things to do",
      piecesMatch(linen, "linen shirts", (b) => b.text).cards.map((b) => b.name).join() !== "Linen House" && "a piece search doesn't find the brand that makes it",
      piecesMatch(linen, "silk dress", (b) => b.text).cards.length !== 0 && "a piece no brand mentions brings brands",
      !pieceLink({ href: "https://www.cos.com/en-cz/", label: "" }, "COS", "linen shirt", "Czechia").href.includes("site%3Acos.com") && "a piece link doesn't search the brand's own store",
      // Dots on a look's picture: the AI's 0–1000 answer is read as fractions (live check, 24 Nov 2026)
      JSON.stringify(readSpots([[324, 252], null], 2)) !== "[[0.324,0.252],null]" && "a picture's piece positions on a 0–1000 scale are thrown away",
      JSON.stringify(readSpots([[0.3, 0.2]], 1)) !== "[[0.3,0.2]]" && "a picture's piece positions as fractions are lost",
      readSpots([[0.3, 0.2]], 2) !== null && "piece positions for the wrong number of pieces are used",
      // List places are matched by their tags, not their names (founder, 24 Nov 2026: Tacocina never counted as Mexican)
      listFit({ name: "Tacocina", tags: ["mexican", "tacos"] }, [wantMexican]) < 3 && "a list place tagged mexican doesn't fit someone who loves Mexican food",
      listFit({ name: "L'Industrie Pizzeria", tags: ["pizza", "slices"] }, [wantItalian]) < 3 && "a list place tagged pizza doesn't fit someone who loves Italian food",
      listFit({ name: "Birdland Jazz Club", tags: ["jazz club", "live_music"] }, [wantMusic]) < 3 && "a jazz club tagged live_music doesn't fit someone into live music",
      listFit({ name: "Times Square", tags: ["landmark", "sightseeing"] }, [wantMexican, wantItalian, wantMusic]) !== 0 && "a landmark fits someone who chose food and live music",
      featuredToCheck([{ id: "a", name: "Guggenheim", tags: ["art_culture", "museum"] }, { id: "b", name: "L'Industrie", tags: ["pizza"] }, { id: "c", name: "Stretch", tags: ["italian"] }, { id: "d", name: "Brooklyn Bowl", tags: ["live_music", "bowling"] }, { id: "e", name: "Carbone", tags: ["italian", "dressed_up"] }, { id: "f", name: "Via Carota", tags: ["italian"] }], [wantItalian, wantMusic]).join() !== "b,c,d,e" && "Featured in doesn't check the 4 places that match them (or checks one that matches nothing)",
      featuredToCheck([{ id: "a", name: "Guggenheim", tags: ["museum"] }], [wantMexican]).length !== 0 && "a Featured in place that matches nothing they want is checked live",
      // A checked list place counts as their choice by its tags (audit, 24 Nov 2026), by whole words only
      !listServes({ name: "The Back Room", tags: ["hidden_bars", "cocktails"] }, [want("interest_hidden_bars", "Hidden bars", "speakeasy bar", INTEREST_SEARCH.hidden_bars)]).length && "a speakeasy tagged hidden_bars doesn't count as a hidden bar",
      !listServes({ name: "Smalls Jazz Club", tags: ["live_music", "jazz club"] }, [wantMusic]).length && "a jazz club tagged live_music doesn't count as live music",
      !listServes({ name: "Tacocina", tags: ["mexican", "tacos"] }, [want("asked", "tacos", "tacos", { searches: ["tacos"] })]).length && "a list place tagged tacos doesn't count for a search for tacos",
      listServes({ name: "Tacocina", tags: ["mexican", "tacos"] }, [wantItalian]).length !== 0 && "a Mexican list place counts as Italian",
      listFit({ name: "Peter Luger", tags: ["steakhouse", "steak"] }, [want("interest_taste_tea", "Tea", "tea tasting", INTEREST_SEARCH.taste_tea)]) !== 0 && "a steakhouse fits a tea lover (part of a word matched)",
      listFit({ name: "Olive Garden", tags: ["italian chain"] }, [wantMusic]) !== 0 && "\"olive\" fits someone into live music",
      !TAG_IDS.includes("live_music") || TAG_IDS.includes("local") ? "the tag words don't follow the catalog" : false,
      // Her Notion events are for what their tags say (founder, 30 Nov 2026)
      ((l) => l[0].events.length !== 1 || l[0].events[0].title !== "Jazz at Windmills" || l[1].events.length !== 2)(notionEventLists([{ title: "Jazz at Windmills", venueName: "", date: "2026-12-04", time: "20:00", priceText: "", minPrice: null, url: "https://example.com/a", tags: ["live_music", "jazz"] }, { title: "Clay night", venueName: "", date: "2026-12-04", time: "", priceText: "", minPrice: null, url: "https://example.com/b", tags: ["class_pottery", "pottery"] }], [wantMusic, null])) && "a Notion event isn't offered for what its tags say (or is offered for something else)",
      (minPriceOf("₹1,499 onwards") !== 1499 || minPriceOf("Free") !== 0 || minPriceOf("") !== null || minPriceOf("£15–£25") !== 15) && "a Notion event's ticket price is misread",
      // A Notion event filed under a country is in the city its area names, in that country (30 Nov 2026)
      ((c) => c("New York")?.name !== "New York City" || c("Montreal")?.country !== "CA" || c("Poland", "Krakow - Old Town")?.name !== "Kraków" || c("Peru", "Centro de Lima")?.name !== "Lima" || c("Nigeria", "Lagos Island")?.name !== "Lagos" || c("Korea", "University Road")?.country === "US" || c("Vietnam") !== null || c("Washington DC")?.country !== "US" || c("Port Antonio", "Portland") !== null || c("Mexico City")?.country !== "MX" || c("Michigan") !== null || c("Michigan", "Dearborn — Warren Ave")?.name !== "Detroit" || c("Poland", "Śródmieście — Nowy Świat")?.name !== "Warsaw" || c("Nigeria", "Lekki Phase 1")?.name !== "Lagos" || c("Kochi")?.country !== "IN" || c("San Jose")?.country !== "US")((City: string, Area = "") => cityOf({ City, Area })) && "a Notion event's city is misread from its City or Area",
      // A Notion pick from a guide is "Featured in" it; one from an Instagram post is a creator's (30 Nov 2026)
      (listSource("Other", "https://www.timeout.com/mumbai/restaurants/best", "Time Out Mumbai").source !== "featured" || listSource("Other", "https://www.timeout.com/x", "Time Out Mumbai").found_on !== "Time Out Mumbai" || listSource("Other", "https://www.instagram.com/reel/Abc123xyz/", "@mumbaifoodie").source !== "creator" || listSource("Other", "https://lbb.in/x", "@someone").found_on !== "lbb.in" || listSource("Reddit", "https://reddit.com/r/x", "").source !== "local") && "a Notion pick's source is labelled wrong",
      (pinOf("12.9719, 77.6412", { lat: 12.97, lng: 77.59 }).lat !== 12.9719 || pinOf("48.85, 2.35", { lat: 12.97, lng: 77.59 }).lat !== undefined || pinOf("", { lat: 0, lng: 0 }).lat !== undefined) && "a Notion pick's map pin is read wrong (or one far from its city is kept)",
      // Her Notion places are shown from their own facts (founder, 30 Nov 2026)
      ((t) => t("Mon-Fri 08:00-22:30; Sat-Sun 07:00-23:30")?.length !== 7 || t("Mon & Wed-Sat 13:00-22:00; closed Tue")?.length !== 5 || t("Fri-Sat 18:00-02:00")?.[0].close.day !== 6 || t("Daily 11:00 AM – 11:00 PM")?.[0].close.hour !== 23 || t("Apr-Sep: Mon-Sun 12:30-23:30") !== null || t("Mon-Sat 11:00-20:00, Sun 12:00-18:00")?.length !== 7 || t("Tue/Wed/Fri 10:00-18:00, Sat 11:00-20:00")?.length !== 4 || t("Mon-Fri 8:00 AM-5:00 PM; Sat-Sun and public holidays 8:00 AM-6:00 PM")?.length !== 7 || t("Open 24 hours (per own site)")?.length !== 7 || t("Sundays 9:00 AM-4:00 PM")?.[0].open.day !== 0)(parseTimings) && "a Notion place's timings are read wrong",
      (AT_A_BAR.test("cocktail bars") || AT_A_BAR.test("specialty cafes") || !AT_A_BAR.test("karaoke bars") || !AT_A_BAR.test("board game cafes")) && "a bar or café read from places they love lets bars and cafés into Things to do",
      somewhereToGo(listPlace({ place_id: "x1234567890", name: "Off Beat Cafe", kind: "DO", tags: ["cafe", "art_culture", "quiet"], lat: 12.97, lng: 77.59 }, searchCities("Bengaluru", 1)[0]), "experiences") && "a Notion café filed as Do shows in Things to do",
      (somewhereToGo(listPlace({ place_id: "x1234567892", name: "Blue Note Room", kind: "DO", tags: ["live_music", "jazz club", "date"], lat: 12.97, lng: 77.59 }, searchCities("Bengaluru", 1)[0]), "experiences") || somewhereToGo({ id: "lv", displayName: { text: "The Basement" }, primaryType: "live_music_venue" } as Place, "experiences")) && "a live music venue shows as a thing to do instead of through its events",
      !somewhereToGo(listPlace({ place_id: "x1234567893", name: "Laugh Store", kind: "DO", tags: ["comedy", "comedy club"], lat: 12.97, lng: 77.59 }, searchCities("Bengaluru", 1)[0]), "experiences") && "a comedy club in her lists no longer shows in Things to do",
      (googlePlaceId("1332967594202378") || !googlePlaceId("ChIJrULFmP0XrjsRln0tgA4F-y0")) && "a page number from Instagram is taken as a Google place ID",
      (!ownWebsite("https://www.chezpanisse.com/cafe", "Chez Panisse") || !ownWebsite("https://www.opentable.com/r/waterbar", "Waterbar") || ownWebsite("https://dothebay.com/p/best-oysters", "Waterbar") || ownWebsite("https://www.zomato.com/hyderabad/angry-sardar", "Angry Sardar") || ownWebsite("https://www.travelblog.com/hyde-park", "Hyde Park") || !ownWebsite("https://lafarine.com", "La Farine")) && "a blog, article or review page is taken as a place's own website",
      (wholeSentences("Mid-December is peak season in Goa, with dry, sunny days. Staying around Calangute puts you within walking distance of beach-side dinners, all the way to the Saturday Night Market and much more besides.", 120) !== "Mid-December is peak season in Goa, with dry, sunny days.") && "a trip stop's story is cut off mid-sentence",
      (planSearches([], { category: "experiences", when: "tonight", chose: true }).searched.length > 0 || planSearches([], { category: "experiences", when: "tonight" }).searched.length === 0) && "default things to do (escape rooms, comedy) fill in for someone whose choices her lists already serve",
      (listSource("Other", "https://www.ticketmaster.no/venue/john-dee", "Ticketmaster").source !== "local" || listSource("Other", "https://www.timeout.com/oslo/bars", "Time Out").source !== "featured") && "a ticket site counts as a guide that features a place",
      (forThingsToDo({ label: "quiet cafes", query: "quiet cafe with good coffee" }) || !forThingsToDo({ label: "board game cafes", query: "board game cafe" }) || !forThingsToDo({ label: "pottery", query: "pottery class" })) && "a café they love is searched in Things to do (and can only say none found)",
      ((i: Intent) => activityHere({ id: "o", primaryType: "cafe", displayName: { text: "Off Beat Cafe" } } as Place, i) || !activityHere({ id: "b", primaryType: "cafe", displayName: { text: "The Book Nook Cafe" } } as Place, i))({ id: "side_unwind", label: "book cafe", reason: "", query: "book cafe", def: { searches: ["book cafe"], types: /book/, foodDrink: true }, explicit: false, source: "side", food: false } as Intent) && "an ordinary café found by a book café search counts as a thing to do",
      (!mainlyNonVeg({ id: "a", displayName: { text: "Shivaji Military Hotel" } } as Place) || !mainlyNonVeg({ id: "b", displayName: { text: "Sushi Zen" } } as Place) || !mainlyNonVeg({ id: "c", displayName: { text: "Istanbul Döner" } } as Place) || mainlyNonVeg({ id: "d", displayName: { text: "Vidyarthi Bhavan" } } as Place) || !mainlyNonVeg(listPlace({ place_id: "x1234567891", name: "Coastal Kitchen", kind: "EAT", tags: ["seafood", "regional"], lat: 12.97, lng: 77.59 }, searchCities("Bengaluru", 1)[0]))) && "a meat- or fish-led place (by name, or a Notion place by its tags) passes for a vegetarian",
      (!POST_LINK.test("https://www.restaurantguru.com/Tasca-Lisbon") || !POST_LINK.test("https://www.openrice.com/en/hongkong/r-x") || POST_LINK.test("https://tascapete.pt") || POST_LINK.test("https://botanist.eatbu.com")) && "a review or directory page is taken as a Notion place's website",
      ((blr) => {
        const base = { place_id: "ChIJlistplace0001", name: "Test Mess", kind: "EAT" as const, tags: ["south_indian"], lat: 12.97, lng: 77.6 };
        const opts = { taste: { answers: withDiet("vegetarian"), lines: [], yes: [], no: [] } as unknown as Taste, category: "food_drinks" as Category, when: "tonight" as When, origin: { lat: 12.97, lng: 77.6 }, exclude: new Set<string>(), city: blr };
        const noHours = listPlace({ ...base, veg: "Serves veg dishes", veg_estimate: true }, blr);
        const closed = listPlace({ ...base, timings: "Mon-Sun closed", veg: "Only veg" }, blr);
        return rulesBroken(noHours, opts).length > 0 || noHours.feta?.hoursUnknown !== true || noHours.feta?.vegUnconfirmed !== true || !rulesBroken(closed, opts).some((b) => b.why === "hours") || listPlace({ ...base, veg: "No veg dishes" }, blr).servesVegetarianFood !== false;
      })(searchCities("Bengaluru", 1)[0]) && "a Notion place isn't judged by its own facts (no hours shows as unknown, an estimated veg answer is not confirmed, a closed place is left out)",
      // A set of only her list places is ordered without Gemini: most of what they chose, then nearest (30 Nov 2026)
      ((o) => o[0].index !== 2 || o[1].index !== 1 || o[2].index !== 0)(listOrder([{ km: 1, intents: [], place: { id: "p0" } }, { km: 3, intents: ["a"], place: { id: "p1" } }, { km: 9, intents: ["a", "b"], place: { id: "p2" } }] as unknown as Candidate[], [])) && "list places without Gemini aren't ordered by fit, then distance",
      ((o) => o[0].index !== 1)(listOrder([{ km: 1, intents: ["a", "b"], place: { id: "kind" } }, { km: 3, intents: ["a"], place: { id: "other" } }] as unknown as Candidate[], [], new Map([["kind", 2]]))) && "the same place leads every new list (one shown in recent lists doesn't move down)",
      ((o) => o[0].index !== 1 || o[1].index !== 0)(listOrder([{ km: 1, intents: ["a"], place: { id: "famous", userRatingCount: 9000 } }, { km: 4, intents: ["a"], place: { id: "story", feta: { listed: true } }, local: true }] as unknown as Candidate[], [])) && "a famous place outranks a list place with a story for the same choice",
      ((o) => o[0].index !== 1)(listOrder([{ km: 1, intents: ["a"], place: { id: "old" } }, { km: 4, intents: ["a"], place: { id: "new" }, fresh: true }] as unknown as Candidate[], [])) && "a place newly added to her lists isn't preferred",
      // Live music in Things to do is events only: a venue with nothing on says nothing (founder, 30 Nov 2026); comedy clubs have shows most nights
      (!INTEREST_SEARCH.live_music.eventsOnly || INTEREST_SEARCH.comedy.eventsOnly) && "live music venues are searched in Things to do (or comedy clubs aren't)",
      // A place that only hosts things isn't a thing to do on its own (tester, 30 Nov 2026)
      ((v) => !v({ id: "a", displayName: { text: "Sri Kanteerava Stadium" }, primaryType: "stadium" }) || !v({ id: "b", displayName: { text: "UB City (Amphitheatre)" }, primaryType: "tourist_attraction" }) || !v({ id: "c", displayName: { text: "Alliance Française de Bangalore" }, primaryType: "school" }) || v({ id: "d", displayName: { text: "Smash Pickleball" }, primaryType: "sports_complex" }) || v({ id: "e", displayName: { text: "Clay Station" }, primaryType: "art_studio" }))(hostVenue) && "a stadium, amphitheatre or cultural centre shows as a thing to do (or a court or studio doesn't)",
      // Feta Picks match the vibe too (founder, 24 Nov 2026; user test: Barbara)
      !vibeClash({ tags: ["casual", "lebanese", "mezze"] }, vibeOf({ own: ["quiet, elegant places, nothing loud"] })) && "a casual chain is a Feta Pick for someone who said elegant",
      !vibeClash({ tags: ["buzzing", "cocktails"] }, vibeOf({ own: ["quiet, elegant places, nothing loud"] })) && "a buzzing bar is a Feta Pick for someone who said quiet",
      vibeClash({ tags: ["dressed_up", "fine dining", "italian"] }, vibeOf({ own: ["quiet, elegant places, nothing loud"] })) && "a dressed-up restaurant is left out for someone who said elegant",
      vibeClash({ tags: ["buzzing", "casual"] }, vibeOf({})) && "a vibe is ruled out for someone who said nothing about vibe",
      !vibeClash({ tags: ["fine dining"] }, vibeOf({ yes: ["hole_in_wall"] })) && "fine dining is a Feta Pick for someone who picked the hole-in-the-wall",
      !vibeClash({ tags: ["night_out", "club"] }, vibeOf({ skipped: ["Too loud and crowded"] })) && "a club is a Feta Pick after Too loud and crowded",
    ].filter(Boolean);
    // A sentence is read for Where, What, When and Kind (founder, 24 Dec 2026).
    const arirang = await readSearch("what are the arirang spots in singapore");
    const chennai = readByRules("what are the cool things happening in chennai");
    const rooftop = readByRules("rooftop bars in Lisbon tonight");
    const messy = cleanReading({ where: 7, what: "<b>jazz</b> nights in Porto", when: "someday", kind: "anything", food: "yes", wide: "no" }, "jazz nights");
    const stripped = cleanReading({ where: "Singapore", what: "arirang spots in Singapore", when: "week", kind: "events", food: false, wide: false }, "x");
    const foodRead = cleanReading({ where: null, what: "ramen", when: "tonight", kind: "events", food: true, wide: false }, "ramen tonight please");
    const sg = cityNamed(arirang.where ?? "");
    const chennaiCity = cityNamed(chennai.where ?? "");
    const wideList = chennaiCity ? listFor({ reading: chennai, city: chennaiCity }, originFromCity(blr)) : null;
    const sgList = sg ? listFor({ reading: arirang, city: sg }, originFromCity(blr)) : null;
    // Typed words never go in a page address (audit, 12 Dec 2026): every
    // address the search screens build carries only passTyped's random key.
    const addressLeaks = ["components/Search.tsx", "components/Picks.tsx", "components/ReadAs.tsx"].flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/(?:push|replace|href=\{?)\(?`(\/[^`]*)`/g)].flatMap((m) => [...m[1].matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]).filter((x) => !/^passTyped\(|^(g\.)?category$|^c$/.test(x.trim())).map((x) => `${f}: ${x}`)),
    );
    searchFails.push(
      ...[
        sg?.country !== "SG" && "\"arirang spots in singapore\" isn't read as Singapore",
        !(arirang.kind === "events" || arirang.kind === "both") && "\"arirang spots\" isn't read as events",
        (!/arirang/i.test(arirang.what) || /singapore/i.test(arirang.what)) && "what's searched for arirang lost the topic or kept the city",
        arirang.food && "\"arirang spots\" is read as food",
        (!chennai.wide || chennaiCity?.name !== "Chennai" || chennai.kind !== "events") && "\"cool things happening in chennai\" isn't a wide ask for what's on in Chennai",
        (wideList?.typed !== null || wideList?.origin.source !== "city" || wideList.origin.city.name !== "Chennai") && "a wide ask doesn't use their own interests (the city's everyday list)",
        (sgList?.origin.source !== "city" || sgList.origin.city.country !== "SG" || !sgList.typed?.week || sgList.typed.text !== arirang.what) && "a sentence about another city doesn't search anywhere in it, this week",
        (rooftop.when !== "tonight" || !rooftop.food || rooftop.kind !== "places" || !/rooftop bars/i.test(rooftop.what)) && "\"rooftop bars in Lisbon tonight\" isn't food tonight",
        (messy.where !== null || messy.when !== "week" || messy.kind !== "both" || messy.food || messy.wide || /[<>]/.test(messy.what) || /porto/i.test(messy.what) === false) && "the reader's answer isn't cleaned (unknown values kept or markup let through)",
        stripped.what !== "arirang spots" && "the city stays in what's searched for",
        foodRead.kind !== "places" && "a place to eat is searched as events",
        (isSentence("coffee") || isSentence("rooftop bar") || !isSentence("jazz in porto")) && "one or two words don't skip the reader",
        addressLeaks.length > 0 && `typed words in a page address (${addressLeaks.join("; ")})`,
      ].filter((x): x is string => typeof x === "string"),
    );
    if (searchFails.length) {
      failed++;
      console.log(`✗ Search: ${searchFails.join(", ")}`);
    } else console.log("✓ Search: a place named shows first saying which rules it breaks (never a diet promise), kinds keep their rules, clothes lead with brands, pieces match brands; a sentence is read for where, what, when and kind (cleaned, the city searched anywhere in it, a wide ask from their interests), typed words never in an address");
  }
  // A place open around the clock is open every day (audit, 24 Nov 2026:
  // day plans and Plan a night thought it closed Tuesday to Saturday).
  {
    const always = weeklyHours({ id: "x", regularOpeningHours: { periods: [{ open: { day: 0, hour: 0, minute: 0 } }] } } as Parameters<typeof weeklyHours>[0]) ?? [];
    const wed = always.find(([d]) => d === 3);
    if (!wed || wed[1] > 19 * 60 || wed[2] < 23 * 60) {
      failed++;
      console.log("✗ Open 24 hours: a place open around the clock counts as closed on a Wednesday");
    } else console.log("✓ Open 24 hours: a place open around the clock is open every day");
  }
  // Google's Search chip never runs code (security audit, 24 Nov 2026): it
  // is shown in a sealed frame, and no screen puts stored HTML into the page.
  {
    const raw = readdirSync("components").filter((f) => f.endsWith(".tsx") && readFileSync(`components/${f}`, "utf8").includes("dangerouslySetInnerHTML"));
    const sealed = /sandbox="allow-popups allow-popups-to-escape-sandbox"/.test(readFileSync("components/PickDetails.tsx", "utf8"));
    if (raw.length || !sealed) {
      failed++;
      console.log(`✗ Search chip: ${raw.length ? `HTML put straight into ${raw.join(", ")}` : "the chip isn't in a sealed frame"}`);
    } else console.log("✓ Search chip: shown as Google gives it, in a sealed frame where nothing can run");
  }
  // The first slot follows the city's clock (founder, 24 Nov 2026): by day
  // a place open in the next few hours fits (breakfast, a museum), not only
  // ones open in the evening; from 5 pm, places open now. An ask meant for
  // this evening keeps the evening window.
  {
    const dayOf = (tz: string) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: tz }).format(new Date()));
    const place = (open: number, close: number, tz: string) => ({ id: "x", regularOpeningHours: { periods: [{ open: { day: dayOf(tz), hour: open, minute: 0 }, close: { day: dayOf(tz), hour: close, minute: 0 } }] } }) as Parameters<typeof openTonight>[0];
    const morning = { ...searchCities("Bengaluru", 1)[0], timeZone: zoneAt(9) };
    const slotFails = [
      !openTonight(place(10, 17, morning.timeZone), morning) && "a museum open 10 to 5 doesn't fit Today at 9 am",
      openTonight(place(19, 23, morning.timeZone), morning) && "a dinner-only place fits Today at 9 am",
      !openTonight(place(19, 23, morning.timeZone), morning, { evening: true }) && "a dinner place doesn't fit an evening ask made at 9 am",
      openTonight(place(10, 17, morning.timeZone), morning, { evening: true }) && "a museum that shuts at 5 fits an evening ask",
      !openTonight({ id: "park" } as Parameters<typeof openTonight>[0], morning, { category: "experiences" }) && "a park with no hours on Google doesn't fit Today",
      openTonight({ id: "cafe" } as Parameters<typeof openTonight>[0], morning, { category: "food_drinks" }) && "a café with no hours on Google fits Today",
      // The same at the weekend (audit, 28 Dec 2026: hikes, the weekend's trip out, were dropped for having no hours)
      ...(["experiences", "food_drinks"] as const).map((category) => {
        const hours = rulesBroken({ id: category, location: { latitude: 12.97, longitude: 77.6 }, userRatingCount: 100, rating: 4.5, primaryType: category === "experiences" ? "hiking_area" : "restaurant", types: [category === "experiences" ? "hiking_area" : "restaurant"], displayName: { text: "Trail" } } as never, { taste: { answers: EMPTY_ANSWERS, lines: [], yes: [], no: [] } as unknown as Taste, category, when: "weekend", origin: { lat: 12.97, lng: 77.6 }, exclude: new Set(), city: morning }).some((b) => b.why === "hours");
        return category === "experiences" ? hours && "a trail with no hours on Google doesn't fit This weekend" : !hours && "a restaurant with no hours on Google fits This weekend";
      }),
    ].filter(Boolean);
    if (slotFails.length) {
      failed++;
      console.log(`✗ Today / Tonight: ${slotFails.join(", ")}`);
    } else console.log("✓ Today / Tonight: by day, places open in the next few hours; from 5 pm, places open now; evening asks keep the evening");
  }
  // Every style has its library picture for womenswear and menswear (founder,
  // 25 Nov 2026: Y2K showed nothing in setup; its two were never made).
  {
    const boards = new Set(readdirSync("public/style/boards"));
    const missing = STYLES.flatMap((st) => ["women", "men"].map((w) => `${st.id}-${w}.jpg`)).filter((f) => !boards.has(f));
    if (missing.length) {
      failed++;
      console.log(`✗ Style pictures: missing ${missing.join(", ")}`);
    } else console.log("✓ Style pictures: every style has one for womenswear and menswear");
  }
  // Words in reasons and banners keep capitals only for a people or a place
  // (founder's tester, 24 Nov 2026), joined words included.
  {
    const wordFails = [
      ["Upscale Quiet Bars", "upscale quiet bars"],
      ["Pan-Asian", "Pan-Asian"],
      ["K-pop Nights", "K-pop nights"],
      ["Thai & SE Asian", "Thai & SE Asian"],
      ["Live Jazz", "live jazz"],
    ]
      .filter(([from, to]) => inSentence(from) !== to)
      .map(([from, to]) => `"${from}" became "${inSentence(from)}", not "${to}"`);
    if (wordFails.length) {
      failed++;
      console.log(`✗ Wording: ${wordFails.join(", ")}`);
    } else console.log("✓ Wording: capitals only for a people or a place, in reasons and banners");
  }
  // Every database change reads as Postgres would read it (24 Nov 2026: a
  // pattern Postgres refuses stopped WhatsApp sharing; a bracket too many
  // failed in the SQL Editor). Local only, ₹0.
  {
    let sqlOk = true;
    try {
      // No input (the parser waits on an open one), and never more than a minute.
      execFileSync(process.execPath, ["scripts/sql-check.mjs"], { stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
    } catch (e) {
      sqlOk = false;
      console.log(String((e as { stdout?: Buffer }).stdout ?? "").trim());
    }
    if (!sqlOk) {
      failed++;
      console.log("✗ Database changes: Postgres would refuse one (above)");
    } else console.log("✓ Database changes: every migration reads as Postgres would, functions included");
  }
  // Share pages link out only to sites Feta knows (founder, 24 Nov 2026).
  {
    const linkFails = [
      !trustedEventLink("https://in.bookmyshow.com/events/x") && "BookMyShow isn't trusted",
      !trustedEventLink("https://www.instagram.com/p/abc") && "Instagram isn't trusted",
      !trustedEventLink("https://www.timeout.com/london/things-to-do") && "Time Out isn't trusted",
      trustedEventLink("https://evil.example/login") && "an unknown site is trusted",
      trustedEventLink("https://bookmyshow.com.evil.example/x") && "a look-alike address is trusted",
      trustedEventLink("http://www.eventbrite.com/e/1") && "a plain http link is trusted",
      trustedEventLink("https://vertexaisearch.cloud.google.com/grounding-api-redirect/x") && "a Google redirect is trusted",
      trustedEventLink("https://sites.google.com/view/x") && "a Google-hosted page is trusted",
      trustedEventLink("https://l.instagram.com/?u=https%3A%2F%2Fevil.example") && "Instagram's redirect is trusted",
      trustedEventLink("https://www.eventbrite.com/redirect?url=https://evil.example") && "a link carrying another address is trusted",
      !trustedEventLink("https://www.eventbrite.com/e/comedy-night-123") && "an Eventbrite event isn't trusted",
      !trustedEventLink("https://www.blogto.com/events/comedy-night/") && "one of her guides (BlogTO) isn't trusted",
      trustedEventLink("https://evil.blogto.com/x") && "a subdomain of a guide is trusted",
      trustedEventLink("https://www.eventbrite.com/out/https://evil.example") && "a redirect path is trusted",
      trustedEventLink("https://www.eventbrite.com/x?x=%&u=https%3A%2F%2Fevil") && "a bad encoding hides a link",
      trustedEventLink("https://www.eventbrite.com/x?u=%2568ttps%253A%252F%252Fevil.example") && "a double-encoded link is trusted",
      trustedEventLink("https://www.eventbrite.com/x?next=evil.example") && "a bare address in a link is trusted",
      !trustedEventLink("https://www.eventbrite.com/e/comedy-night-123?aff=feta&ref=home") && "an ordinary event link with a tracking tag isn't trusted",
    ].filter(Boolean);
    if (linkFails.length) {
      failed++;
      console.log(`✗ Share links: ${linkFails.join(", ")}`);
    } else console.log("✓ Share links: only to sites Feta knows; others say Search it on Google");
  }
  // One door for every paid call (founder, 24 Nov 2026: three audits found
  // features that spent past a limit or weren't logged): Google Maps, Gemini
  // and Venice are called only through paidFetch, which checks the limit and
  // logs the cost itself. ₹0: nothing here reaches a paid service.
  {
    const PAID = /places\.googleapis|generativelanguage\.googleapis|api\.venice\.ai/;
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const raw: string[] = [];
    for (const f of [...files("lib"), ...files("app")]) {
      if (f === "lib/server/costs.ts") continue;
      const src = readFileSync(f, "utf8");
      const hosts = [...src.matchAll(/const (\w+) = ["'`]https:\/\/([^"'`]+)/g)].filter((m) => PAID.test(m[2])).map((m) => m[1]);
      for (const m of src.matchAll(/(?<![\w.])fetch\(\s*([^,)]*)/g)) if (PAID.test(m[1]) || hosts.some((h) => m[1].includes(h))) raw.push(f);
    }
    let refused = false;
    await withCosts(null, "eval", () => paidFetch("places_photo", "https://places.googleapis.com/v1/none")).catch((e) => (refused = e instanceof LimitReached));
    const gateFails = [
      raw.length > 0 && `a paid call skips the gate in ${[...new Set(raw)].join(", ")}`,
      !refused && "a paid call with no one to charge it to isn't refused",
    ].filter(Boolean);
    if (gateFails.length) {
      failed++;
      console.log(`✗ Paid calls: ${gateFails.join(", ")}`);
    } else console.log("✓ Paid calls: every call to Google Maps, Gemini and Venice goes through one gate that checks the limit and logs the cost");
  }
  // EVAL_ONLY="Founder|London" runs just the profiles whose names match (live runs cost money).
  const only = process.env.EVAL_ONLY ? new RegExp(process.env.EVAL_ONLY) : null;
  for (const p of PERSONAS.filter((x) => !only || only.test(x.name))) {
    const r = await run(p);
    if (r.fails.length) failed++;
    console.log(`${r.fails.length ? "✗" : "✓"} ${p.name}`);
    console.log(`    searched: ${r.searched.join(" | ")}`);
    console.log(`    picks (${r.forChoices}/${r.names.length} for their choices): ${r.names.join(", ")}`);
    if (LIVE) r.reasons.forEach((x) => console.log(`      · ${x}`));
    if (r.missing.length) console.log(`    said none found: ${r.missing.join(", ")}`);
    for (const f of r.fails) console.log(`    ✗ ${f}`);
  }
  console.log(failed ? `\n${failed} check(s) failed.` : "\nAll checks passed.");
  process.exit(failed ? 1 : 0);
}

// Live mode spends (about ₹50): logged as route "script", outside the daily pools.
withCosts(LIVE ? anonDb() : null, "script", main, { limit: "route" });
