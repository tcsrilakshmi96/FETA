"use client";

import { firstSlotName } from "@/lib/slot-label";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import CheesePull, { whatsNew } from "@/components/CheesePull";
import WhereSheet from "@/components/WhereSheet";
import LetsGo from "@/components/LetsGo";
import Mascot from "@/components/Mascot";
import PickDetails, { curatedLabel, GoogleLine, kindLabel, SearchChip, stars } from "@/components/PickDetails";
import PickPhoto from "@/components/PickPhoto";
import PlanSheet from "@/components/PlanSheet";
import TabBar from "@/components/TabBar";
import TellFeta from "@/components/TellFeta";
import type { PillPart } from "@/components/TopPill";
import { useToast } from "@/components/Toast";
import WaitFun from "@/components/WaitFun";
import { removeFromList, removeTweakLines, savePickAction, saveTweakLines } from "@/lib/db";
import { filterGroups, filterLabel, toggleFilter } from "@/lib/filters";
import { loadAnswers, type Answers } from "@/lib/onboarding";
import { loadWants } from "@/lib/profile";
import { removeLine } from "@/lib/profile-client";
import { loadSwipes } from "@/lib/swipes";
import { kindOfPlace } from "@/lib/place-words";
import { learnFromSkip, saveTaste } from "@/lib/taste-client";
import { formatDistance } from "@/lib/cities";
import { loadOrigin, type Origin } from "@/lib/origin";
import type { Category, Pick, When } from "@/lib/picks-client";
import { leaveLists, morePicks, openList, outOfDate, putBack, reloadList, savedOn, searchKey, shown, slotKey, tweakList, undoTweaks, unsaveOn, usePicks, type Searched } from "@/lib/picks-store";
import ReadAs from "@/components/ReadAs";
import { readSentence } from "@/lib/search-client";
import { isSentence, listFor, readByRules, type SearchRead } from "@/lib/search-reading";
import styles from "./Picks.module.css";
import { isNew, markSeen } from "@/lib/seen";
import { typedFrom } from "@/lib/typed";

const CATEGORY_KEY = "feta.category";
// Not my vibe (founder, 18 Nov 2026, mock-up https://claude.ai/artifact/NxTQsfZQQQk63TYVz5BcF5):
// reasons written from the place itself, and each one changes what Feta
// finds from then on (with Undo), instead of a loose word for the ranking.
// noted: kept with the skip (the place never comes back), nothing else
// changes (founder, 1 Dec 2026: "i just dont like it and there is no way i
// can say that").
type Reason = { label: string; sub: string; learn?: () => Promise<{ said: string; undo: () => void } | null>; noted?: boolean };
const DISTANCES: [string, number][] = [["closer_1km", 1], ["walk_2km", 2], ["ride_5km", 5], ["city", 15]];

// One level cheaper: the top of their range comes down ("Depends" becomes up to the middle).
function cheaper(spend: string[]): string[] {
  const levels = spend.map((s) => Number(/^level_(\d)$/.exec(s)?.[1])).filter(Boolean).sort();
  if (levels.length === 0) return ["level_1", "level_2", "level_3"];
  if (levels.length > 1) return levels.slice(0, -1).map((l) => `level_${l}`);
  return levels[0] > 1 ? [`level_${levels[0] - 1}`] : spend;
}

