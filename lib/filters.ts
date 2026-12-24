// Filters on the picks list (founder, 24 Dec 2026, from the mock-up
// https://claude.ai/artifact/3gd1VuJPVsiNKEAo2AS5Eu: "let it be like a drop
// down"; kid and pet friendly in Extras; halal left out, as Feta can't check
// it). One Filters ▾ dropdown replaces the Tweak sheet: the old tweaks are
// filters too (same ids). A filter makes a new ask, kept apart with Undo,
// for this list only: it never changes their taste. Only filters Feta can
// check from real data (Google's yes/no answers, her tags, the place's
// type) or say plainly it's a best guess. Shared by the phone and the server.

export type FilterGroup = { id: string; label: string; one?: boolean; options: { id: string; label: string }[] };

const KIDS = { id: "kids", label: "Kid friendly" };
const PETS = { id: "pets", label: "Pet friendly" };
const WHEELCHAIR = { id: "wheelchair", label: "Wheelchair access" };

export const FOOD_FILTERS: FilterGroup[] = [
  { id: "who", label: "Who's it for", options: [{ id: "date", label: "Date night" }, { id: "groups", label: "Friends & groups" }] },
  {
    id: "food",
    label: "Food",
    one: true,
    options: [
      { id: "diet_vegetarian", label: "Veg" },
      { id: "diet_vegetarian_eggs", label: "Veg + eggs" },
      { id: "diet_vegan", label: "Vegan" },
      { id: "diet_jain", label: "Jain" },
    ],
  },
  { id: "feel", label: "Feel", options: [{ id: "quieter", label: "Quiet" }, { id: "lively", label: "Lively" }, { id: "casual", label: "Casual" }, { id: "fancier", label: "Dressy" }] },
  { id: "budget", label: "Budget", one: true, options: [{ id: "cheaper", label: "Cheaper than usual" }, { id: "any_budget", label: "Any budget" }] },
  {
    id: "type",
    label: "Type",
    options: [
      { id: "type_cafe", label: "Café" },
      { id: "type_restaurant", label: "Restaurant" },
      { id: "type_bar", label: "Bar" },
      { id: "type_dessert", label: "Dessert" },
      { id: "type_bakery", label: "Bakery" },
    ],
  },
  {
    id: "extras",
    label: "Extras",
    options: [
      KIDS,
      PETS,
      { id: "outdoors", label: "Outdoor seating" },
      { id: "rooftop", label: "Rooftop" },
      { id: "live_music", label: "Live music" },
      { id: "bookings", label: "Takes bookings" },
      { id: "cocktails", label: "Cocktails" },
      { id: "open_later", label: "Open late" },
      { id: "closer", label: "Closer" },
      WHEELCHAIR,
    ],
  },
];

export const DO_FILTERS: FilterGroup[] = [
  { id: "who", label: "Who's it for", options: [{ id: "date", label: "Date idea" }, { id: "groups", label: "Friends & groups" }] },
  { id: "kind", label: "What kind", one: true, options: [{ id: "events_only", label: "Events only" }, { id: "places_only", label: "Places to go" }, { id: "classes", label: "Classes & workshops" }] },
  { id: "budget", label: "Budget", one: true, options: [{ id: "free", label: "Free" }, { id: "cheaper", label: "Cheaper than usual" }, { id: "any_budget", label: "Any budget" }] },
  { id: "where", label: "Inside or out", one: true, options: [{ id: "indoors", label: "Indoors" }, { id: "outside", label: "Outdoors" }] },
  { id: "extras", label: "Extras", options: [KIDS, PETS, WHEELCHAIR, { id: "open_later", label: "Open late" }, { id: "closer", label: "Closer" }] },
];

export const filterGroups = (category: "food_drinks" | "experiences") => (category === "food_drinks" ? FOOD_FILTERS : DO_FILTERS);

export const FILTER_IDS = [...new Set([...FOOD_FILTERS, ...DO_FILTERS].flatMap((g) => g.options.map((o) => o.id)))];

export function filterLabel(id: string): string {
  for (const g of [...FOOD_FILTERS, ...DO_FILTERS]) {
    const o = g.options.find((x) => x.id === id);
    if (o) return o.label;
  }
  return id;
}

// Ticking one in a single-choice group (Food, Budget, What kind, Inside or
// out) replaces the other; elsewhere they add up.
export function toggleFilter(on: string[], id: string, category: "food_drinks" | "experiences"): string[] {
  if (on.includes(id)) return on.filter((x) => x !== id);
  const group = filterGroups(category).find((g) => g.options.some((o) => o.id === id));
  const others = group?.one ? group.options.map((o) => o.id) : [];
  return [...on.filter((x) => !others.includes(x)), id];
}
