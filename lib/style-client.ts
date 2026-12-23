"use client";

import type { City } from "@/lib/cities";
import { distanceKm } from "@/lib/cities";
import { fetchNightPlaces, loadPlans } from "@/lib/night-client";
import { loadOrigin } from "@/lib/origin";
import { currentUserId, supabase } from "@/lib/supabase";
import { brandPrice, shopLink, type BrandPrice, type Look, type LookFor, type Wears } from "@/lib/style";
import type { Currency } from "@/lib/currency";

// Style on the phone (founder, 20 Nov 2026): the person's style profile,
// photos made small before they're read, their drawings (kept only on this
// phone, never on Feta's servers), brands from the library, and what to
// wear tonight.

export type StyleProfile = {
  wears: Wears;
  styles: string[];
  readFromPhotos: number;
  budget: string[];
  homegrownOnly: boolean;
  onYou: boolean;
  votes: { look: string; verdict: "love" | "not_me"; at: string }[];
  cues: string[]; // what Feta saw in their photos, in style words (never the photos)
  wardrobe: string[]; // pieces they have ("I have one"), used in every look
  offNotes: string[]; // what was off ("Too dressy"), so the next looks fix it
};

async function token() {
  await currentUserId();
  const { data } = await supabase().auth.getSession();
  return data.session?.access_token ?? null;
}

async function post<T>(path: string, body: unknown): Promise<T | null> {
  const t = await token();
  if (!t) return null;
  try {
    // A stuck request gives up instead of leaving "Picking a look…" forever,
    // but never before the server would have answered: a look's picture
    // takes up to 75 s there (picture and dots), reading photos up to 40 s,
    // looks up to 60 s (a first try and a redo; testers, 26 Nov 2026: cut off
    // at 35 s, the phone started again and the wait doubled).
    const wait = path.endsWith("/picture") ? 85000 : path.endsWith("/read") ? 45000 : 62000;
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(wait) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export async function loadStyleProfile(): Promise<StyleProfile | null> {
  if (!(await currentUserId())) return null;
  const { data } = await supabase().from("style_profiles").select("*").maybeSingle();
  if (!data) return null;
  return { wears: data.wears, styles: data.styles ?? [], readFromPhotos: data.read_from_photos ?? 0, budget: data.budget ?? [], homegrownOnly: !!data.homegrown_only, onYou: !!data.on_you, votes: data.outfit_votes ?? [], cues: data.cues ?? [], wardrobe: data.wardrobe ?? [], offNotes: data.off_notes ?? [] };
}

// True once it's saved, so a screen moves on only then (testers, 26 Nov
// 2026: setup stuck on "Saving…" after the budget). Gives up after 12 s.
export async function saveStyleProfile(p: StyleProfile, city: City | null): Promise<boolean> {
  const userId = await Promise.race([currentUserId(), new Promise<null>((r) => setTimeout(() => r(null), 12000))]);
  if (!userId) return false;
  const row = {
      user_id: userId,
      wears: p.wears,
      styles: p.styles,
      read_from_photos: p.readFromPhotos,
      budget: p.budget,
      homegrown_only: p.homegrownOnly,
      on_you: p.onYou,
      outfit_votes: p.votes.slice(-40),
      cues: p.cues.slice(0, 8),
      wardrobe: p.wardrobe.slice(-40),
      off_notes: p.offNotes.slice(-12),
      city_id: city?.id ?? null,
      country: city?.country ?? null,
      time_zone: city?.timeZone ?? null,
      currency: city?.currency ?? null,
      updated_at: new Date().toISOString(),
    };
  const { error } = await supabase().from("style_profiles").upsert(row).abortSignal(AbortSignal.timeout(12000));
  if (error) console.error("Saving style failed", error.message);
  return !error;
}

// A photo made small (longest side 900 px, JPEG) so reading is quick and cheap.
export function shrink(file: File, max = 900): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Couldn't open that photo"));
    };
    img.src = url;
  });
}

// Whether today's limit leaves room for Style, asked before setup's questions.
export function styleLimit() {
  return post<{ notice?: string }>("/api/style/limit", {});
}

export function readStylePhotos(photos: string[], wears: Wears) {
  return post<{ photos?: { saw: string; styles: string[] }[]; styles?: { id: string; why: string; photos: number[] }[]; notice?: string }>("/api/style/read", { photos, wears });
}

// Their photo and drawings live in this phone's storage only.
const DB_NAME = "feta-style";
function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kept");
    open.onsuccess = () => {
      // Another tab deleting the phone's copy is never held up by this one.
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
    open.onerror = () => reject(open.error);
  });
}

// Each use closes its connection when done, so deleting the phone's copy
// (another account, sign-out, delete; forgetPhone) is never held up by an
// open one (security audit, 26 Nov 2026: their own photos live here).
export async function keepOnPhone(key: string, value: string | null) {
  try {
    const db = await idb();
    const tx = db.transaction("kept", "readwrite");
    if (value === null) tx.objectStore("kept").delete(key);
    else tx.objectStore("kept").put(value, key);
    tx.oncomplete = tx.onerror = tx.onabort = () => db.close();
  } catch {
    // Private browsing: the drawings simply aren't kept.
  }
}

export async function fromPhone(key: string): Promise<string | null> {
  try {
    const db = await idb();
    return await new Promise((resolve) => {
      const get = db.transaction("kept").objectStore("kept").get(key);
      get.onsuccess = () => resolve((get.result as string) ?? null);
      get.onerror = () => resolve(null);
    }).finally(() => db.close()) as string | null;
  } catch {
    return null;
  }
}

// Their inspiration photos and what Feta saw in each (founder, 25 Nov 2026:
// "when we go back my previous styles and photos should be saved"), kept on
// their account so they come back after signing out and in or on another
// phone (founder, 26 Nov 2026: "I think we should keep the photos";
// `style_inspiration`, only they can read it, deleted with the account), and
// on the phone so Style setup opens with them at once. Never sent to the AI again.
const INSPO = "inspo";
export type KeptInspiration = { photos: string[]; reads: { saw: string; styles: string[] }[] };
const tidy = (k: Partial<KeptInspiration> | null): KeptInspiration | null =>
  Array.isArray(k?.photos) && k.photos.length ? { photos: k.photos.slice(0, 8), reads: Array.isArray(k.reads) ? k.reads.slice(0, 8) : [] } : null;
