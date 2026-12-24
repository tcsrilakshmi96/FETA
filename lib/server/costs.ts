import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { after } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { limitNotice, type LimitWhat } from "@/lib/limits";

// Every paid call is counted while a request runs and written to api_costs
// at the end, one row per kind, with Google's standard list price (US
// dollars per call, before the free monthly allowance; India pricing is
// lower). Estimates, so the Monday report and the daily budget can see
// spend before the real bill arrives.
export const PRICE_USD = {
  places_nearby: 0.035, // Nearby Search Enterprise
  places_nearby_atmos: 0.04, // … + Atmosphere (vegetarian check)
  places_text: 0.035, // Text Search Enterprise
  places_text_atmos: 0.04,
  places_text_pro: 0.032, // Text Search Pro (event venues, trip destinations)
  places_details: 0.02, // Place Details Enterprise (live re-check)
  places_details_atmos: 0.025,
  places_details_pro: 0.017,
  places_details_essentials: 0.005, // a typed area's location
  places_text_ids: 0, // Text Search Essentials (IDs only): free
  places_autocomplete: 0.00283, // free when the session ends in a details call
  places_photo: 0.007,
  gemini_rank: 0.001, // ranking and reasons (tokens, roughly)
  gemini_maps: 0.025, // Grounding with Google Maps (What to order)
  gemini_search: 0.035, // Grounding with Google Search, about 2 queries (events)
  gemini_vision: 0.004, // reading up to 8 inspiration photos into styles (tokens, roughly)
  gemini_image: 0.045, // one drawing of a person in a style (Gemini image model)
  venice_chat: 0.006, // one Ask Feta reply (Venice, tokens, roughly; trackVenice counts the real tokens)
  venice_search: 0.01, // one web search inside an Ask Feta reply (Venice: $10 per 1,000, on top of the tokens)
} as const;
export type Sku = keyof typeof PRICE_USD;

const INR_PER_USD = Number(process.env.USD_INR ?? 88);

// Gemini is counted from what each reply says it used (founder, 21 Nov
// 2026: ₹2,100 of Gemini went in a day while flat guesses logged ₹480;
// thinking hard on brand research is far dearer than a guess). Google's
// list prices, US dollars per million tokens (thinking is billed as
// output), by the model the reply says served it; each web search the
// model runs is $14 per 1,000 (Gemini 3, after 5,000 free a month).
const GEMINI_USD_PER_M: Record<string, { input: number; output: number }> = {
  "gemini-3.5-flash": { input: 1.5, output: 9 },
  "gemini-3.6-flash": { input: 1.5, output: 7.5 },
};
const SEARCH_USD = 0.014;
const MAPS_GROUNDING_USD = 0.025;

type Tally = { units: number; usd: number };
type Store = { tally: Map<Sku, Tally>; later: Promise<unknown>[]; ask?: Ask; db: SupabaseClient | null; limit: Limit; mayPay?: Promise<boolean> };
// Who decides whether this request may spend: the person's daily limit
// (everyone's, by default), or the route itself, which has already checked
// in its own way (a friend's lookup with no account, Admin's health check,
// Claude's scripts, logged as route "script").
type Limit = "person" | "route";
const calls = new AsyncLocalStorage<Store>();

function add(sku: Sku, units: number, usd: number) {
  const t = calls.getStore()?.tally;
  if (!t) return;
  const was = t.get(sku) ?? { units: 0, usd: 0 };
  t.set(sku, { units: was.units + units, usd: was.usd + usd });
}

function track(sku: Sku, units = 1) {
  add(sku, units, units * PRICE_USD[sku]);
}

// Said when a paid call is refused because the person (or everyone) is over
// today's limit. Routes still check first, to say so nicely; this is the
// backstop for anything that forgot.
export class LimitReached extends Error {
  constructor(sku: Sku) {
    super(`Over today's limit: ${sku} not called`);
  }
}

