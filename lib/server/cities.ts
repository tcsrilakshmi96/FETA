import "server-only";
import data from "@/data/cities.json";
import { distanceKm, type City } from "@/lib/cities";
import { knownCurrency } from "@/lib/currency";

// Every city of 15,000+ people, from GeoNames (CC BY 4.0, credited in the
// privacy page). Free to search and to store, unlike Google's answers.
// Rows: [id, name, region, country, lat, lng, timeZone, population, alternative names].
type Row = [number, string, string, string, number, number, string, number, string];
const rows = data.cities as unknown as Row[];
const countries = data.countries as unknown as Record<string, [string, string]>;

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

let index: { row: Row; names: string[] }[] | null = null;
function searchIndex() {
  index ??= rows.map((row) => ({ row, names: [row[1], ...(row[8] ? row[8].split("|") : [])].map(fold) }));
  return index;
}

function toCity(row: Row): City {
  const [name, currency] = countries[row[3]] ?? [row[3], "USD"];
  return {
    id: `gn:${row[0]}`,
    name: row[1],
    region: row[2],
    country: row[3],
    countryName: name,
    timeZone: row[6],
    currency: knownCurrency(currency),
    lat: row[4],
    lng: row[5],
  };
}

// Best matches for what was typed: whole name first, then names starting
// with it, then names containing a word starting with it; bigger cities
// first within each. "Bangalore" finds Bengaluru, and says so.
export function searchCities(query: string, limit = 8): (City & { matched?: string })[] {
  const q = fold(query);
  if (q.length < 2) return [];
  const scored: { row: Row; score: number; matched?: string }[] = [];
  for (const { row, names } of searchIndex()) {
    let best = 0;
    let via = -1;
    names.forEach((n, i) => {
      const s = n === q ? 3 : n.startsWith(q) ? 2 : n.includes(` ${q}`) || n.includes(`-${q}`) ? 1 : 0;
      if (s > best || (s === best && s > 0 && i === 0)) {
        best = s;
        via = i;
      }
    });
    if (best) scored.push({ row, score: best + (via === 0 ? 0.5 : 0), matched: via > 0 ? row[8].split("|")[via - 1] : undefined });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.row[7] - a.row[7])
    .slice(0, limit)
    .map(({ row, matched }) => ({ ...toCity(row), ...(matched ? { matched } : {}) }));
}

// The city a name means exactly, as a list or a person writes it: accents
// and a trailing "City" or "DC" don't matter ("Montreal", "New York",
// "Quebec City", "Washington DC"), a country or region ("Vietnam", "Bay
// Area") means none.
// A city by its name as written, in this order: the name exactly ("Mexico
// City" is never Mexico in the Philippines; founder, 1 Dec 2026: 181 places
// were filed there), then without a "City" or "DC" written after it ("New
// York City", "Washington DC"), then a city called "<name> City" only in a
// state of that name ("New York" is New York City; "Michigan" is never
// Michigan City, Indiana, nor "Kansas" Kansas City, Missouri). A country's
// name only matches a city in that country.
export function cityNamed(name: string): City | null {
  const clean = (n: string) => fold(n).replace(/,$/, "").trim();
  const strip = (n: string) => n.replace(/\s+(city|d\.?\s?c\.?)$/, "").trim();
  const written = clean(name);
  const q = strip(written);
  if (q.length < 2) return null;
  const country = isCountryName(name) ? countryCodeOf(name) : null;
  const found = [...searchCities(written, 8), ...(q !== written ? searchCities(q, 8) : [])].filter((c) => !country || c.country === country);
  const named = (c: (typeof found)[number], n: string) => [c.name, c.matched].some((x) => !!x && clean(x) === n);
  return (
    found.find((c) => named(c, written)) ??
    (q !== written ? found.find((c) => named(c, q)) : undefined) ??
    found.find((c) => [c.name, c.matched].some((x) => !!x && strip(clean(x)) === q) && clean(c.region ?? "") === q) ??
    null
  );
}

export function cityById(id: string | undefined | null): City | null {
  const n = Number((id ?? "").replace(/^gn:/, ""));
  const row = n ? rows.find((r) => r[0] === n) : undefined;
  return row ? toCity(row) : null;
}

// Small cities (under 300,000 people, e.g. Koblenz, Metz) may get 2 picks
// rather than a weak third; bigger ones always fill to 3.
export function isSmallCity(id: string | undefined | null): boolean {
  const n = Number((id ?? "").replace(/^gn:/, ""));
  const row = n ? rows.find((r) => r[0] === n) : undefined;
  return !!row && row[7] < 300000;
}