// The account's copy is the one that counts (audits, 26 Nov 2026: a phone's
// old copy could come back, or reach another account on a shared phone);
// the phone's is a copy for when the account can't be read. The phone is
// claimed first (`currentUserId`), so another account's copy is gone before
// anything is read or written. Account writes go one at a time, only the
// latest waiting, so a quick add and remove never lands out of order.
let waiting: { k: KeptInspiration | null } | null = null;
let writing = false;
async function writeAccount() {
  writing = true;
  while (waiting) {
    const { k } = waiting;
    waiting = null;
    try {
      const me = await currentUserId();
      if (!me) continue;
      const db = supabase().from("style_inspiration");
      const { error } = k ? await db.upsert({ user_id: me, photos: k.photos, reads: k.reads, updated_at: new Date().toISOString() }) : await db.delete().eq("user_id", me);
      if (error) console.warn("Inspiration photos not kept on the account", error.message);
    } catch {
      // Kept on this phone at least.
    }
  }
  writing = false;
}
// phoneOnly: the account's copy couldn't be read, so it isn't overwritten.
export async function keepInspiration(k: KeptInspiration, opts: { phoneOnly?: boolean } = {}) {
  const kept = tidy(k);
  await currentUserId();
  await keepOnPhone(INSPO, kept ? JSON.stringify(kept) : null);
  if (opts.phoneOnly) return;
  waiting = { k: kept };
  if (!writing) void writeAccount();
}
// synced: read from the account (false: the phone's copy, the account
// couldn't be read).
export async function loadInspiration(): Promise<{ kept: KeptInspiration | null; synced: boolean }> {
  await currentUserId();
  try {
    const { data, error } = await supabase().from("style_inspiration").select("photos, reads").maybeSingle();
    if (error) throw new Error(error.message);
    const kept = tidy(data as KeptInspiration | null);
    await keepOnPhone(INSPO, kept ? JSON.stringify(kept) : null);
    return { kept, synced: true };
  } catch {
    try {
      const raw = await fromPhone(INSPO);
      return { kept: raw ? tidy(JSON.parse(raw) as KeptInspiration) : null, synced: false };
    } catch {
      return { kept: null, synced: false };
    }
  }
}

// "On me" is gone for now (founder, 25 Nov 2026: a look made on her photo
// didn't keep her face): their photo and every picture made on it leave the
// phone; outfit pictures stay.
export async function forgetOnMe() {
  try {
    const db = await idb();
    const store = db.transaction("kept", "readwrite").objectStore("kept");
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      const all = store.getAllKeys();
      all.onsuccess = () => resolve(all.result);
      all.onerror = () => resolve([]);
    });
    for (const k of keys) if (k === "selfie" || /^(pic|spots)-me:/.test(String(k))) store.delete(k);
    store.transaction.oncomplete = store.transaction.onerror = () => db.close();
  } catch {
    // Nothing kept.
  }
}

// Tonight's saved plan (Saved → Plans), read live: names, kinds and the walk.
export type TonightPlan = { stops: { name: string; kind: string; time?: string }[]; walkKm: number | null; title: string };

// What Feta is dressing them for: a plan or place they chose (Plan my
// evening, "What to wear" on a plan or place), so Style uses it. Never Home's
// suggested plan (founder, 21 Nov 2026: "it has automatically chosen my plan
// for me"). Kept for the day on this phone, so reopening the app keeps it
// (review, 22 Nov 2026: a plan from "See the look" was gone after reopening).
const CHOSEN_FOR = "feta.style.for";
export function setWearFor(plan: TonightPlan) {
  setLookFor(lookForPlan(plan));
}
export function setLookFor(f: LookFor | null) {
  try {
    if (f) localStorage.setItem(CHOSEN_FOR, JSON.stringify({ f, day: cityDay() }));
    else localStorage.removeItem(CHOSEN_FOR);
  } catch {
    // Style asks instead.
  }
}
export function chosenLookFor(): LookFor | null {
  try {
    const kept = JSON.parse(localStorage.getItem(CHOSEN_FOR) ?? "null") as { f: LookFor; day: string } | null;
    if (kept && kept.day === cityDay()) return kept.f;
    // Gone once the day is over: it can hold place names (audit, 24 Nov 2026).
    if (kept) localStorage.removeItem(CHOSEN_FOR);
    return null;
  } catch {
    return null;
  }
}
export function lookForPlan(plan: TonightPlan, tomorrow = false): LookFor {
  return { key: `plan:${plan.stops.map((s) => s.name).join("|")}`.slice(0, 200), text: plan.title, where: "plan", stops: plan.stops, walkKm: plan.walkKm, tomorrow };
}

// From a plan on the phone (Plan my evening) or one place (its details).
const KIND_WORD: Record<string, string> = { EAT: "dinner", DRINK: "drinks", DO: "something to do" };
export function planFromStops(stops: { name: string; kind: string; time?: Date }[], walkKm: number | null): TonightPlan {
  const clock = (d: Date) => new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).format(d).replace(":00", "").replace(" ", "");
  return {
    stops: stops.map((s) => ({ name: s.name, kind: KIND_WORD[s.kind] ?? s.kind.toLowerCase(), time: s.time ? clock(s.time) : undefined })),
    walkKm: walkKm && walkKm < 3 ? walkKm : null,
    title: stops.map((s, i) => (i === 0 && s.time ? `${s.name} at ${clock(s.time)}` : s.name)).join(", then "),
  };
}