// The one door every paid call goes through (founder, 24 Nov 2026: three
// audits in a row found a new feature that spent past someone's limit or
// wasn't written down, because each feature had to remember both). It
// refuses outside a logged request and past the limit, and counts the call
// itself: Gemini and Venice at what the reply says it used, Google Maps at
// its list price. A call cut off by its time limit counts at the flat price,
// as Google may still bill it. The eval fails on any paid address called
// anywhere else.
export async function paidFetch(sku: Sku, url: string, init: RequestInit = {}): Promise<Response> {
  // Only paid services go through here; a free fetch through it would be
  // logged as spend (audit, 24 Nov 2026: brand link checks were).
  if (!/^https:\/\/(places\.googleapis\.com|generativelanguage\.googleapis\.com|api\.venice\.ai)\//.test(url)) throw new Error(`${sku}: ${url.slice(0, 40)} isn't a paid service`);
  const store = calls.getStore();
  if (!store) throw new Error(`${sku}: a paid call outside withCosts would never be logged`);
  store.mayPay ??= store.limit === "route" ? Promise.resolve(true) : store.db ? budgetToday(store.db).then((b) => !b.over) : Promise.resolve(false);
  if (!(await store.mayPay)) throw new LimitReached(sku);
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (error) {
    track(sku);
    throw error;
  }
  if (url.includes("api.venice.ai")) {
    if (res.ok) {
      const data = await res.clone().json().catch(() => ({}));
      trackVenice(JSON.parse(String(init.body ?? "{}")).model ?? "", data);
    }
  } else if (url.includes("generativelanguage.googleapis.com")) {
    if (res.ok) trackGemini(sku, await res.clone().json().catch(() => null));
  } else if (res.ok) track(sku); // Google doesn't bill a refused call (audit, 24 Nov 2026)
  return res;
}

type Usage = { input: number; output: number; searches: number; model?: string };

// generateContent replies: usageMetadata and the searches in groundingMetadata.
function usageOfContent(data: Record<string, unknown>): Usage | null {
  const u = data.usageMetadata as Record<string, number> | undefined;
  if (!u) return null;
  const cand = (data.candidates as { groundingMetadata?: { webSearchQueries?: string[] } }[] | undefined)?.[0];
  return {
    input: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
    output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    searches: cand?.groundingMetadata?.webSearchQueries?.length ?? 0,
    model: data.modelVersion as string | undefined,
  };
}

// Interactions replies: usage, and a step per search.
function usageOfInteraction(data: Record<string, unknown>): Usage | null {
  const u = data.usage as Record<string, number> | undefined;
  if (!u) return null;
  const steps = (data.steps as { type?: string; arguments?: { queries?: unknown[] } }[] | undefined) ?? [];
  return {
    input: (u.total_input_tokens ?? 0) + (u.total_tool_use_tokens ?? 0),
    output: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0),
    searches: steps.filter((st) => st.type === "google_search_call").reduce((n, st) => n + (st.arguments?.queries?.length || 1), 0),
    model: data.model as string | undefined,
  };
}

