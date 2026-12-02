"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import WaitFun from "@/components/WaitFun";
import { findCities, loadCity, type City } from "@/lib/cities";
import { stayRange } from "@/lib/stay-budget";
import { newTrip } from "@/lib/trip-client";
import setup from "./Setup.module.css";
import styles from "./TripStart.module.css";

// Plan a trip (founder, 1 Dec 2026, from her approved mock-up): "Where to?"
// as a search, then the famous areas to stay there (Venice); dates from a
// calendar or flexible; who's going as counters; a budget a night or for the
// whole trip per person. "Plan my trip" plans the route (Venice) and opens it.
type Place = { name: string; country: string; cityId?: string };
type Area = { name: string; why: string };
type Region = { name: string; kind: "country" | "region"; countryName: string };
const WEEK = ["M", "T", "W", "T", "F", "S", "S"];
// What the trip is for (founder, 2 Dec 2026: "it should ask for interests, so
// that it can plan the trip accordingly"); shapes the route and every day.
const INTERESTS = ["Beaches", "Food and cafés", "Culture and history", "Nature and views", "Adventure", "Nightlife", "Shopping", "Slow and easy"];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const TRIP_STEPS = 6;

export function TripProgress({ at }: { at: number }) {
  return (
    <div className={setup.progress}>
      {Array.from({ length: TRIP_STEPS }, (_, i) => (
        <span key={i} className={i < at ? setup.done : ""} />
      ))}
    </div>
  );
}