function reasonsFor(pick: Pick, distanceText: string): Reason[] {
  const kind = kindOfPlace(pick.type);
  const answers = loadAnswers();
  const change = (next: Answers, said: string) => async () => {
    const swipes = loadSwipes();
    if (!(await saveTaste(next, swipes))) return null;
    return { said, undo: () => void saveTaste(answers, swipes) };
  };
  const line = (key: string, text: string, said: string) => async () => {
    const id = await learnFromSkip(key, text);
    return id ? { said, undo: () => void removeLine(id) } : null;
  };
  const limit = DISTANCES.find(([id]) => id === answers.distance)?.[1] ?? 5;
  const closer = [...DISTANCES].reverse().find(([, km]) => km < Math.min(limit, pick.distanceKm));
  const all: (Reason | null)[] = [
    kind && pick.type ? { label: `Not into ${kind}`, sub: "never shown again", learn: line(`notinto:${pick.type}`, `Not into ${kind}`, `no more ${kind}`) } : null,
    pick.kind === "DRINK" || (pick.ratingCount ?? 0) > 3000 ? { label: "Too loud and crowded", sub: "quieter places first", learn: line("skip:quiet", "Prefers quieter places", "quieter places") } : null,
    (pick.priceLevel ?? 0) >= 3 ? { label: "Too fancy for me", sub: "easier places first", learn: line("skip:casual", "Prefers easy, casual places", "easier places") } : null,
    (pick.priceLevel ?? 0) >= 2 || answers.spend.length ? { label: "Too pricey", sub: "your budget comes down a level", learn: change({ ...answers, spend: cheaper(answers.spend) }, "cheaper places") } : null,
    closer && pick.distanceKm > 0 ? { label: `Too far (${distanceText})`, sub: `up to ${closer[1]} km from now on`, learn: change({ ...answers, distance: closer[0] }, `up to ${closer[1]} km`) } : null,
    { label: "Been there", sub: "moves it to Been" },
    { label: "Just not for me", sub: "it won't come back", noted: true },
  ];
  return all.filter((r): r is Reason => !!r);
}

// The Filters dropdown (lib/filters.ts; founder, 24 Dec 2026): groups that
// fold open, tick any, nothing changes until "Show". Ids match the server.

type Sheet =
  | { type: "details"; pick: Pick }
  | { type: "reason"; pick: Pick; at: number }
  | { type: "tweak" }
  | { type: "plan" }
  | { type: "go"; pick: Pick }
  | null;

// Cheaper and Dressy pull opposite ways, so only one at a time.
const OPPOSITE: Record<string, string> = { cheaper: "fancier", fancier: "cheaper", any_budget: "cheaper" };