// One Gemini reply, at what it really used; a reply without usage (or a
// model with no known price) falls back to the flat guess for its kind.
function trackGemini(sku: Sku, data: unknown) {
  const d = (data ?? {}) as Record<string, unknown>;
  const u = usageOfContent(d) ?? usageOfInteraction(d);
  // "gemini-3.5-flash-001" is priced as gemini-3.5-flash (audit, 24 Nov 2026).
  const rate = u && GEMINI_USD_PER_M[(u.model ?? "gemini-3.5-flash").replace(/^models\//, "").replace(/-preview.*$/, "").replace(/-\d{3}$/, "")];
  if (!u || !rate) return track(sku);
  // Grounding with Google Maps is billed per prompt, on top of the tokens
  // (audit, 24 Nov 2026: "What to order" was logged at a tenth of its cost).
  add(sku, 1, (u.input * rate.input + u.output * rate.output) / 1e6 + u.searches * SEARCH_USD + (sku === "gemini_maps" ? MAPS_GROUNDING_USD : 0));
}

// Venice (the founder's credits) at what each reply says it used, at
// Venice's list price for the model, US dollars per million tokens.
const VENICE_USD_PER_M: Record<string, { input: number; output: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-opus-5-5": { input: 4, output: 20 },
};
// Each reply says what it cost (`cost.usd`, its tokens plus any web search;
// checked 24 Dec 2026), so that is what's logged; the web search, when the
// model ran one, shows apart as venice_search, so Admin → Costs can see it.
function trackVenice(model: string, data: { usage?: { prompt_tokens?: number; completion_tokens?: number }; cost?: { usd?: unknown }; venice_parameters?: { web_search_citations?: unknown[] } }) {
  const searched = (data.venice_parameters?.web_search_citations?.length ?? 0) > 0;
  const search = searched ? PRICE_USD.venice_search : 0;
  if (searched) add("venice_search", 1, search);
  const rate = VENICE_USD_PER_M[model];
  const usd = data.cost?.usd;
  const said = typeof usd === "number" && Number.isFinite(usd) && usd >= 0 ? usd : null;
  if (said !== null) return add("venice_chat", 1, Math.max(0, said - search));
  if (!rate || !data.usage) return track("venice_chat");
  add("venice_chat", 1, ((data.usage.prompt_tokens ?? 0) * rate.input + (data.usage.completion_tokens ?? 0) * rate.output) / 1e6);
}

// Work that keeps going after the reply (a slow events search, the day's
// "Featured in" search) is counted with the request that started it: its
// costs are written once it has finished too. Before 21 Nov 2026 they were
// never written.
export function later(work: Promise<unknown> | (() => Promise<unknown>)) {
  const p = (typeof work === "function" ? work() : work).catch((error) => console.error(error));
  calls.getStore()?.later.push(p);
  after(() => p);
}

// What a request asked for, so the cost monitor can see the same ask
// repeated (founder, 23 Nov 2026: "where the search is being duplicated").
// `key` is anything that identifies the ask (hashed, never stored as is);
// `label` is a short description with no personal words, e.g.
// "tonight · food · Bengaluru" (never what someone typed).
export type Ask = { key: unknown; label?: string };

// Said from inside a route's work, once it knows what was asked.
export function askIs(ask: Ask) {
  const store = calls.getStore();
  if (store) store.ask = ask;
}

// Runs a route's work and logs what it spent, as the signed-in person: one
// api_costs row per kind of paid call, and one api_hits row for the request
// (Admin → Costs).
export async function withCosts<T>(db: SupabaseClient | null, route: string, work: () => Promise<T>, opts: { limit?: Limit } = {}): Promise<T> {
  const store: Store = { tally: new Map(), later: [], db, limit: opts.limit ?? "person" };
  const started = Date.now();
  try {
    return await calls.run(store, work);
  } finally {
    const ms = Date.now() - started;
    const rowsOf = (tally: Map<string, { units: number; usd: number }>) =>
      [...tally].filter(([, t]) => t.units > 0 || t.usd > 0).map(([sku, t]) => ({ route, sku, units: t.units, est_inr: Math.round(t.usd * INR_PER_USD * 100) / 100 }));
    // What the reply itself spent is written at once; work that finishes
    // after the reply (slow event searches, a city's guide posts) is written
    // when it's done, as its own rows (audit, 24 Nov 2026: waiting for it
    // meant a request cut off by its time limit logged nothing at all).
    const done = new Map([...store.tally].map(([sku, t]) => [sku, { ...t }]));
    const write = async () => {
      if (!db) return;
      const rows = rowsOf(done);
      const total = Math.round(rows.reduce((n, r) => n + r.est_inr, 0) * 100) / 100;
      const ask = store.ask;
      const hit = {
        route,
        // Keyed with the server's secret, so what was asked can't be guessed back (security audit, 24 Nov 2026).
        fingerprint: ask ? createHash("sha256").update(`${serverWriteKey()}|${route}|${JSON.stringify(ask.key)}`).digest("hex").slice(0, 20) : null,
        label: ask?.label?.slice(0, 80) ?? null,
        cost_inr: Math.min(total, 99999),
        services: Object.fromEntries(rows.map((r) => [r.sku, r.units])),
        ms,
      };
      await logCosts(db, rows, hit);
    };
    const writeLater = async () => {
      if (!db || !store.later.length) return;
      await Promise.allSettled(store.later);
      const extra = new Map([...store.tally].map(([sku, t]) => [sku, { units: t.units - (done.get(sku)?.units ?? 0), usd: t.usd - (done.get(sku)?.usd ?? 0) }]));
      const rows = rowsOf(extra);
      if (rows.length) await logCosts(db, rows, null);
    };
    // Written after the reply, so no one waits for it (every photo and
    // search did); outside a request, straight away.
    try {
      after(write);
      after(writeLater);
    } catch {
      await write();
      await writeLater();
    }
  }
}

export const DAILY_BUDGET_INR = Number(process.env.DAILY_BUDGET_INR ?? 1500);
// What one person can spend in a day, so no one uses up everyone's (audit,
// 20 Nov 2026; raised to about 10 fresh lists for the testing phase, founder
// 21 Nov 2026). Admins don't count.
export const USER_BUDGET_INR = Number(process.env.USER_DAILY_BUDGET_INR ?? 1000);
// Test accounts (?qa=1) have their own pool and never use real people's
// (founder, 21 Nov 2026; raised the same day for the testing phase, when a
// tester was stopped after two lists).
export const TEST_BUDGET_INR = Number(process.env.TEST_DAILY_BUDGET_INR ?? 5000);
export const TEST_USER_BUDGET_INR = Number(process.env.TEST_USER_DAILY_BUDGET_INR ?? 1000);
// New searches for picks a day: everyone's (real people, or test accounts
// together) and one person's.
const DAILY_LIMIT = Number(process.env.PICKS_DAILY_LIMIT ?? 600);
const USER_DAILY_LIMIT = Number(process.env.PICKS_USER_DAILY_LIMIT ?? 60);
// What one new set of picks costs, to turn money left into searches left:
// their own average today, else about ₹100 (21 Nov 2026: live checks of
// curated places, event venues and photos; ₹15 was a guess and the count
// ran out without warning).
const SET_INR = 100;

// How many new searches this person has left today (India time), from
// whichever runs out first: their searches, their spend, or their pool's
// (real people's, or test accounts'). If it can't be read, paid work stops
// rather than running with no limit.
export async function budgetToday(db: SupabaseClient): Promise<{ over: boolean; left: number; test?: boolean }> {
  const { data, error } = await db.rpc("budget_today");
  if (error || !data) {
    console.error("budget check", error?.message);
    return { over: true, left: 0 };
  }
  const b = data as { is_test: boolean; pool: number; mine: number; searches: number; searches_mine: number };
  const [pool, mine] = b.is_test ? [TEST_BUDGET_INR, TEST_USER_BUDGET_INR] : [DAILY_BUDGET_INR, USER_BUDGET_INR];
  const perSet = b.searches_mine > 0 && Number(b.mine) > 0 ? Math.max(20, Number(b.mine) / b.searches_mine) : SET_INR;
  const left = Math.max(
    0,
    Math.min(USER_DAILY_LIMIT - b.searches_mine, DAILY_LIMIT - b.searches, Math.floor((mine - Number(b.mine)) / perSet), Math.floor((pool - Number(b.pool)) / SET_INR)),
  );
  return { over: Number(b.pool) >= pool || Number(b.mine) >= mine, left, test: b.is_test };
}

export async function overBudget(db: SupabaseClient): Promise<boolean> {
  return (await budgetToday(db)).over;
}

// The person's time zone, from where Vercel sees the request come from
// (none when running locally: India time).
export async function requestTimeZone(): Promise<string | undefined> {
  return (await headers()).get("x-vercel-ip-timezone") ?? undefined;
}

// What a screen says when today's limit is reached, in their own time.
export async function limitNoticeHere(what: LimitWhat): Promise<string> {
  return limitNotice(what, await requestTimeZone());
}

// Building the style brand library (Feta's research, brand lookups) has its
// own daily cap and doesn't count toward the one above (founder, 20 Nov 2026).
export const LIBRARY_BUDGET_INR = Number(process.env.LIBRARY_BUDGET_INR ?? 1500);

export async function librarySpentToday(db: SupabaseClient): Promise<number> {
  const { data, error } = await db.rpc("library_spend_today_inr");
  // Can't be read: counted as spent, so nothing more is spent (audit, 6 Dec
  // 2026; every other limit refuses the same way).
  return error ? Infinity : Number(data ?? 0);
}

// Shared things only Feta's server writes (backend audit, 23 Nov 2026;
// migration 20261123130000): functions that check the server key. Until
// that migration runs, the old direct writes still work.
// The key the database checks for writes only Feta's server makes. Its own
// key since 24 Nov 2026 (security audit: the n8n report key could write
// too). Admin's health box says so when it doesn't work.
export const serverWriteKey = () => process.env.FETA_WRITE_KEY ?? "";
const SERVER_KEY = serverWriteKey;
const notThereYet = (message?: string) => !!message && /could not find the function|does not exist|schema cache/i.test(message);

export async function saveEventsCache(db: SupabaseClient, key: string, events: unknown, html: string, hours: number) {
  const { error } = await db.rpc("save_events_cache", { p_key: SERVER_KEY(), p_cache_key: key, p_events: events, p_html: html, p_hours: hours });
  if (!error) return { error: null };
  if (!notThereYet(error.message)) return { error };
  return db.from("events_cache").upsert({ key, events, search_html: html, expires_at: new Date(Date.now() + hours * 3600 * 1000).toISOString() });
}

// Claims a day's shared search for a city (Featured in, guide posts): true
// only for the one search that gets it, so two at once never both pay
// (audit, 24 Nov 2026). Before the database has the function, as before.
export async function claimEventsCache(db: SupabaseClient, key: string, minutes: number): Promise<boolean> {
  const { data, error } = await db.rpc("claim_events_cache", { p_key: SERVER_KEY(), p_cache_key: key, p_minutes: minutes });
  if (!error) return data === true;
  if (!notThereYet(error.message)) return false;
  return !(await saveEventsCache(db, key, [], "", minutes / 60)).error;
}

async function logCosts(db: SupabaseClient, rows: { route: string; sku: string; units: number; est_inr: number }[], hit: Record<string, unknown> | null) {
  const { error } = await db.rpc("log_costs", { p_key: SERVER_KEY(), p_costs: rows, p_hit: hit });
  if (!error) return;
  if (!notThereYet(error.message)) return console.error("cost log", error.message);
  const [costs, hits] = await Promise.all([rows.length ? db.from("api_costs").insert(rows) : Promise.resolve({ error: null }), hit ? db.from("api_hits").insert(hit) : Promise.resolve({ error: null })]);
  if (costs.error) console.error("cost log", costs.error.message);
  if (hits.error) console.error("hit log", hits.error.message);
}

// A database client with no account (a friend opening a shared place).
export function anonDb(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Today's spend by real people, for a lookup with no account; null when it
// can't be read (before the migration runs).
export async function realSpendToday(db: SupabaseClient): Promise<number | null> {
  const { data, error } = await db.rpc("real_spend_today", { p_key: SERVER_KEY() });
  return error ? null : Number(data ?? 0);
}

// What friends opening shared links (no account) spent today, and their own
// daily budget (security audit, 24 Nov 2026); null when it can't be read.
export const LOOKUP_BUDGET_INR = Number(process.env.LOOKUP_DAILY_BUDGET_INR ?? 200);
export async function lookupSpendToday(db: SupabaseClient): Promise<number | null> {
  const { data, error } = await db.rpc("lookup_spend_today", { p_key: SERVER_KEY() });
  return error ? null : Number(data ?? 0);
}