export default function TripStart() {
  const router = useRouter();
  const [home, setHome] = useState<City | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<City[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [place, setPlace] = useState<Place | null>(null);
  const [areas, setAreas] = useState<Area[] | null>(null);
  // Where they'd like to stay: one or several areas (founder, 2 Dec 2026:
  // "can we choose multiple areas in the beginning"), or "Not sure yet".
  const [picked, setPicked] = useState<string[]>([]);
  const [areasOpen, setAreasOpen] = useState(false);
  // Today and the month on screen, read on the phone only.
  const [today, setToday] = useState("");
  const [month, setMonth] = useState<Date | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [flexible, setFlexible] = useState(false);
  const [flexNights, setFlexNights] = useState(4);
  const [calOpen, setCalOpen] = useState(true);
  const [adults, setAdults] = useState(2);
  const [kids, setKids] = useState(0);
  const [going, setGoing] = useState<"partner" | "friends" | "family">("partner");
  const [per, setPer] = useState<"night" | "trip">("night");
  const [budget, setBudget] = useState<[number, number] | null>(null);
  const [into, setInto] = useState<string[]>([]);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const city = loadCity();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the city and today are only readable in the browser
    setHome(city);
    // From Ask Feta's "Plan it in Plan a trip": the place filled in.
    const asked = new URLSearchParams(window.location.search).get("q")?.trim().slice(0, 60);
    if (asked)
      findCities(asked).then((c) => {
        const same = c.find((x) => x.name.toLowerCase() === asked.toLowerCase());
        void choose(same ? { name: same.name, country: same.countryName, cityId: same.id } : { name: asked, country: "" }, city);
      });
    const now = new Date();
    setToday(iso(now));
    setMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, []);

  // Free city search as they type (no AI, no Google).
  useEffect(() => {
    if (place || q.trim().length < 2) return;
    let live = true;
    const t = window.setTimeout(async () => {
      // Countries and regions too ("Kashmir", "Japan"), founder 2 Dec 2026.
      const r = await fetch(`/api/cities?trip=1&q=${encodeURIComponent(q.trim())}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (!live || !r) return;
      setFound((r.cities ?? []).slice(0, 4));
      setRegions((r.areas ?? []).sort((a: Region, b: Region) => Number(b.countryName === home?.countryName) - Number(a.countryName === home?.countryName)).slice(0, 3));
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [q, place, home]);

  const currency = home?.currency ?? "INR";
  const range = stayRange(currency);
  // Up to about ₹60,000 a night or ₹5,00,000 a person for the trip, in their
  // own currency (founder, 2 Dec 2026: "why is the per night budget
  // restricted to 15k"); the top of the slider means "and more".
  const scale = per === "night" ? { max: range.max * 20, step: range.step } : { max: range.max * 170, step: range.step * 10 };
  const shownBudget: [number, number] = budget ?? (per === "night" ? [range.min * 2, range.max * 2] : [range.max * 7, range.max * 17]);
  const money = (n: number) => new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
  const nights = flexible ? flexNights : from && to ? Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000) : 0;

  async function choose(p: Place, from: City | null = home) {
    setPlace(p);
    setQ(p.name);
    setFound([]);
    setPicked([]);
    setAreas(null);
    setAreasOpen(true);
    const r = await newTrip<{ areas: Area[] }>({ action: "areas", place: p.name, country: p.country, home: from?.id });
    setAreas([...(r?.areas ?? []), { name: "Not sure yet", why: "Feta suggests where" }]);
  }

  function pick(day: string) {
    setFlexible(false);
    if (!from || to) {
      setFrom(day);
      setTo(null);
    } else if (day > from) setTo(day);
    else setFrom(day);
  }

  async function plan() {
    if (!place) return;
    setPlanning(true);
    setError("");
    const r = await newTrip<{ id: string }>({
      action: "create",
      place: place.name,
      country: place.country,
      areas: picked.filter((x) => x !== "Not sure yet"),
      start: flexible ? null : from,
      nights: Math.max(1, nights),
      adults,
      kids,
      with: adults > 1 && kids === 0 ? going : null,
      budget: { per, min: shownBudget[0], max: shownBudget[1] },
      into,
      home: home?.id,
    });
    if (r?.id) return router.push(`/trip/${r.id}?step=route`);
    setPlanning(false);
    setError(r?.error ?? "Couldn't plan the route just now. Try again.");
  }

  if (planning)
    return (
      <main className={setup.screen} style={{ justifyContent: "center", alignItems: "center" }}>
        <WaitFun kind="trip" game />
      </main>
    );

  if (step === 1)
    return (
      <main className={setup.screen}>
        <div className={setup.top}>
          <button type="button" onClick={() => router.push("/home")}>
            ‹ Home
          </button>
          <span>Plan a trip · 1 of {TRIP_STEPS}</span>
        </div>
        <TripProgress at={1} />
        <span className={setup.kick}>Plan a trip</span>
        <h1 className={setup.title}>
          Where <strong>to?</strong>
        </h1>
        <div className={styles.search}>
          <span aria-hidden="true">⌕</span>
          <input
            id="trip-where"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPlace(null);
              setAreas(null);
              setPicked([]);
            }}
            placeholder="A city, a region or a country"
            aria-label="Where to?"
            autoComplete="off"
          />
        </div>
        {!place && q.trim().length >= 2 && (
          <div className={styles.drop}>
            {regions.map((r) => (
              <button key={`${r.kind}${r.name}`} type="button" onClick={() => choose({ name: r.name, country: r.kind === "country" ? "" : r.countryName })}>
                <b>{r.name}</b>
                <small>{r.kind === "country" ? "Country" : `Region · ${r.countryName}`}</small>
              </button>
            ))}
            {found.map((c) => (
              <button key={c.id} type="button" onClick={() => choose({ name: c.name, country: c.countryName, cityId: c.id })}>
                <b>{c.name}</b>
                <small>{[c.region, c.countryName].filter(Boolean).join(", ")}</small>
              </button>
            ))}
            {/* Anything else they typed, as it is. */}
            {!regions.some((r) => r.name.toLowerCase() === q.trim().toLowerCase()) && !found.some((c) => c.name.toLowerCase() === q.trim().toLowerCase()) && (
              <button type="button" onClick={() => choose({ name: q.trim(), country: "" })}>
                <b>{q.trim()}</b>
                <small>Somewhere else</small>
              </button>
            )}
          </div>
        )}
        {place && (
          <>
            <p className={setup.label}>Where you&apos;d like to stay</p>
            <button type="button" className={styles.select} onClick={() => setAreasOpen(!areasOpen)} aria-expanded={areasOpen}>
              <span>{picked.length ? picked.join(", ") : `Famous areas in ${place.name}`}</span>
              <span aria-hidden="true">▾</span>
            </button>
            {areasOpen &&
              (areas === null ? (
                <div style={{ marginTop: 12 }}>
                  <WaitFun kind="areas" compact />
                </div>
              ) : (
                <div className={styles.drop}>
                  {areas.map((a) => {
                    const on = picked.includes(a.name);
                    return (
                      <button
                        key={a.name}
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        className={`${styles.pickRow} ${on ? styles.hit : ""}`}
                        onClick={() => {
                          // "Not sure yet" stands alone; any area unticks it.
                          if (a.name === "Not sure yet") return setPicked(on ? [] : ["Not sure yet"]);
                          setPicked(on ? picked.filter((x) => x !== a.name) : [...picked.filter((x) => x !== "Not sure yet"), a.name]);
                        }}
                      >
                        <span className={styles.tickBox} aria-hidden="true">
                          {on ? "✓" : ""}
                        </span>
                        <span>
                          <b>{a.name}</b>
                          <small>{a.why}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
          </>
        )}
        <div className={setup.grow} />
        <button type="button" className="btn-primary" disabled={!place} onClick={() => setStep(2)}>
          Next
        </button>
      </main>
    );

  // The month on screen, Monday first; days before today can't be chosen.
  if (!month) return <main className={setup.screen} />;
  const first = (month.getDay() + 6) % 7;
  const inMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = [...Array.from({ length: first }, () => null), ...Array.from({ length: inMonth }, (_, i) => iso(new Date(month.getFullYear(), month.getMonth(), i + 1)))];
  const label = (d: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00`));
  const thisMonth = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 1);
  const ready = flexible || (from && to);

  return (
    <main className={setup.screen}>
      <div className={setup.top}>
        <button type="button" onClick={() => setStep(1)}>
          ‹ Back
        </button>
        <span className={styles.topRight}>
          Plan a trip · 2 of {TRIP_STEPS}
          <button type="button" aria-label="Leave to Home" onClick={() => router.push("/home")}>
            ✕
          </button>
        </span>
      </div>
      <TripProgress at={2} />
      <span className={setup.kick}>
        {place?.name}
        {picked.filter((x) => x !== "Not sure yet").length ? ` · ${picked.filter((x) => x !== "Not sure yet").join(", ")}` : ""}
      </span>
      <h1 className={setup.title}>
        When, who and <strong>how much?</strong>
      </h1>

      <p className={setup.label}>Dates</p>
      <button type="button" className={styles.select} onClick={() => setCalOpen(!calOpen)} aria-expanded={calOpen}>
        <span>{flexible ? `Flexible · ${flexNights} nights` : from && to ? `${label(from)} – ${label(to)} · ${nights} nights` : from ? `From ${label(from)} · pick the last day` : "Pick your dates"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {calOpen && (
        <div className={styles.cal}>
          <div className={styles.monthRow}>
            <button type="button" aria-label="Last month" disabled={month <= thisMonth} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
              ‹
            </button>
            <b>{new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(month)}</b>
            <button type="button" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
              ›
            </button>
          </div>
          <div className={styles.days}>
            {WEEK.map((d, i) => (
              <i key={i}>{d}</i>
            ))}
            {cells.map((d, i) =>
              d === null ? (
                <span key={`e${i}`} />
              ) : (
                <button
                  key={d}
                  type="button"
                  disabled={d < today}
                  className={!flexible && (d === from || d === to) ? styles.end : !flexible && from && to && d > from && d < to ? styles.inRange : ""}
                  onClick={() => pick(d)}
                >
                  {Number(d.slice(8))}
                </button>
              ),
            )}
          </div>
          <div className={`${setup.chips} ${setup.small}`}>
            <button type="button" className={flexible ? setup.on : ""} onClick={() => setFlexible(!flexible)}>
              Flexible
            </button>
          </div>
          {flexible && (
            <div className={styles.count}>
              <span>
                <b>Nights</b>
                <small>A typical week, from a week today</small>
              </span>
              <span className={styles.pm}>
                <button type="button" aria-label="One night less" disabled={flexNights <= 1} onClick={() => setFlexNights(flexNights - 1)}>
                  −
                </button>
                <b>{flexNights}</b>
                <button type="button" aria-label="One night more" disabled={flexNights >= 30} onClick={() => setFlexNights(flexNights + 1)}>
                  +
                </button>
              </span>
            </div>
          )}
        </div>
      )}

      <p className={setup.label}>Who&apos;s going</p>
      {(
        [
          ["Adults", "18 and over", adults, setAdults, 1],
          ["Kids", "Under 18", kids, setKids, 0],
        ] as const
      ).map(([what, sub, n, set, min]) => (
        <div key={what} className={styles.count}>
          <span>
            <b>{what}</b>
            <small>{sub}</small>
          </span>
          <span className={styles.pm}>
            <button type="button" aria-label={`One less (${what.toLowerCase()})`} disabled={n <= min} onClick={() => set(n - 1)}>
              −
            </button>
            <b>{n}</b>
            <button type="button" aria-label={`One more (${what.toLowerCase()})`} disabled={n >= 20} onClick={() => set(n + 1)}>
              +
            </button>
          </span>
        </div>
      ))}
      <div className={styles.people} aria-hidden="true">
        {Array.from({ length: Math.min(adults, 10) }, (_, i) => (
          <span key={`a${i}`} className={styles.adult} />
        ))}
        {Array.from({ length: Math.min(kids, 10) }, (_, i) => (
          <span key={`k${i}`} className={styles.kid} />
        ))}
      </div>
      {adults > 1 && kids === 0 && (
        <div className={`${setup.chips} ${setup.small}`}>
          {(["partner", "friends", "family"] as const).map((g) => (
            <button key={g} type="button" className={going === g ? setup.on : ""} onClick={() => setGoing(g)}>
              {g === "partner" ? "Partner" : g === "friends" ? "Friends" : "Family"}
            </button>
          ))}
        </div>
      )}

      <p className={setup.label}>What are you into on this trip?</p>
      <div className={`${setup.chips} ${setup.small}`}>
        {INTERESTS.map((x) => (
          <button key={x} type="button" className={into.includes(x) ? setup.on : ""} aria-pressed={into.includes(x)} onClick={() => setInto(into.includes(x) ? into.filter((y) => y !== x) : [...into, x])}>
            {x}
          </button>
        ))}
      </div>

      <p className={setup.label}>Budget</p>
      <div className={setup.chips}>
        <button type="button" className={per === "night" ? setup.on : ""} onClick={() => (setPer("night"), setBudget(null))}>
          A night
        </button>
        <button type="button" className={per === "trip" ? setup.on : ""} onClick={() => (setPer("trip"), setBudget(null))}>
          Whole trip, per person
        </button>
      </div>
      <div className={styles.range}>
        <input type="range" min={0} max={scale.max} step={scale.step} value={shownBudget[0]} onChange={(e) => setBudget([Math.min(Number(e.target.value), shownBudget[1] - scale.step), shownBudget[1]])} aria-label="From" />
        <input type="range" min={0} max={scale.max} step={scale.step} value={shownBudget[1]} onChange={(e) => setBudget([shownBudget[0], Math.max(Number(e.target.value), shownBudget[0] + scale.step)])} aria-label="Up to" />
      </div>
      <p className={setup.hint}>
        {money(shownBudget[0])} – {money(shownBudget[1])}
        {shownBudget[1] >= scale.max ? "+" : ""} {per === "night" ? "a night" : "per person, for the whole trip"}
      </p>
      {error && (
        <p className={setup.hint} style={{ color: "var(--roseText)" }}>
          {error}
        </p>
      )}

      <div className={setup.grow} />
      <button type="button" className="btn-primary" disabled={!ready} onClick={plan}>
        Plan my trip
      </button>
    </main>
  );
}