// A starting guess before they say where they are: the biggest city in the
// phone's time zone (for search suggestions and prices; never stored).
// Old names some phones still report.
const ZONE_ALIASES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon", "Europe/Kiev": "Europe/Kyiv", "Asia/Dacca": "Asia/Dhaka", "Asia/Thimbu": "Asia/Thimphu",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires", "Australia/ACT": "Australia/Sydney", "Australia/NSW": "Australia/Sydney",
  "US/Eastern": "America/New_York", "US/Central": "America/Chicago", "US/Mountain": "America/Denver", "US/Pacific": "America/Los_Angeles",
};

export function cityForTimeZone(timeZone: string): City | null {
  const zone = ZONE_ALIASES[timeZone] ?? timeZone;
  let best: Row | null = null;
  for (const row of rows) if (row[6] === zone && (!best || row[7] > best[7])) best = row;
  return best ? toCity(best) : null;
}

// The city someone is in: the biggest city within a few km (so a point in
// a suburb counts as the city), else the nearest one at all.
export function cityAt(point: { lat: number; lng: number }): City | null {
  let nearest: { row: Row; km: number } | null = null;
  let biggestClose: Row | null = null;
  for (const row of rows) {
    if (Math.abs(row[4] - point.lat) > 1 || Math.abs(row[5] - point.lng) > 1.5) continue;
    const km = distanceKm(point, { lat: row[4], lng: row[5] });
    if (!nearest || km < nearest.km) nearest = { row, km };
    if (km <= 15 + Math.min(25, Math.sqrt(row[7]) / 100) && (!biggestClose || row[7] > biggestClose[7])) biggestClose = row;
  }
  const row = biggestClose ?? nearest?.row;
  return row ? toCity(row) : null;
}

// The country a place name is in when it names a country or one of its
// states ("Poland" → PL, "Korea" → KR, "US (nationwide)" → US,
// "Karnataka" → IN), else null ("Bay Area", "Siberia").
export function countryCodeOf(name: string): string | null {
  const q = fold(name.replace(/\(.*?\)/g, ""));
  if (q.length < 2) return null;
  if (q.length === 2 && countries[q.toUpperCase()]) return q.toUpperCase();
  const all = Object.entries(countries);
  const byName = all.find(([, [n]]) => fold(n) === q) ?? (q === "korea" ? all.find(([c]) => c === "KR") : all.find(([, [n]]) => fold(n).startsWith(`${q} `)));
  if (byName) return byName[0];
  return rows.find((row) => fold(row[2]) === q)?.[3] ?? null;
}

// A country's name ("Japan", "Viet Nam"), for telling a trip to a whole
// country from a trip to one city.
let countryNames: Set<string> | null = null;
export function isCountryName(name: string) {
  countryNames ??= new Set(Object.values(countries).map(([n]) => fold(n)));
  return countryNames.has(fold(name.split(",")[0]));
}

// Countries and regions whose name starts with what was typed ("Jap" →
// Japan; "Kash" → Jammu and Kashmir), for Plan a trip's "Where to?"
// (founder, 2 Dec 2026: "when i am typing a city or country it should
// show up"). Regions are the states and provinces in Feta's city list.
let regionList: { name: string; country: string }[] | null = null;
export function areasLike(query: string, limit = 3): { name: string; kind: "country" | "region"; countryName: string }[] {
  const q = fold(query);
  if (q.length < 2) return [];
  const starts = (n: string) => fold(n).startsWith(q) || fold(n).split(/[\s-]+/).some((w) => w.startsWith(q) && q.length >= 3);
  const out: { name: string; kind: "country" | "region"; countryName: string }[] = Object.values(countries)
    .filter(([n]) => starts(n))
    .slice(0, limit)
    .map(([n]) => ({ name: n, kind: "country", countryName: n }));
  regionList ??= [...new Map(rows.filter((r) => r[2]).map((r) => [`${r[2]}|${r[3]}`, { name: String(r[2]), country: countries[r[3]]?.[0] ?? r[3] }])).values()];
  for (const r of regionList) {
    if (out.length >= limit * 2) break;
    if (starts(r.name) && !out.some((o) => o.name === r.name)) out.push({ name: r.name, kind: "region", countryName: r.country });
  }
  return out;
}