export default function Picks() {
  const router = useRouter();
  const toast = useToast();
  const [baseOrigin, setOrigin] = useState<Origin | null>(null);
  const [whereOpen, setWhereOpen] = useState(false);
  const [baseWhen, setWhen] = useState<When>("tonight");
  const [category, setCategory] = useState<Category>("food_drinks");
  // A search from the Search screen (/picks?t=…, the words kept in the tab, lib/typed.ts): the same list, for just
  // what they typed; no Tweak, Plan my evening or taste box (founder, 23 Nov 2026).
  const [search, setSearch] = useState<string | null>(null);
  // Every list is held by the picks store, shared with Home (founder, 25
  // Nov 2026: one owner, no copies to disagree).
  const lists = usePicks();
  const [sheet, setSheet] = useState<Sheet>(null);
  // "Something else? Say why" in the skip pop-up.
  const [otherWhy, setOtherWhy] = useState("");
  const [tweakNote, setTweakNote] = useState("");
  const [tweakPick, setTweakPick] = useState<string[]>([]);
  const [compact, setCompact] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  // State, not a ref: the header first appears after loading, and must be
  // measured then (founder, 21 Nov 2026: it covered half the top photo).
  const [head, setHead] = useState<HTMLDivElement | null>(null);
  const [headSpace, setHeadSpace] = useState(0);

  // The header sits above the list, not in it, and the list keeps room for
  // the full header, so shrinking it never moves the list. When it was part
  // of the list, shrinking pulled the list back above the point where it
  // shrinks, and it flickered between big and small (tester video, 19 Nov 2026).
  // Measured when the header's size changes, not on every render (audit, 20 Nov 2026).
  useLayoutEffect(() => {
    const el = head;
    if (!el || compact) return;
    const measure = () => setHeadSpace(el.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [head, compact]);

  useEffect(() => {
    const saved = loadOrigin();
    if (!saved) {
      router.replace("/location");
      return;
    }
    /* eslint-disable react-hooks/set-state-in-effect -- origin and category are only readable in the browser */
    setOrigin(saved);
    // Opened from a Home cover: /picks?c=experiences&w=weekend.
    // Both ways, every time: Next.js can bring this screen back as it was
    // left (testers: Food & drinks kept opening Things to do).
    const params = new URLSearchParams(window.location.search);
    setWhen(params.get("w") === "weekend" ? "weekend" : "tonight");
    setSearch(typedFrom(params)?.trim().slice(0, 80) || null);
    let c = params.get("c");
    try {
      c ??= localStorage.getItem(CATEGORY_KEY);
    } catch {
      // Defaults to Food & drinks.
    }
    setCategory(c === "experiences" ? "experiences" : "food_drinks");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [router]);

  // A sentence typed in Search (founder, 24 Dec 2026) is read first: Where,
  // What, When and Kind, shown as pills that can be changed (ReadAs). The
  // list then searches what was read: in the city named ("anywhere in
  // Singapore"), events across this week, events first or places only; a
  // wide ask ("cool things happening in chennai") is that city's everyday
  // list, from what they're into. One or two words are searched as typed.
  const sentence = !!search && isSentence(search);
  const [read, setRead] = useState<SearchRead | null>(null);
  useEffect(() => {
    if (!sentence || !search || !baseOrigin) return;
    let live = true;
    void readSentence(search, baseOrigin.city.id).then((r) => {
      if (!live) return;
      const got = r ?? { reading: readByRules(search), city: null };
      setRead(got);
      setCategory(got.reading.food ? "food_drinks" : "experiences");
    });
    return () => {
      live = false;
    };
    // Read once per search and starting city.
  }, [sentence, search, baseOrigin?.city.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = useMemo((): { origin: Origin; when: When; typed: Searched | null } | null => {
    if (!baseOrigin) return null;
    if (!sentence || !search) return { origin: baseOrigin, when: baseWhen, typed: search };
    return read ? listFor(read, baseOrigin) : null;
  }, [baseOrigin, baseWhen, search, sentence, read]);
  const origin = view?.origin ?? null;
  const when = view?.when ?? baseWhen;
  const typed = view?.typed ?? null;

  // Picks are kept per place you're searching from, so a new area loads fresh.
  const keyOf = useCallback((o: Origin, w: When, c: Category) => (typed ? searchKey(o, w, c, typed) : slotKey(o, w, c)), [typed]);
  const key = origin ? keyOf(origin, when, category) : "";
  const slot = key ? shown(lists, key) : undefined;
  const active = key ? lists.tweaked[key] : undefined;

  function tweak(tweaks: string[], note?: string) {
    if (!origin) return;
    setSheet(null);
    setTweakNote("");
    if (tweaks.length === 0 && !note) {
      undoAll();
      return;
    }
    const before = active?.tweaks ?? [];
    saveTweakLines(tweaks.filter((t) => !before.includes(t)));
    removeTweakLines(before.filter((t) => !tweaks.includes(t)));
    tweakList(origin, when, category, tweaks, note);
  }

  // Back to the everyday list, as it was.
  function undoAll() {
    if (!active) return;
    removeTweakLines(active.tweaks);
    undoTweaks(key);
  }

  function undoOne(id: string | null) {
    if (!active) return;
    const tweaks = id ? active.tweaks.filter((x) => x !== id) : active.tweaks;
    const note = id ? active.note : undefined;
    if (tweaks.length === 0 && !note) undoAll();
    else tweak(tweaks, note);
  }

  // "Show me more": new ones go below the ones already shown.
  async function showMore() {
    if (!origin) return;
    const next = await morePicks(origin, when, category, typed, false);
    if (next.fresh.length === 0) toast(next.notice ?? "That's everything that fits right now. Try Tweak.");
  }

  // Pull down for a fresh set (founder, 16 Nov 2026): the next places
  // replace the ones on screen, and the pill says what's new.
  async function freshSet(): Promise<PillPart[]> {
    if (!origin || !slot || slot.loading || slot.more) return [];
    const next = await morePicks(origin, when, category, typed, true);
    if (next.fresh.length === 0) return [{ text: next.notice ? "Nothing new just now" : "That's everything that fits" }];
    scroller.current?.scrollTo({ top: 0 });
    return whatsNew(next.fresh);
  }

  // Each list is opened once it's on screen, and again if it goes (past
  // its hour, or Today becoming Tonight).
  const missing = !slot || outOfDate(slot);
  useEffect(() => {
    if (origin) openList(origin, when, category, typed);
  }, [origin, when, category, typed, missing]);

  // Load the other category for the same tab at the same time, quietly, so
  // switching is instant (Experiences can take 10–15 s on a first search).
  // Only a category they chose (audit, 20 Nov 2026), and not for a search:
  // the other list is one tap away and searches only then.
  const other: Category = category === "food_drinks" ? "experiences" : "food_drinks";
  const otherMissing = origin ? !shown(lists, keyOf(origin, when, other)) : false;
  const ready = !!slot && !slot.loading;
  useEffect(() => {
    if (origin && !search && ready && otherMissing && loadWants().includes(other === "food_drinks" ? "food" : "do")) openList(origin, when, other);
  }, [origin, when, other, search, ready, otherMissing]);

  // Both categories for this tab, for Plan my evening.
  const foodSlot = origin ? shown(lists, slotKey(origin, when, "food_drinks")) : undefined;
  const expSlot = origin ? shown(lists, slotKey(origin, when, "experiences")) : undefined;

  // What's shown is remembered on the phone, so the next visit marks what's new.
  const shownIds = slot && !slot.loading ? slot.picks.map((p) => p.placeId).join("\n") : "";
  useEffect(() => {
    if (shownIds) markSeen(shownIds.split("\n"));
  }, [shownIds]);

  const city = origin?.city ?? null;
  // A sentence still being read: Feta looking, under the words.
  if (sentence && !read && baseOrigin) {
    return (
      <main className={styles.screen}>
        <div className={styles.panel}>
          <Mascot pose="walk" size={120} />
          <p className={styles.panelText}>Reading “{search}”…</p>
        </div>
        <TabBar active="home" />
      </main>
    );
  }
  if (!origin || !city) return null;

  const picks = slot && !slot.loading && !slot.refreshing ? slot.picks : [];
  const [hero, ...rest] = picks;
  const nothing = !!slot && !slot.loading && !slot.refreshing && picks.length === 0;
  // Google's Search chip, for events and places featured in a city guide (both found with Google Search).
  const eventHtml = picks.find((p) => p.event)?.event?.searchHtml;
  const eventChip = eventHtml ? { html: eventHtml, found: "events" as const } : picks.find((p) => p.featured)?.featured?.searchHtml ? { html: picks.find((p) => p.featured)!.featured!.searchHtml, found: "guides" as const } : null;

  function save(pick: Pick) {
    if (slot?.saved.includes(pick.placeId)) return;
    savePickAction(pick.placeId, "saved", { category, cityId: city!.id, because: pick.because });
    // Ticked here (the big one moves to the end, so the next pick takes the
    // big card) and gone from every other list.
    savedOn(key, pick.placeId);
    // Undo, for a tap by mistake (founder, 29 Nov 2026).
    toast("Saved to Want to try", {
      label: "Undo",
      run: () => {
        removeFromList(pick.placeId, "saved");
        unsaveOn(key, pick.placeId);
      },
    });
  }

  // "Not for me": it leaves the list, and Feta asks why (optional).
  function skip(pick: Pick) {
    savePickAction(pick.placeId, "skipped", { category, cityId: city!.id });
    // Off every list, the everyday one under a Cheaper or Fancier list
    // included, so Undo never brings it back (audit, 24 Nov 2026).
    const at = picks.findIndex((p) => p.placeId === pick.placeId);
    leaveLists(pick.placeId);
    setSheet({ type: "reason", pick, at });
  }

  // "Oops, keep it": the skip is forgotten and the place goes back where it was.
  function unskip(pick: Pick, at: number) {
    setSheet(null);
    removeFromList(pick.placeId, "skipped");
    putBack(key, pick, at);
  }

  // "Been there": off the list, into Been, and Feta leans towards places
  // they don't know yet (testers: "I know Bombay, show me others").
  function been(pick: Pick) {
    savePickAction(pick.placeId, "been", { category, cityId: city!.id });
    // Off every list, the everyday one under a Cheaper or Fancier list
    // included, so Undo never brings it back (audit, 24 Nov 2026).
    leaveLists(pick.placeId);
    setSheet(null);
    toast("Moved to Been. Feta will show you places you don't know yet.");
  }

  async function giveReason(pick: Pick, reason: Reason) {
    setSheet(null);
    savePickAction(pick.placeId, "skipped", { reason: reason.label.slice(0, 200), category, cityId: city!.id });
    if (reason.noted) return toast("Got it. It won't come back.");
    if (!reason.learn) {
      savePickAction(pick.placeId, "been", { category, cityId: city!.id });
      toast("Moved to Been");
      return;
    }
    const learned = await reason.learn();
    if (!learned) return toast("Couldn't save that just now. It's still skipped.");
    toast(`Got it: ${learned.said}`, { label: "Undo", run: learned.undo });
  }

  const isSaved = (p: Pick) => !!slot?.saved.includes(p.placeId);
  const where = (p: Pick) => [stars(p), p.area, p.distanceKm > 0 && formatDistance(p.distanceKm, city.country)].filter(Boolean).join(" · ");

  return (
    <main className={styles.screen}>
      {/* The header shrinks to one line once the list scrolls (testers: it took 40% of the screen). */}
      <div ref={setHead} className={`${styles.head} ${compact ? styles.compact : ""}`}>
        {!sentence && (
        <div className={styles.top}>
          <div className={styles.segment} role="tablist" aria-label="When">
            <span className={styles.thumb} style={{ width: when === "tonight" ? 76 : 106, transform: when === "tonight" ? "none" : "translateX(76px)" }} />
            <button type="button" role="tab" aria-selected={when === "tonight"} className={`${styles.segBtn} ${when === "tonight" ? styles.segOn : ""}`} style={{ width: 76 }} onClick={() => setWhen("tonight")}>
              {firstSlotName(origin?.city.timeZone)}
            </button>
            <button type="button" role="tab" aria-selected={when === "weekend"} className={`${styles.segBtn} ${when === "weekend" ? styles.segOn : ""}`} style={{ width: 106 }} onClick={() => setWhen("weekend")}>
              This weekend
            </button>
          </div>
          <button type="button" className={styles.cityPill} onClick={() => setWhereOpen(true)}>
            {origin.source === "area" ? origin.label : city.name} ▾
          </button>
        </div>
        )}

        <div className={styles.titleRow}>
          <button type="button" className={styles.back} aria-label={search ? "Back to Search" : "Back to Home"} onClick={() => (search && window.history.length > 1 ? router.back() : router.push(search ? "/search" : "/home"))}>
            ‹
          </button>
          <h1 className={styles.title}>
            {search ? (
              <>“{search}”</>
            ) : (
              <>
                {category === "food_drinks" ? "Food & drinks" : "Things to do"} <strong>{when === "tonight" ? firstSlotName(origin?.city.timeZone).toLowerCase() : "this weekend"}</strong>
              </>
            )}
          </h1>
        </div>

        {sentence && read && baseOrigin && <ReadAs read={read} here={baseOrigin} onChange={setRead} />}

        {search ? (
          // A search shows one list at a time; the other is a tap away.
          <div className={styles.tools}>
            {(["food_drinks", "experiences"] as Category[]).map((c) => (
              <button key={c} type="button" className={`${styles.tool} ${category === c ? styles.toolOn : ""}`} aria-pressed={category === c} onClick={() => setCategory(c)}>
                {c === "food_drinks" ? "Food & drinks" : "Things to do"}
              </button>
            ))}
          </div>
        ) : (
        // Tweak and Plan my evening read as a quiet line under the title, not
        // a third row of buttons (founder, 25 Nov 2026: "make it simpler").
        <div className={styles.tools}>
          <button
            type="button"
            className={styles.quiet}
            onClick={() => {
              setTweakPick(active?.tweaks ?? []);
              setTweakNote(active?.note ?? "");
              setSheet({ type: "tweak" });
            }}
          >
            {active?.tweaks.length ? `Filters · ${active.tweaks.length} ▾` : "Filters ▾"}
          </button>
          <button type="button" className={styles.quiet} onClick={() => setSheet({ type: "plan" })}>
            ✦ Plan my evening
          </button>
          {/* Tweaks in force: tap ✕ to undo one. */}
          {active?.tweaks.map((t) => (
            <button key={t} type="button" className={`${styles.tool} ${styles.toolOn}`} onClick={() => undoOne(t)} aria-label={`Undo ${t}`}>
              {filterLabel(t)} ✕
            </button>
          ))}
          {active?.note && (
            <button type="button" className={`${styles.tool} ${styles.toolOn}`} onClick={() => undoOne(null)} aria-label="Undo">
              “{active.note.slice(0, 24)}” ✕
            </button>
          )}
        </div>
        )}
      </div>
      <div ref={scroller} className={styles.scroll} style={{ paddingTop: headSpace }} onScroll={(e) => setCompact(e.currentTarget.scrollTop > 60)}>

      {(!slot || slot.loading || slot.refreshing) && (
        <div className={styles.panel}>
          <Mascot pose="walk" size={120} />
          <WaitFun kind="picks" game />
        </div>
      )}

      {nothing && (
        <div className={styles.panel}>
          {/* Melted when the search went wrong, sorry when nothing fits. */}
          <Mascot pose={slot?.failed ? "melt" : "sorry"} size={120} />
          <p className={styles.panelTitle}>
            {slot?.failed ? (
              <>
                Feta <strong>melted.</strong>
              </>
            ) : slot?.limited ? (
              <>
                That&apos;s all for <strong>today.</strong>
              </>
            ) : (
              <>
                Nothing <strong>yet.</strong>
              </>
            )}
          </p>
          <p className={styles.panelText}>{slot?.notice ?? "Nothing fits right now."}</p>
          {slot?.failed ? (
            <button type="button" className={styles.panelBtn} onClick={() => window.location.reload()}>
              Try again
            </button>
          ) : slot?.limited ? (
            <button type="button" className={styles.panelBtn} onClick={() => router.push("/lists")}>
              See Saved
            </button>
          ) : (
            <button type="button" className={styles.panelBtn} onClick={() => setWhereOpen(true)}>
              Try another area
            </button>
          )}
        </div>
      )}

      {hero && (
        <>
          {(slot?.banner || slot?.notice) && <div className={styles.banner}>{slot.banner ?? slot.notice}</div>}

          {/* The best fit, big. */}
          <div className={styles.hero} key={hero.placeId}>
            <button type="button" className={styles.photo} onClick={() => setSheet({ type: "details", pick: hero })} aria-label={`${hero.name}: details`}>
              <PickPhoto photo={hero.photo} className="kenburns" creditClass={styles.credit} />
              <span className={styles.scrim} />
              <span className={styles.kind}>{kindLabel(hero.kind)}</span>
              {hero.fetaNote !== undefined && <span className={styles.fetaBadge}>★ FETA PICK</span>}
              <span className={styles.info}>
                <span className={styles.name}>{hero.name}</span>
                <span className={styles.meta}>
                  <span className={styles.where}>
                    {isNew(hero.placeId) && <span className={styles.newTag}>New</span>}
                    {where(hero)}
                  </span>
                </span>
                {hero.because && <span className={styles.because}>{hero.because}</span>}
                {hero.fetaNote && <span className={styles.fetaNote}>“{hero.fetaNote}”</span>}
                {curatedLabel(hero) && <span className={styles.loved}>{curatedLabel(hero)}</span>}
                <span className={styles.chips}>
                  {hero.chips.map((chip) => (
                    <span key={chip}>{chip.replace(/ ✓$/, "\u00a0✓")}</span>
                  ))}
                </span>
              </span>
            </button>
            {!hero.event && (
              <div className={styles.google}>
                <GoogleLine pick={hero} />
              </div>
            )}
            <div className={styles.actions}>
              <button type="button" aria-label="Not for me" className={`${styles.round} ${styles.skip}`} onClick={() => skip(hero)}>
                ✕
              </button>
              <button type="button" className={styles.details} onClick={() => setSheet({ type: "details", pick: hero })}>
                Details
              </button>
              <button type="button" aria-label="Save" className={`${styles.round} ${styles.save}`} onClick={() => save(hero)}>
                {isSaved(hero) ? "✓" : "♥"}
              </button>
            </div>
          </div>

          {/* A sentence search shows what's on, then places (founder, 24 Dec 2026). */}
          {(sentence
            ? [
                { label: "EVENTS ON NOW", list: rest.filter((p) => p.event) },
                { label: "PLACES", list: rest.filter((p) => !p.event) },
              ]
            : [{ label: `${rest.length} MORE THAT FIT`, list: rest }]
          )
            .filter((g) => g.list.length > 0)
            .map((g) => (
          <div key={g.label}>
          <p className={styles.section}>{g.label}</p>
          <ul className={styles.rows}>
            {g.list.map((p, i) => (
              <li key={p.placeId} className={styles.rowItem} style={{ animationDelay: `${Math.min(i, 8) * 0.04}s` }}>
                <div
                  role="button"
                  tabIndex={0}
                  className={styles.row}
                  onClick={() => setSheet({ type: "details", pick: p })}
                  onKeyDown={(e) => e.key === "Enter" && setSheet({ type: "details", pick: p })}
                >
                  <span className={`${styles.pic} ${p.photo ? "" : styles.picNone}`}>
                    {p.photo ? <PickPhoto photo={p.photo} /> : <span aria-hidden="true">{p.event ? "🎟" : "📍"}</span>}
                    {p.fetaNote !== undefined && <span className={styles.picStar}>★</span>}
                  </span>
                  <span className={styles.rowText}>
                    <span className={styles.rowName}>{p.name}</span>
                    {p.because && <span className={styles.rowWhy}>{p.because}</span>}
                    {curatedLabel(p) && <span className={styles.rowLoved}>{curatedLabel(p)}</span>}
                    <span className={styles.rowMeta}>
                      {isNew(p.placeId) && <span className={styles.newTag}>New</span>}
                      {[where(p), p.event ? p.chips[0] : null].filter(Boolean).join(" · ")}
                    </span>
                    {/* The facts behind it on every card (testers, 26 Nov 2026: "proof"): its hours
                        with Google's credit, and whether it's in their budget. */}
                    {!p.event && (
                      <span className={styles.rowFacts}>{[p.chips.includes("In your budget ✓") ? "In your budget ✓" : null, p.googleLine.replace(/ · checked on Google Maps$/, "")].filter(Boolean).join(" · ")}</span>
                    )}
                    {!p.event && (
                      <span className={styles.rowGoogle}>
                        {p.googleLine.endsWith("checked on Google Maps") ? "checked on " : ""}
                        <a href={p.mapsUri} target="_blank" rel="noopener noreferrer" translate="no" onClick={(e) => e.stopPropagation()}>
                          Google Maps
                        </a>
                        {p.photo && ` · Photo: ${p.photo.credit}`}
                      </span>
                    )}
                    {!p.event && (
                      <button
                        type="button"
                        className={styles.rowBeen}
                        onClick={(e) => {
                          e.stopPropagation();
                          been(p);
                        }}
                      >
                        Been there
                      </button>
                    )}
                  </span>
                </div>
                <button type="button" aria-label={`Save ${p.name}`} className={`${styles.rowSave} ${isSaved(p) ? styles.rowSaved : ""}`} onClick={() => save(p)}>
                  {isSaved(p) ? "✓" : "♥"}
                </button>
              </li>
            ))}
          </ul>
          </div>
            ))}

          {eventChip && <SearchChip html={eventChip.html} found={eventChip.found} />}

          <button type="button" className={styles.more} disabled={slot?.more} onClick={showMore}>
            {slot?.more ? "Finding more…" : "Show me more"}
          </button>

          {/* At the end, after the places (founder, 25 Nov 2026). */}
          {!search && <TellFeta hint={category === "food_drinks" ? "e.g. Burmese, rooftops" : "e.g. pickleball, open mics"} onAdded={() => reloadList(origin, when, category)} />}
        </>
      )}
      </div>

      <TabBar active="home" />
      <CheesePull scroller={scroller} onRefresh={freshSet} enabled={!!slot && !slot.loading && !slot.more && picks.length > 0} />

      {sheet?.type === "details" && (
        <PickDetails
          pick={sheet.pick}
          onClose={() => setSheet(null)}
          onSave={() => save(sheet.pick)}
          onSkip={() => skip(sheet.pick)}
          onGo={() => setSheet({ type: "go", pick: sheet.pick })}
        />
      )}

      {sheet?.type === "go" && (
        <LetsGo
          pick={sheet.pick}
          cityId={city.id}
          listKey={key}
          saved={slot?.saved.includes(sheet.pick.placeId)}
          onClose={() => setSheet(null)}
        />
      )}

      {sheet?.type === "plan" && (
        <PlanSheet
          when={when}
          cityId={city.id}
          loading={!foodSlot || foodSlot.loading || !expSlot || expSlot.loading}
          food={foodSlot?.picks ?? []}
          experiences={expSlot?.picks ?? []}
          onClose={() => setSheet(null)}
        />
      )}

      {(sheet?.type === "tweak" || sheet?.type === "reason") && (
        <>
          <div className={styles.dim} onClick={() => setSheet(null)} />
          <div className={styles.sheet} role="dialog" aria-label={sheet.type === "tweak" ? "Filters" : "Why not?"}>
            {sheet.type === "tweak" ? (
              <>
                <h2 className={styles.sheetTitle}>
                  <strong>Filters</strong>
                </h2>
                <p className={styles.sheetSub}>Tick as many as you like. Only for this list; your usual stays.</p>
                {filterGroups(category).map((g) => {
                  const on = g.options.filter((o) => tweakPick.includes(o.id));
                  return (
                    <details key={g.id} className={styles.group} open={on.length > 0 || g.id === "who"}>
                      <summary>
                        {g.label} <i>{on.length ? on.map((o) => o.label).join(", ") : "Any"}</i>
                      </summary>
                      <div className={styles.reasons}>
                        {g.options.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            aria-pressed={tweakPick.includes(t.id)}
                            className={tweakPick.includes(t.id) ? styles.reasonOn : ""}
                            onClick={() => setTweakPick(toggleFilter(tweakPick, t.id, category).filter((x) => x === t.id || x !== OPPOSITE[t.id]))}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </details>
                  );
                })}
                <form
                  className={styles.sayIt}
                  onSubmit={(e) => {
                    e.preventDefault();
                    tweak(tweakPick, tweakNote.trim() || undefined);
                  }}
                >
                  <input value={tweakNote} onChange={(e) => setTweakNote(e.target.value)} placeholder='Or say it, e.g. "rooftop with a view"' aria-label="Say what you want" maxLength={200} />
                </form>
                <button
                  type="button"
                  className={`btn-primary ${styles.tweakGo}`}
                  disabled={tweakPick.length === 0 && !tweakNote.trim() && !active}
                  onClick={() => tweak(tweakPick, tweakNote.trim() || undefined)}
                >
                  {tweakPick.length === 0 && !tweakNote.trim() && active ? "Back to my usual picks" : category === "food_drinks" ? "Show places" : "Show things"}
                </button>
              </>
            ) : (
              <>
                <h2 className={styles.sheetTitle}>
                  Not for you? <strong>Why?</strong>
                </h2>
                <p className={styles.sheetSub}>Optional. Feta uses it from now on.</p>
                <div className={styles.why}>
                  {reasonsFor(sheet.pick, formatDistance(sheet.pick.distanceKm, city.country)).map((r) => (
                    <button key={r.label} type="button" onClick={() => giveReason(sheet.pick, r)}>
                      <span>{r.label}</span>
                      <small>{r.sub}</small>
                    </button>
                  ))}
                </div>
                {/* Something else, in their own words (kept with the skip). */}
                <form
                  className={styles.sayIt}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const said = otherWhy.trim();
                    if (said) {
                      setOtherWhy("");
                      giveReason(sheet.pick, { label: said, sub: "", noted: true });
                    }
                  }}
                >
                  <input value={otherWhy} onChange={(e) => setOtherWhy(e.target.value)} placeholder="Something else? Say why" aria-label="Something else? Say why" maxLength={200} enterKeyHint="send" />
                </form>
                <button type="button" className={styles.oops} onClick={() => unskip(sheet.pick, sheet.at)}>
                  Oops, keep it
                </button>
              </>
            )}
            <button type="button" className={styles.sheetClose} onClick={() => setSheet(null)}>
              Close
            </button>
          </div>
        </>
      )}
      {whereOpen && origin && <WhereSheet origin={origin} onChange={setOrigin} onClose={() => setWhereOpen(false)} />}
    </main>
  );
}