// Kept on the phone for an hour, per plan, like picks (audit, 24 Nov 2026:
// Home and Style read the plan's places live, about ₹1.7 each, every time
// they opened).
const TONIGHT = "feta.style.tonight";
export async function tonightPlan(): Promise<TonightPlan | null> {
  // Today in their city, as the rest of Style (audit, 24 Nov 2026).
  const today = cityDay();
  const plan = (await loadPlans()).find((p) => p.day === today);
  if (!plan) {
    try {
      localStorage.removeItem(TONIGHT);
    } catch {}
    return null;
  }
  const key = `${today}|${plan.startMinute}|${plan.placeIds.join(",")}`;
  try {
    const kept = JSON.parse(localStorage.getItem(TONIGHT) ?? "null") as { key: string; at: number; plan: TonightPlan } | null;
    if (kept?.key === key && Date.now() - kept.at < 3600 * 1000) return kept.plan;
    // Place names are never kept past the hour (audit, 24 Nov 2026).
    if (kept) localStorage.removeItem(TONIGHT);
  } catch {}
  const made = await readTonight(plan);
  try {
    if (made) localStorage.setItem(TONIGHT, JSON.stringify({ key, at: Date.now(), plan: made }));
  } catch {}
  return made;
}

async function readTonight(plan: { placeIds: string[]; startMinute: number }): Promise<TonightPlan | null> {
  const read = await fetchNightPlaces(plan.placeIds);
  const places = read?.places ?? [];
  if (!places.length) return null;
  const kindWord = { EAT: "dinner", DRINK: "drinks", DO: "something to do" } as const;
  let walk = 0;
  for (let i = 1; i < places.length; i++) walk += distanceKm(places[i - 1], places[i]);
  const h = Math.floor(plan.startMinute / 60);
  const m = plan.startMinute % 60;
  const time = `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
  return {
    stops: places.map((p, i) => ({ name: p.name, kind: kindWord[p.kind], time: i === 0 ? time : undefined })),
    walkKm: walk && walk < 3 ? walk : null,
    title: `${places[0].name} at ${time}${places.length > 1 ? `, then ${places.length === 2 ? places[1].name : `${places.length - 1} more`}` : ""}`,
  };
}

// The city's clock (never the phone's: tester, 22 Nov 2026: "Sunday
// afternoon" in the morning): today's date there, the hour, and the time.
function cityZone() {
  return loadOrigin()?.city.timeZone;
}
export function cityDay(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const timeZone = cityZone();
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(d);
}
export function cityNow() {
  const timeZone = cityZone();
  const now = new Date();
  const z = timeZone ? { timeZone } : {};
  return {
    hour: Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, ...z }).format(now)) % 24,
    // With the date, so the stylist dresses for the season there.
    localTime: new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true, ...z }).format(now),
    clock: new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, ...z }).format(now).replace(" ", " "),
    date: new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", ...z }).format(now).replace(",", ""),
  };
}

// The day's looks for one outing, kept on their account (migration
// 20261123100000) so the look stays put and comes back on any phone, and
// coming back costs nothing.
export type LookSet = { id: string; day: string; forKey: string; forText: string; forDetail: LookFor | null; setNo: number; looks: Look[]; chosen: number | null };
type SetRow = { id: string; day: string; for_key: string; for_text: string; for_detail: LookFor | null; set_no: number; looks: Look[]; chosen: number | null };
const setOf = (r: SetRow): LookSet => ({ id: r.id, day: r.day, forKey: r.for_key, forText: r.for_text, forDetail: r.for_detail ?? null, setNo: r.set_no, looks: r.looks ?? [], chosen: r.chosen });
const SET_COLS = "id, day, for_key, for_text, for_detail, set_no, looks, chosen";

export async function loadSet(day: string, forKey: string): Promise<LookSet | null> {
  if (!(await currentUserId())) return null;
  const { data } = await supabase().from("style_sets").select(SET_COLS).eq("day", day).eq("for_key", forKey).order("set_no", { ascending: false }).limit(1).maybeSingle();
  return data ? setOf(data as SetRow) : null;
}

// The look they chose for a day, whatever it was for.
export async function wornOn(day: string): Promise<LookSet | null> {
  if (!(await currentUserId())) return null;
  const { data } = await supabase().from("style_sets").select(SET_COLS).eq("day", day).not("chosen", "is", null).order("chosen_at", { ascending: false }).limit(1).maybeSingle();
  return data ? setOf(data as SetRow) : null;
}

// Looks you wore, newest first.
export async function wornLooks(limit = 12): Promise<LookSet[]> {
  if (!(await currentUserId())) return [];
  const { data } = await supabase().from("style_sets").select(SET_COLS).not("chosen", "is", null).order("chosen_at", { ascending: false }).limit(limit);
  return ((data ?? []) as SetRow[]).map(setOf);
}

export type LooksReply = { set?: LookSet; notice?: string; limited?: boolean };

// A new set of 3 looks for an outing (after "What's off?" or "3 more", the
// next set number, avoiding what was shown).
export async function newSet(f: LookFor, day: string, cityId: string, setNo: number, avoid: string[], city: City | null): Promise<LooksReply> {
  const res = await post<{ looks?: Look[]; notice?: string; limited?: boolean }>("/api/style/looks", { for: f, cityId, localTime: cityNow().localTime, avoid });
  if (!res) return { notice: "Feta couldn't reach the server. Check your connection and try again." };
  if (!res.looks?.length) return { notice: res.notice, limited: res.limited };
  const userId = await currentUserId();
  const row = { user_id: userId, day, for_key: f.key, for_text: f.text, for_detail: f, set_no: setNo, looks: res.looks, city_id: city?.id ?? null, country: city?.country ?? null, time_zone: city?.timeZone ?? null, currency: city?.currency ?? null };
  const { data, error } = await supabase().from("style_sets").upsert(row, { onConflict: "user_id,day,for_key,set_no" }).select(SET_COLS).single();
  if (error) console.error("Saving looks failed", error.message);
  return { set: data ? setOf(data as SetRow) : { id: "", day, forKey: f.key, forText: f.text, forDetail: f, setNo, looks: res.looks, chosen: null } };
}

// One piece changed, the rest kept; saved into the set.
export async function swapInSet(set: LookSet, f: LookFor, cityId: string, lookIndex: number, pieceIndex: number, tried: string[]): Promise<{ set?: LookSet; notice?: string }> {
  const res = await post<{ look?: Look; notice?: string }>("/api/style/looks", { for: f, cityId, localTime: cityNow().localTime, swap: { look: set.looks[lookIndex], index: pieceIndex, tried } });
  if (!res?.look) return { notice: res?.notice ?? "Couldn't find another one just now." };
  // A new id: the picture shows the new piece, made from the one before
  // with only that piece changed.
  const look = { ...res.look, id: `${set.looks[lookIndex].id}s${tried.length}` };
  const was = set.looks[lookIndex].pieces[pieceIndex];
  const now = look.pieces[pieceIndex];
  if (was && now) editedFrom.set(look.id, { from: set.looks[lookIndex].id, slot: was.slot, was: was.name, now: now.name });
  const looks = set.looks.map((l, i) => (i === lookIndex ? look : l));
  if (set.id) await supabase().from("style_sets").update({ looks }).eq("id", set.id);
  return { set: { ...set, looks } };
}

// Wear this: one look a day (any earlier choice that day is let go).
// True once saved; each write gives up after 12 s.
export async function chooseLook(set: LookSet, index: number | null): Promise<boolean> {
  if (!set.id) return true;
  const t = () => AbortSignal.timeout(12000);
  if (index !== null) {
    const { error } = await supabase().from("style_sets").update({ chosen: null, chosen_at: null }).eq("day", set.day).not("chosen", "is", null).abortSignal(t());
    if (error) return (console.error("Saving the look failed", error.message), false);
  }
  const { error } = await supabase().from("style_sets").update({ chosen: index, chosen_at: index === null ? null : new Date().toISOString() }).eq("id", set.id).abortSignal(t());
  if (error) console.error("Saving the look failed", error.message);
  return !error;
}

// A look's realistic picture, made once when it's shown (about ₹4) and kept
// on this phone under the look's id: an outfit board (founder, 23 Nov 2026:
// never a sketch), also kept on their account (look_pictures) so another
// phone doesn't make it again.
const picturesAsked = new Map<string, Promise<string | null>>();
// Why the last picture couldn't be made (today's limit, test mode), to say so.
let pictureNotice: string | null = null;
export function takePictureNotice() {
  const n = pictureNotice;
  pictureNotice = null;
  return n;
}
// Looks made by swapping one piece: which look, and what changed.
const editedFrom = new Map<string, { from: string; slot: string; was: string; now: string }>();
// The outfit board (no person), kept on this phone and on their account.
const picKey = (look: Look) => `pic:${look.id}`;
const spotsKey = (look: Look) => `spots:${look.id}`;
export function lookPicture(look: Look, wears: Wears): Promise<string | null> {
  const key = picKey(look);
  const waiting = picturesAsked.get(key);
  if (waiting) return waiting;
  const work = (async () => {
    const kept = await fromPhone(key);
    if (kept) return kept;
    if (await currentUserId()) {
      const { data } = await supabase().from("look_pictures").select("image, spots").eq("look_id", look.id.slice(0, 40)).maybeSingle();
      if (data?.image) {
        await keepOnPhone(key, data.image);
        if (data.spots) await keepOnPhone(spotsKey(look), JSON.stringify(data.spots));
        return data.image as string;
      }
    }
    const e = editedFrom.get(look.id);
    const before = e ? await fromPhone(picKey({ ...look, id: e.from })) : null;
    const r = await post<{ image?: string; notice?: string }>("/api/style/picture", { look, wears, ...(e && before ? { edit: { image: before, slot: e.slot, was: e.was, now: e.now } } : {}) });
    if (r?.image) await keepOnPhone(key, r.image);
    if (!r?.image) {
      picturesAsked.delete(key);
      pictureNotice = r?.notice ?? "Couldn't make the picture just now. Try again in a minute.";
    }
    return r?.image ?? null;
  })();
  picturesAsked.set(key, work);
  return work;
}
// Where each piece sits in the look's picture (x, y as fractions), when known.
// pic: the picture on screen, so the dots are that picture's.
// Not on the phone yet: from their account, where the picture's spots are
// kept once found (a few seconds after the picture arrives).
export async function keptSpots(look: Look): Promise<([number, number] | null)[] | null> {
  const fits = (v: unknown) => (Array.isArray(v) && v.length === look.pieces.length ? (v as ([number, number] | null)[]) : null);
  try {
    const v = fits(JSON.parse((await fromPhone(spotsKey(look))) ?? "null"));
    if (v) return v;
    if (!(await currentUserId())) return null;
    const { data } = await supabase().from("look_pictures").select("spots").eq("look_id", look.id.slice(0, 40)).maybeSingle();
    const found = fits(data?.spots);
    if (found) await keepOnPhone(spotsKey(look), JSON.stringify(found));
    return found;
  } catch {
    return null;
  }
}
// On this phone, else the outfit board kept on their account (free), so a
// look worn on one phone shows on another (audit, 24 Nov 2026).
export async function keptPicture(look: Look): Promise<{ image: string } | null> {
  const image = await fromPhone(picKey(look));
  if (image) return { image };
  if (!(await currentUserId())) return null;
  const { data } = await supabase().from("look_pictures").select("image, spots").eq("look_id", look.id.slice(0, 40)).maybeSingle();
  if (!data?.image) return null;
  await keepOnPhone(picKey(look), data.image);
  if (data.spots) await keepOnPhone(spotsKey(look), JSON.stringify(data.spots));
  return { image: data.image as string };
}

// Brands for their styles that sell in their country, from the library:
// "ships from abroad" only with international shipping (not offered yet),
// never a rejected tag. Homegrown = started in that country.
export type BrandCard = {
  id: string;
  name: string;
  website: string | null;
  logo: string | null;
  homegrown: boolean;
  why: string;
  style: string;
  priceFeel: string | null;
  price: BrandPrice; // from a checked price in their currency, else "explore"
  link: { href: string; label: string }; // their country's store, never another's
  approved: boolean;
  fetaPick?: boolean; // the founder loves it (★ Feta Pick)
  note?: string | null; // her note
  lovers?: number; // other people who love and recommend it
  youLove?: boolean;
  forYou?: string; // why it suits them, from the ranking
  backup?: boolean; // sold in many countries, not yet checked in theirs
  sample?: string | null; // a piece the research saw on sale there, for Search (never shown)
};

type Row = {
  style_id: string;
  association: string;
  visible_cues: string;
  review_status: string;
  brands: { id: string; name: string; website: string | null; logo_url: string | null; origin_country: string | null; wears: string | null; brand_markets: Market[] };
};
type Market = { country: string; presence_type: string; presence_url: string | null; presence_ok: boolean | null; price_feel: string | null; sample_price: number | null; sample_currency: string | null; checked_date: string | null; sample_item?: string | null };
const MARKET = "country, presence_type, presence_url, presence_ok, price_feel, sample_price, sample_currency, sample_item, checked_date";

// Research notes meant for the founder, not for people ("(MX URL live,
// bot-blocked to scripts)", "Viewed catalog:"), taken out of what's shown.
// The research's notes, as a line about the clothes: no prices or where
// it's stocked (audit, 20 Nov 2026: "2,499 to 3,499 INR; Shoppers Stop…").
function cleanCues(t: string) {
  return t
    .replace(/\([^)]*(url|bot|script|verified|evidence|blocked|checked|pending|inspected|own page|document)[^)]*\)/gi, "")
    .replace(/^(viewed catalog|inspected|observed)\s*:\s*/i, "")
    .split(/;\s*/)
    .map((part) => part.replace(/[,(]?\s*(?:[₹$€£]|\b(?:INR|USD|EUR|GBP|AED|Rs\.?)\b)\s*[\d,.]+.*$|[,(]?\s*\b[\d,.]+\s*(?:to|–|-)\s*[\d,.]+\s*(?:INR|USD|EUR|GBP|AED|Rs)\b.*$/i, "").trim())
    .filter((part) => part && !/\b(stocked|sold at|available at|retail(?:er|s)?|stockists?|marketplace|price[sd]?)\b/i.test(part))
    // A part that is only names ("Shoppers Stop and Myntra") is where it's sold.
    .filter((part) => !/^(?:[A-Z][\w'&.-]*(?:\s+|$)|(?:and|&)\s+|,\s*)+$/.test(part))
    .join("; ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Brands above their clothes budget are left out, as places above their
// spend are (founder, 21 Nov 2026: a tester saw brands over her budget), and
// so is one with no price and no price level (founder, 22 Nov 2026: shown
// only when research puts it in their range); one they love themselves
// stays. Priced ones come before "prices not checked" ones (`brandPrice`).
// A style with fewer than this many brands confirmed in their country gets
// backups: brands sold in at least GLOBAL_MARKETS countries.
const BACKUP_MIN = 6;
const GLOBAL_MARKETS = 4;

export type BrandCity = { country: string; countryName: string; currency: Currency };
// backups: false for Search across every style (the whole library's backups
// would be too many to read at once).
export async function brandsFor(styles: string[], city: BrandCity, wears: Wears, budget: string[], opts: { backups?: boolean } = {}): Promise<BrandCard[]> {
  const { country, countryName, currency } = city;
  if (!styles.length || !(await currentUserId())) return [];
  const { data, error } = await supabase()
    .from("brand_styles")
    .select(`style_id, association, visible_cues, review_status, brands!inner (id, name, website, logo_url, origin_country, wears, brand_markets!inner (${MARKET}))`)
    .in("style_id", styles)
    .neq("review_status", "rejected")
    // A tag people agreed on shows once Admin approves it (audit, 23 Nov 2026).
    .or("found_by.neq.people,review_status.eq.approved")
    .eq("brands.brand_markets.country", country);
  if (error) {
    console.error("Loading brands failed", error.message);
    return [];
  }
  const fitsWear = (w: string | null) => !w || wears === "both" || w === "unisex" || w === "women+men" || w === wears;
  const cards: BrandCard[] = ((data ?? []) as unknown as Row[])
    .map((r) => ({ r, market: r.brands.brand_markets.find((m) => m.country === country) }))
    .filter(({ r, market }) => market && market.presence_type !== "ships from abroad" && fitsWear(r.brands.wears))
    .sort((a, b) => styles.indexOf(a.r.style_id) - styles.indexOf(b.r.style_id) || Number(b.r.review_status === "approved") - Number(a.r.review_status === "approved") || Number(b.r.association === "main") - Number(a.r.association === "main"))
    .map(({ r, market }) => ({
      id: r.brands.id,
      name: r.brands.name,
      website: r.brands.website,
      logo: r.brands.logo_url,
      homegrown: r.brands.origin_country === country,
      why: cleanCues(r.visible_cues),
      style: r.style_id,
      priceFeel: market!.price_feel,
      price: brandPrice(market!, budget, currency),
      link: shopLink(r.brands, market!, country, countryName, wears),
      approved: r.review_status === "approved",
      sample: market!.sample_item ?? null,
    }));
  // Feta Picks (the founder's brands) first, then the ones people love most;
  // within those, the order above.
  // Their own tag changes: a style they removed from a brand hides it there;
  // a style they added shows the brand there too.
  const votes = await myTagVotes();
  const removed = new Set(votes.filter((v) => v.vote === -1).map((v) => `${v.brand_id}|${v.style_id}`));
  const added = votes.filter((v) => v.vote === 1 && styles.includes(v.style_id) && !cards.some((c) => c.id === v.brand_id && c.style === v.style_id));
  if (added.length) {
    const { data: extra } = await supabase().from("brands").select(`id, name, website, logo_url, origin_country, wears, brand_markets!inner (${MARKET})`).in("id", [...new Set(added.map((v) => v.brand_id))]).eq("brand_markets.country", country);
    for (const v of added) {
      const b = (extra ?? []).find((x) => x.id === v.brand_id) as unknown as Row["brands"] | undefined;
      const market = b?.brand_markets?.[0];
      if (b && market && market.presence_type !== "ships from abroad")
        cards.push({ id: b.id, name: b.name, website: b.website, logo: b.logo_url, homegrown: b.origin_country === country, why: "You tagged it", style: v.style_id, priceFeel: market.price_feel, price: brandPrice(market, budget, currency), link: shopLink(b, market, country, countryName, wears), approved: true });
    }
  }
  for (let i = cards.length - 1; i >= 0; i--) if (removed.has(`${cards[i].id}|${cards[i].style}`)) cards.splice(i, 1);
  // Backup while their country is still being researched (founder, 23 Nov
  // 2026: "keep a repository of brands as back up so that till searches we
  // can show those"): for a style with few brands confirmed there, brands
  // from the library sold in many countries, said plainly as not yet checked
  // there, after the confirmed ones, linking to "Find it in <country>".
  const thin = opts.backups === false ? [] : styles.filter((st) => cards.filter((c) => c.style === st).length < BACKUP_MIN);
  if (thin.length) {
    const { data: wide } = await supabase()
      .from("brand_styles")
      .select(`style_id, visible_cues, review_status, brands!inner (id, name, website, logo_url, origin_country, wears, brand_markets (${MARKET}))`)
      .in("style_id", thin)
      .neq("review_status", "rejected")
      .or("found_by.neq.people,review_status.eq.approved");
    for (const r of (wide ?? []) as unknown as Row[]) {
      const markets = r.brands.brand_markets.filter((m) => m.presence_type !== "ships from abroad");
      if (markets.length < GLOBAL_MARKETS || !fitsWear(r.brands.wears) || cards.some((c) => c.id === r.brands.id && c.style === r.style_id)) continue;
      if (cards.filter((c) => c.style === r.style_id).length >= BACKUP_MIN) continue;
      // Its usual price level across the countries it was checked in.
      const feels = markets.map((m) => m.price_feel).filter((f): f is string => !!f);
      const feel = feels.sort((a, b) => feels.filter((x) => x === b).length - feels.filter((x) => x === a).length)[0] ?? null;
      const market = { price_feel: feel, sample_price: null, sample_currency: null, checked_date: null };
      cards.push({ id: r.brands.id, name: r.brands.name, website: r.brands.website, logo: r.brands.logo_url, homegrown: r.brands.origin_country === country, why: cleanCues(r.visible_cues), style: r.style_id, priceFeel: feel, price: brandPrice(market, budget, currency), link: shopLink(r.brands, { presence_url: null }, country, countryName, wears), approved: r.review_status === "approved", backup: true });
    }
  }
  const [love, mine] = await Promise.all([brandLove(cards.map((c) => c.id)), lovedBrandIds()]);
  const ranked: BrandCard[] = cards.map((c) => ({ ...c, ...love.get(c.id), youLove: mine.has(c.id) })).filter((c) => c.youLove || c.price.fit !== "above");
  // A stable sort keeps the order above within each group.
  return ranked.sort((a, b) => Number(!!a.backup) - Number(!!b.backup) || Number(!!b.fetaPick) - Number(!!a.fetaPick) || (b.lovers ?? 0) - (a.lovers ?? 0) || Number(b.price.fit === "fits") - Number(a.price.fit === "fits"));
}

export async function savedBrandIds(): Promise<Set<string>> {
  if (!(await currentUserId())) return new Set();
  const { data } = await supabase().from("saved_brands").select("brand_id");
  return new Set((data ?? []).map((r) => r.brand_id as string));
}

export async function toggleSavedBrand(b: Pick<BrandCard, "id" | "style">, on: boolean, country: string) {
  const userId = await currentUserId();
  if (!userId) return;
  const db = supabase().from("saved_brands");
  const { error } = on ? await db.upsert({ user_id: userId, brand_id: b.id, style_id: b.style, country }) : await db.delete().eq("brand_id", b.id);
  if (error) console.error("Saving brand failed", error.message);
}

export type SavedBrand = { id: string; name: string; website: string | null; logo: string | null; style: string | null; country: string | null; link: { href: string; label: string } | null };

export async function loadSavedBrands(): Promise<SavedBrand[]> {
  if (!(await currentUserId())) return [];
  const { data } = await supabase().from("saved_brands").select(`style_id, country, brands (id, name, website, logo_url, brand_markets (${MARKET}))`).order("created_at", { ascending: false });
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  // The link for the country it was saved in, never the brand's other sites.
  return ((data ?? []) as unknown as { style_id: string | null; country: string | null; brands: { id: string; name: string; website: string | null; logo_url: string | null; brand_markets: Market[] } }[]).map((r) => {
    const market = r.brands.brand_markets?.find((m) => m.country === r.country);
    return {
      id: r.brands.id,
      name: r.brands.name,
      website: r.brands.website,
      logo: r.brands.logo_url,
      style: r.style_id,
      country: r.country,
      link: r.country ? shopLink(r.brands, market ?? { presence_url: null }, r.country, names.of(r.country) ?? r.country) : null,
    };
  });
}

// Feta's own research for every style in their country (founder, 20 Nov
// 2026). Each style is claimed and researched on the server in the
// background (about 2 minutes), so nobody waits on the screen: their own
// styles, thinnest first, all at once. Only styles someone there chose
// (founder, 21 Nov 2026: three more per visit for styles nobody chose cost
// most of a day's Gemini credit). While the screen is open it checks back
// every 30 seconds and shows new brands.
// Once per country per visit (it was once per visit: opening London then
// Berlin never started Berlin, tester 22 Nov 2026).
const started = new Set<string>();

async function startResearch(style: string, cityId: string, more = false) {
  const r = await post<{ started?: boolean; skipped?: string }>("/api/style/research", { style, cityId, more });
  return r?.started ? "started" : (r?.skipped ?? "failed");
}

// Brands wanted where Feta has few (migration 20261123120000): free, one
// row per person, country and style, shown in Admin → Brands.
async function wishFor(country: string, styles: { style: string; brands: number }[]) {
  const { error } = await supabase()
    .from("brand_wishes")
    .upsert(styles.map((m) => ({ country, style_id: m.style, brands: m.brands })), { onConflict: "user_id,country,style_id" });
  if (error && !/brand_wishes/.test(error.message)) console.error("Brand wish", error.message);
}

// Checks back while research runs: calls onDone with styles that finished.
function watch(country: string, styles: string[], onDone: (style: string) => void, onResearching: (styles: string[]) => void) {
  const left = new Set(styles);
  onResearching([...left]);
  const since = Date.now();
  const tick = async () => {
    if (!left.size || Date.now() - since > 6 * 60000) {
      onResearching([]);
      return;
    }
    if (!document.hidden) {
      const { data } = await supabase().from("style_research").select("style_id, done, researched_at").eq("country", country).in("style_id", [...left]);
      for (const r of data ?? []) {
        if (r.done && new Date(r.researched_at).getTime() >= since - 5000) {
          left.delete(r.style_id as string);
          onDone(r.style_id as string);
        }
      }
      onResearching([...left]);
    }
    setTimeout(tick, 30000);
  };
  setTimeout(tick, 30000);
}

export async function researchCountry(cityId: string, country: string, mine: { style: string; brands: number }[], onDone: (style: string) => void, onResearching?: (styles: string[]) => void) {
  if (started.has(country) || !(await currentUserId())) return;
  started.add(country);
  const { data } = await supabase().from("style_research").select("style_id, researched_at, done").eq("country", country);
  const fresh = new Set((data ?? []).filter((r) => r.done && Date.now() - new Date(r.researched_at).getTime() < 120 * 86400000).map((r) => r.style_id as string));
  const myOrder = [...mine].sort((a, b) => a.brands - b.brands).map((m) => m.style).filter((id) => !fresh.has(id));
  const results = await Promise.all(myOrder.map(async (id) => [id, await startResearch(id, cityId)] as const));
  // Not the founder: written down for research instead (free), where few brands are known.
  const thin = mine.filter((m) => m.brands < 6 && results.some(([id, r]) => id === m.style && r.startsWith("research is done")));
  if (thin.length) await wishFor(country, thin);
  const running = results.filter(([, r]) => r === "started" || r === "done or running").map(([id]) => id);
  if (running.length) watch(country, running, onDone, onResearching ?? (() => {}));
}

// "Find more brands" for one style: another round now, for brands Feta
// doesn't have yet. Returns what happened, in plain words.
export async function findMoreBrands(style: string, cityId: string, country: string, onDone: (style: string) => void, onResearching: (styles: string[]) => void): Promise<string | null> {
  const r = await startResearch(style, cityId, true);
  if (r === "started" || r === "done or running") {
    watch(country, [style], onDone, onResearching);
    return null;
  }
  if (r.startsWith("research is done")) {
    await wishFor(country, [{ style, brands: 0 }]);
    return "Thanks. Feta is adding more brands for this style here soon.";
  }
  return r === "budget" ? "Feta has done all its brand research for today. Try again tomorrow." : "Feta couldn't start looking just now. Try again in a bit.";
}

// Brands they love (founder, 20 Nov 2026), like the places they love.
export type LovedBrand = { id: string; name: string; logo: string | null; styles: string[] };

export async function brandLove(ids: string[]): Promise<Map<string, { fetaPick: boolean; note: string | null; lovers: number }>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase().rpc("brand_love", { p_brand_ids: [...new Set(ids)] });
  if (error) return new Map();
  return new Map((data as { brand_id: string; feta_pick: boolean; note: string | null; lovers: number }[]).map((r) => [r.brand_id, { fetaPick: r.feta_pick, note: r.note, lovers: r.lovers }]));
}

async function lovedBrandIds(): Promise<Set<string>> {
  const { data } = await supabase().from("loved_brands").select("brand_id");
  return new Set((data ?? []).map((r) => r.brand_id as string));
}

export async function loadLovedBrands(): Promise<LovedBrand[]> {
  if (!(await currentUserId())) return [];
  const { data } = await supabase().from("loved_brands").select("brands (id, name, logo_url, brand_styles (style_id, review_status))").order("created_at");
  // A brand they can't see (one someone else typed, not yet approved) is
  // left out rather than breaking Brands (audit, 24 Nov 2026).
  return ((data ?? []) as unknown as { brands: { id: string; name: string; logo_url: string | null; brand_styles: { style_id: string; review_status: string }[] } | null }[]).filter((r): r is { brands: NonNullable<typeof r.brands> } => !!r.brands).map((r) => ({
    id: r.brands.id,
    name: r.brands.name,
    logo: r.brands.logo_url,
    styles: r.brands.brand_styles.filter((x) => x.review_status !== "rejected").map((x) => x.style_id),
  }));
}

export async function loveBrand(id: string, on: boolean, opts: { recommend?: boolean; country?: string; note?: string } = {}) {
  const userId = await currentUserId();
  if (!userId) return;
  // With no answer given here (Saved → Brands' Love it), it follows what they
  // already chose, so "Keep them to me" is never undone by one more brand.
  const recommend = on ? (opts.recommend ?? (await recommendSetting()) ?? true) : false;
  const db = supabase().from("loved_brands");
  const { error } = on ? await db.upsert({ user_id: userId, brand_id: id, recommend, country: opts.country ?? null, ...(opts.note !== undefined ? { note: opts.note } : {}) }) : await db.delete().eq("brand_id", id);
  if (error) console.error("Saving loved brand failed", error.message);
}

export async function setRecommendBrands(recommend: boolean) {
  const userId = await currentUserId();
  if (!userId) return;
  await supabase().from("loved_brands").update({ recommend }).eq("user_id", userId);
}

// Brands in the library whose name starts with or contains what they typed.
export async function searchBrands(q: string): Promise<{ id: string; name: string; logo: string | null }[]> {
  const term = q.trim().replace(/[%_,()]/g, "");
  if (term.length < 2 || !(await currentUserId())) return [];
  const { data } = await supabase().from("brands").select("id, name, logo_url").ilike("name", `%${term}%`).limit(8);
  const lower = term.toLowerCase();
  return (data ?? [])
    .map((b) => ({ id: b.id as string, name: b.name as string, logo: b.logo_url as string | null }))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(lower)) - Number(a.name.toLowerCase().startsWith(lower)));
}

export function lookupNewBrand(name: string, cityId: string) {
  return post<{ brand?: { id: string; name: string }; notice?: string }>("/api/style/brand", { name, cityId });
}

// Their brands ordered for them by Feta (what their photos showed, their
// styles, budget, loved brands), with a line on why; Feta Picks stay first.
// Kept for the session so going back and forth costs nothing.
export async function rankForMe(cards: BrandCard[], p: StyleProfile, countryName: string, loved: string[]): Promise<BrandCard[]> {
  if (cards.length < 2) return cards;
  const key = `feta.brandRank:${[p.styles.join(","), p.cues.join("|"), p.budget.join(","), p.wears, loved.join(","), cards.map((c) => `${c.id}:${c.style}`).sort().join(",")].join("#").slice(0, 2000)}`;
  let order: { id: string; why: string }[] | null = null;
  try {
    order = JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    // Not kept.
  }
  if (!order) {
    // One line per brand (a brand under two of their styles is ranked once).
    const unique = cards.filter((c, i) => cards.findIndex((x) => x.id === c.id) === i);
    const r = await post<{ order: { id: string; why: string }[] }>("/api/style/rank", {
      cues: p.cues,
      styles: p.styles,
      wears: p.wears,
      budget: p.budget,
      loved,
      country: countryName,
      brands: unique.map((c) => ({ id: c.id, name: c.name, style: c.style, cues: c.why, priceFeel: c.priceFeel, homegrown: c.homegrown, lovers: c.lovers ?? 0 })),
    });
    order = r?.order?.length ? r.order : null;
    if (order) {
      try {
        sessionStorage.setItem(key, JSON.stringify(order));
      } catch {
        // Not kept.
      }
    }
  }
  if (!order) return cards;
  const rank = new Map(order.map((o, i) => [o.id, i]));
  const why = new Map(order.map((o) => [o.id, o.why]));
  return cards
    .map((c) => ({ ...c, forYou: why.get(c.id) || undefined }))
    // Confirmed in their country first; backups after, however well they rank.
    .sort((a, b) => Number(!!a.backup) - Number(!!b.backup) || Number(!!b.fetaPick) - Number(!!a.fetaPick) || (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
}

// The best few across their styles, taking turns, so one style doesn't fill
// the line (founder, 20 Nov 2026: "all streetwear").
export function acrossStyles(cards: BrandCard[], styles: string[], n: number): BrandCard[] {
  const out: BrandCard[] = [];
  const used = new Set<string>();
  const queues = styles.map((st) => cards.filter((c) => c.style === st));
  for (let round = 0; out.length < n && queues.some((q) => q.length > round); round++) {
    for (const q of queues) {
      const c = q.slice(round).find((x) => !used.has(x.id));
      if (c && out.length < n) {
        out.push(c);
        used.add(c.id);
      }
    }
  }
  return out;
}

// People's own style tags on a brand (founder, 20 Nov 2026: "users can add
// or edit the tags associated with the brands"). Their change shows to them
// at once; when 2 people agree, the database changes it for everyone.
export async function brandTags(brandId: string): Promise<{ tags: string[]; mine: Record<string, 1 | -1> }> {
  const [{ data: rows }, { data: votes }] = await Promise.all([
    supabase().from("brand_styles").select("style_id").eq("brand_id", brandId).neq("review_status", "rejected"),
    supabase().from("brand_tag_votes").select("style_id, vote").eq("brand_id", brandId),
  ]);
  const mine = Object.fromEntries((votes ?? []).map((v) => [v.style_id as string, v.vote as 1 | -1]));
  const base = (rows ?? []).map((r) => r.style_id as string);
  const tags = [...new Set([...base.filter((t) => mine[t] !== -1), ...Object.keys(mine).filter((t) => mine[t] === 1)])];
  return { tags, mine };
}

export async function setTagVote(brandId: string, styleId: string, vote: 1 | -1 | null) {
  const userId = await currentUserId();
  if (!userId) return;
  const db = supabase().from("brand_tag_votes");
  const { error } = vote === null ? await db.delete().eq("brand_id", brandId).eq("style_id", styleId) : await db.upsert({ user_id: userId, brand_id: brandId, style_id: styleId, vote });
  if (error) console.error("Saving tag failed", error.message);
}

// Their own tag changes, applied to a brand list for them.
async function myTagVotes(): Promise<{ brand_id: string; style_id: string; vote: number }[]> {
  const { data, error } = await supabase().from("brand_tag_votes").select("brand_id, style_id, vote");
  return error ? [] : ((data ?? []) as { brand_id: string; style_id: string; vote: number }[]);
}

// Whether they recommend the brands they shop from (asked once, on the first
// ♥; switchable in My style). null: not asked yet.
export async function recommendSetting(): Promise<boolean | null> {
  if (!(await currentUserId())) return null;
  const { data } = await supabase().from("loved_brands").select("recommend").limit(1).maybeSingle();
  return data ? !!data.recommend : null;
}

// Wear it again (from Looks you wore): today's look, no new looks and no new
// picture to make (the picture is kept under the same look id).
export async function wearAgain(look: Look, city: City | null): Promise<LookSet | null> {
  const userId = await currentUserId();
  if (!userId) return null;
  const day = cityDay();
  const f: LookFor = { key: `again:${look.id}`, text: `Again: ${look.title}`, where: "day", stops: [], walkKm: null };
  await supabase().from("style_sets").update({ chosen: null, chosen_at: null }).eq("day", day).not("chosen", "is", null);
  const row = { user_id: userId, day, for_key: f.key, for_text: f.text, for_detail: f, set_no: 0, looks: [look], chosen: 0, chosen_at: new Date().toISOString(), city_id: city?.id ?? null, country: city?.country ?? null, time_zone: city?.timeZone ?? null, currency: city?.currency ?? null };
  const { data, error } = await supabase().from("style_sets").upsert(row, { onConflict: "user_id,day,for_key,set_no" }).select(SET_COLS).single();
  if (error) console.error("Saving the look failed", error.message);
  setLookFor(f);
  return data ? setOf(data as SetRow) : null;
}
