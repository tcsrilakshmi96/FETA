"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import ItineraryView from "@/components/ItineraryView";
import PickPhoto from "@/components/PickPhoto";
import { useToast } from "@/components/Toast";
import type { City } from "@/lib/cities";
import { formatMoney } from "@/lib/currency";
import { livePlace } from "@/lib/my-places";
import type { Pick } from "@/lib/picks-client";
import type { Itinerary } from "@/lib/server/itinerary";
import type { SavedDay } from "@/lib/server/trip";
import { parseRange, stayRange } from "@/lib/stay-budget";
import { loadTrip, tripAction, type DaysReply, type Stay, type Trip, type TripTransport } from "@/lib/trip-client";
import styles from "./TripCard.module.css";

// The trip planner, as one card in Ask Feta (founder, 14 Nov 2026):
// 1) the route, cities with nights and a two-line story each, to change;
// 2) getting around, with rough costs; 3) where to stay, 3 hotels a city for
// a budget asked here; 4) day by day, one city at a time, 3 days per tap
// (each costs real searches, so nothing is planned until they ask).

const MODE_ICON: Record<string, string> = { train: "🚆", flight: "✈️", bus: "🚌", ferry: "⛴", car: "🚗" };
const WHO: Record<string, string> = { solo: "on your own", partner: "with your partner", friends: "with friends", family: "with family", kids: "with the kids" };

const hours = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ""}`);

export default function TripCard({ id, home, onStop, page = false }: { id: string; home: City | null; onStop: (pick: Pick) => void; page?: boolean }) {
  // Trips are kept as they go; "Save trip" confirms it, remembered on this phone.
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read from this phone only
      setSaved((JSON.parse(localStorage.getItem("feta.savedTrips") ?? "[]") as string[]).includes(id));
    } catch {}
  }, [id]);
  function markSaved() {
    setSaved(true);
    toast("Saved. It's in Saved, under your trips.");
    try {
      const ids = JSON.parse(localStorage.getItem("feta.savedTrips") ?? "[]") as string[];
      localStorage.setItem("feta.savedTrips", JSON.stringify([...new Set([...ids, id])]));
    } catch {}
  }
  const toast = useToast();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [cities, setCities] = useState<Trip["cities"]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [stays, setStays] = useState<Stay[][] | null>(null);
  const [days, setDays] = useState<Record<number, Itinerary[]>>({});
  // The budget a night, a range from ₹500 (or about the same in their money).
  const [range, setRange] = useState<{ min: number; max: number } | null>(null);
  const [ownArea, setOwnArea] = useState<{ index: number; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    loadTrip(id).then((t) => {
      if (!live || !t) return;
      setTrip(t);
      setCities(t.cities);
    });
    return () => {
      live = false;
    };
  }, [id]);

  if (!trip) return null;
  const currency = trip.home_currency ?? home?.currency ?? "USD";
  const limits = stayRange(currency);
  const shownRange = range ?? parseRange(trip.hotel_budget, limits.currency) ?? { min: limits.min, max: limits.max };
  const setMin = (n: number) => setRange({ min: Math.max(limits.floor, Math.min(n, shownRange.max)), max: shownRange.max });
  const setMax = (n: number) => setRange({ min: shownRange.min, max: Math.max(n, shownRange.min) });
  const nights = cities.reduce((n, c) => n + c.nights, 0);
  const start = trip.start_date ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${trip.start_date}T12:00:00Z`)) : null;

  function edit(next: Trip["cities"]) {
    setCities(next);
    setDirty(true);
  }

  async function saveRoute() {
    setBusy("save");
    const r = await tripAction<{ trip: Trip }>({ id, action: "save", cities });
    setBusy(null);
    if (!r?.trip) return toast("Couldn't save that just now. Try again.");
    setTrip(r.trip);
    setCities(r.trip.cities);
    setDirty(false);
    setStays(null);
    setDays({});
  }

  async function getAround() {
    if (dirty) await saveRoute();
    setBusy("transport");
    const r = await tripAction<{ transport: TripTransport }>({ id, action: "transport", home: home?.id ?? null });
    setBusy(null);
    if (!r?.transport) return toast(r?.error ?? "Couldn't work out the travel just now. Try again.");
    setTrip((t) => t && { ...t, transport: r.transport });
  }

  async function findStays(want: { min: number; max: number }) {
    setBusy("stays");
    const r = await tripAction<{ stays: Stay[][]; budget: string }>({ id, action: "stays", budget: `${want.min}-${want.max}`, home: home?.id ?? null });
    setBusy(null);
    if (!r?.stays) return toast("Couldn't find hotels just now. Try again.");
    setStays(r.stays);
    setTrip((t) => t && { ...t, hotel_budget: r.budget, stays: Object.fromEntries(r.stays.map((s, i) => [String(i), { shown: s.map((x) => x.placeId), chosen: null }])) });
  }

  // Where in a big place or a region they'll stay (founder, 27 Nov 2026):
  // its hotels and day plans are searched there, so changing it clears both.
  async function chooseBase(index: number, base: string | null) {
    setBusy(`base-${index}`);
    const r = await tripAction<{ trip: Trip }>({ id, action: "base", index, base });
    setBusy(null);
    if (!r?.trip) return toast("Couldn't save that just now. Try again.");
    setTrip(r.trip);
    setCities(r.trip.cities);
    setOwnArea(null);
    setStays(null);
    // That place's days are planned again from the new area.
    setDays((d) => {
      const rest = { ...d };
      delete rest[index];
      return rest;
    });
  }

  function choose(index: number, stay: Stay) {
    const current = trip!.stays[String(index)];
    const chosen = current?.chosen === stay.placeId ? null : stay.placeId;
    setTrip((t) => t && { ...t, stays: { ...t.stays, [String(index)]: { shown: current?.shown ?? [], chosen } } });
    tripAction({ id, action: "choose", index, placeId: chosen });
  }

  async function planDays(index: number) {
    const done = (trip!.days?.[String(index)] ?? []).length;
    const chosenId = trip!.stays[String(index)]?.chosen;
    const hotel = stays?.[index]?.find((s) => s.placeId === chosenId);
    setBusy(`days-${index}`);
    const r = await tripAction<DaysReply>({ id, action: "days", index, fromDay: done, hotel: hotel ? { lat: hotel.lat, lng: hotel.lng } : null });
    setBusy(null);
    if (!r?.itinerary) return toast(r?.notice ?? "Couldn't plan those days just now. Try again.");
    const it = r.itinerary;
    setDays((d) => ({ ...d, [index]: [...(d[index] ?? []), it] }));
    // Kept on the trip (the server saved the same days).
    const kept: SavedDay[] = it.days.map((d) => ({ date: d.date, label: d.label, stops: d.stops.map((st) => ({ time: st.time, slot: st.slot, placeId: st.pick.placeId, kind: st.pick.kind, travel: st.travel })), ...(d.back ? { back: d.back } : {}) }));
    setTrip((t) => t && { ...t, days: { ...(t.days ?? {}), [String(index)]: [...((t.days ?? {})[String(index)] ?? []), ...kept] } });
  }

  const transport = trip.transport;
  const total = transport?.legs.reduce((n, l) => n + l.cost, 0) ?? 0;

  return (
    <div className={styles.card}>
      <p className={styles.kick}>✈ Trip</p>
      <h3 className={styles.title}>{trip.title}</h3>
      <p className={styles.meta}>{[start && `From ${start}`, trip.who && WHO[trip.who], `${nights} nights`].filter(Boolean).join(" · ")}</p>

      {/* 1. The route */}
      <p className={styles.step}>1 · The route</p>
      <ol className={styles.cities}>
        {cities.map((c, i) => (
          <li key={`${c.name}-${i}`} className={styles.city}>
            <div className={styles.cityHead}>
              <span className={styles.num}>{i + 1}</span>
              <strong>{c.name}</strong>
              <span className={styles.nights}>
                <button type="button" aria-label={`One night less in ${c.name}`} disabled={c.nights <= 1} onClick={() => edit(cities.map((x, j) => (j === i ? { ...x, nights: x.nights - 1 } : x)))}>
                  −
                </button>
                {c.nights} {c.nights === 1 ? "night" : "nights"}
                <button type="button" aria-label={`One night more in ${c.name}`} onClick={() => edit(cities.map((x, j) => (j === i ? { ...x, nights: x.nights + 1 } : x)))}>
                  ＋
                </button>
              </span>
            </div>
            {c.story && <p className={styles.story}>{c.story}</p>}
            <div className={styles.cityTools}>
              {c.focus && <span className={styles.focus}>{c.focus}</span>}
              <span className={styles.moves}>
                <button type="button" aria-label={`Move ${c.name} earlier`} disabled={i === 0} onClick={() => edit(cities.map((x, j) => (j === i - 1 ? cities[i] : j === i ? cities[i - 1] : x)))}>
                  ↑
                </button>
                <button type="button" aria-label={`Move ${c.name} later`} disabled={i === cities.length - 1} onClick={() => edit(cities.map((x, j) => (j === i + 1 ? cities[i] : j === i ? cities[i + 1] : x)))}>
                  ↓
                </button>
                <button type="button" aria-label={`Drop ${c.name}`} disabled={cities.length <= 1} onClick={() => edit(cities.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </span>
            </div>
          </li>
        ))}
      </ol>
      <p className={styles.hint}>To add a city or change the plan, just tell me below, e.g. “add a beach town” or “more days in {cities[0]?.name ?? "the first city"}”.</p>
      {dirty && (
        <button type="button" className={styles.secondary} onClick={saveRoute} disabled={!!busy}>
          {busy === "save" ? "Saving…" : "Save these changes"}
        </button>
      )}
      {!transport && (
        <button type="button" className={styles.primary} onClick={getAround} disabled={!!busy}>
          {busy === "transport" ? "Working out trains and flights…" : "Looks good. How do we get around?"}
        </button>
      )}

      {/* 2. Getting around */}
      {transport && (
        <>
          <p className={styles.step}>2 · Getting around</p>
          <p className={styles.summary}>
            {[transport.trains && `${transport.trains} train ${transport.trains === 1 ? "ride" : "rides"}`, transport.flights && `${transport.flights} ${transport.flights === 1 ? "flight" : "flights"}`, transport.legs.length - transport.trains - transport.flights > 0 && `${transport.legs.length - transport.trains - transport.flights} by road or sea`]
              .filter(Boolean)
              .join(" · ")}
            {total > 0 && <>, about {formatMoney(total, transport.currency)} each in all</>}
          </p>
          <ul className={styles.legs}>
            {transport.legs.map((l, i) => (
              <li key={i}>
                <span aria-hidden="true">{MODE_ICON[l.mode] ?? "🚆"}</span>
                <span>
                  {l.from} → {l.to}
                  <small>
                    {hours(l.minutes)}
                    {l.cost > 0 && ` · about ${formatMoney(l.cost, transport.currency)}`}
                    {l.note && ` · ${l.note}`}
                  </small>
                </span>
              </li>
            ))}
          </ul>
          {transport.tip && <p className={styles.tip}>💡 {transport.tip}</p>}
          <p className={styles.hint}>Rough estimates per person. Check prices and times before you book.</p>
        </>
      )}

      {/* 3. Where to stay */}
      {transport && (
        <>
          <p className={styles.step}>3 · Where to stay</p>
          {!stays ? (
            <>
              {/* Hotels chosen before, by name (read live). */}
              {cities.map((c, i) => {
                const chosen = trip.stays[String(i)]?.chosen;
                return chosen ? <ChosenHotel key={`${c.name}-hotel`} city={c.name} placeId={chosen} /> : null;
              })}
              {/* Which area, for each place where it matters (Goa: North, South, Panjim). */}
              {cities.map((c, i) =>
                c.areas?.length ? (
                  <div key={`${c.name}-area`} className={styles.areaAsk}>
                    <p className={styles.ask}>{c.base ? `Staying near ${c.base} in ${c.name}` : `Where in ${c.name} do you want to stay?`}</p>
                    <div className={styles.chips}>
                      {c.areas.map((a) => (
                        <button key={a.name} type="button" className={c.base === a.name ? styles.on : ""} disabled={!!busy} onClick={() => chooseBase(i, c.base === a.name ? null : a.name)}>
                          {a.name}
                          {a.why && <small className={styles.areaWhy}>{a.why}</small>}
                        </button>
                      ))}
                      {c.base && !c.areas.some((a) => a.name === c.base) && (
                        <button type="button" className={styles.on} disabled={!!busy} onClick={() => chooseBase(i, null)}>
                          {c.base}
                        </button>
                      )}
                      <button type="button" disabled={!!busy} onClick={() => setOwnArea({ index: i, text: "" })}>
                        Somewhere else
                      </button>
                    </div>
                    {ownArea?.index === i && (
                      <form
                        className={styles.ownArea}
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (ownArea.text.trim()) chooseBase(i, ownArea.text);
                        }}
                      >
                        <input autoFocus value={ownArea.text} maxLength={40} placeholder={`An area or town in ${c.name}`} aria-label={`Where in ${c.name}`} onChange={(e) => setOwnArea({ index: i, text: e.target.value })} />
                        <button type="submit" disabled={!ownArea.text.trim() || !!busy}>
                          Stay here
                        </button>
                      </form>
                    )}
                  </div>
                ) : null,
              )}
              <p className={styles.ask}>Budget a night</p>
              <div className={styles.range}>
                <span className={styles.stepper}>
                  <button type="button" aria-label="Lower the lowest" disabled={shownRange.min <= limits.floor} onClick={() => setMin(shownRange.min - limits.step)}>
                    −
                  </button>
                  {formatMoney(shownRange.min, limits.currency)}
                  <button type="button" aria-label="Raise the lowest" onClick={() => setMin(shownRange.min + limits.step)}>
                    ＋
                  </button>
                </span>
                <span aria-hidden="true">to</span>
                <span className={styles.stepper}>
                  <button type="button" aria-label="Lower the highest" disabled={shownRange.max <= shownRange.min} onClick={() => setMax(shownRange.max - limits.step)}>
                    −
                  </button>
                  {formatMoney(shownRange.max, limits.currency)}
                  <button type="button" aria-label="Raise the highest" onClick={() => setMax(shownRange.max + limits.step)}>
                    ＋
                  </button>
                </span>
              </div>
              <button type="button" className={styles.primary} disabled={!!busy} onClick={() => findStays(shownRange)}>
                {busy === "stays" ? "Finding stays…" : trip.hotel_budget ? "Show stays again" : "Find stays"}
              </button>
              {busy === "stays" && <p className={styles.hint}>Finding hotels in every city…</p>}
            </>
          ) : (
            <>
              {cities.map((c, i) => (
                <div key={`${c.name}-stay`} className={styles.stayCity}>
                  <p className={styles.stayCityName}>{c.base ? `${c.name} · near ${c.base}` : c.name}</p>
                  {(stays[i] ?? []).length === 0 && <p className={styles.hint}>No well-reviewed stays found here. Try another budget.</p>}
                  {(stays[i] ?? []).map((s) => {
                    const chosen = trip.stays[String(i)]?.chosen === s.placeId;
                    return (
                      <div key={s.placeId} className={`${styles.stay} ${chosen ? styles.stayOn : ""}`}>
                        <span className={styles.stayPic}>
                          <PickPhoto photo={s.photo} />
                        </span>
                        <span className={styles.stayText}>
                          <strong>{s.name}</strong>
                          <small>{[s.rating && `★ ${s.rating.toFixed(1)}${s.ratingCount ? ` (${s.ratingCount >= 1000 ? `${(s.ratingCount / 1000).toFixed(1)}k` : s.ratingCount})` : ""}`, s.area].filter(Boolean).join(" · ")}</small>
                          <small>
                            <a href={s.mapsUri} target="_blank" rel="noopener noreferrer" translate="no">
                              Google Maps
                            </a>
                            {s.website && (
                              <>
                                {" · "}
                                <a href={s.website} target="_blank" rel="noopener noreferrer">
                                  Website
                                </a>
                              </>
                            )}
                          </small>
                        </span>
                        <button type="button" className={styles.choose} onClick={() => choose(i, s)} aria-pressed={chosen}>
                          {chosen ? "✓ Chosen" : "Choose"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
              <button type="button" className={styles.link} onClick={() => setStays(null)}>
                Different area or budget
              </button>
            </>
          )}
        </>
      )}

      {/* 4. Day by day */}
      {transport && (
        <>
          <p className={styles.step}>4 · Day by day</p>
          <p className={styles.hint}>Real places for each city, open on those days{stays ? ", near the hotel you choose" : ""}. One city at a time.</p>
          {cities.map((c, i) => {
            const saved = trip.days?.[String(i)] ?? [];
            const planned = saved.length;
            const next = Math.min(c.nights, planned + 3);
            const fresh = new Set((days[i] ?? []).flatMap((it) => it.days.map((d) => d.date)));
            return (
              <div key={`${c.name}-days`} className={styles.dayCity}>
                {/* Days planned before: kept as place IDs, names read when opened. */}
                {saved.filter((d) => !fresh.has(d.date)).map((d) => (
                  <SavedDayRow key={d.date} city={c.name} day={d} />
                ))}
                {(days[i] ?? []).map((it, k) => (
                  <ItineraryView key={k} itinerary={it} onStop={onStop} />
                ))}
                {planned < c.nights && (
                  <button type="button" className={styles.secondary} onClick={() => planDays(i)} disabled={!!busy}>
                    {busy === `days-${i}` ? `Planning ${c.name}…` : `${c.name}: plan ${planned === 0 ? "" : "the next "}days ${planned + 1}–${next}`}
                  </button>
                )}
              </div>
            );
          })}
        </>
      )}

      {/* Everything is kept as they go; this says so, and where to find it. */}
      {/* Once tapped, the button gives way to where to find it (founder,
          16 Nov 2026: "after I click Save trip the box still remains"). */}
      {!page && (
        <div className={styles.saveRow}>
          {saved ? (
            <p className={styles.savedNote}>✓ Saved. It&apos;s in Saved, under your trips.</p>
          ) : (
            <button type="button" className={styles.primary} onClick={markSaved}>
              Save trip
            </button>
          )}
          <Link href={`/trip/${id}`} className={styles.open}>
            Open the full trip ›
          </Link>
        </div>
      )}
    </div>
  );
}

function ChosenHotel({ city, placeId }: { city: string; placeId: string }) {
  const [hotel, setHotel] = useState<{ name: string; mapsUri: string } | null>(null);
  useEffect(() => {
    let live = true;
    livePlace(placeId)
      .then((p) => live && setHotel(p))
      .catch(() => null);
    return () => {
      live = false;
    };
  }, [placeId]);
  return (
    <p className={styles.chosenHotel}>
      🏨 {city}:{" "}
      {hotel ? (
        <a href={hotel.mapsUri} target="_blank" rel="noopener noreferrer">
          {hotel.name}
        </a>
      ) : (
        "…"
      )}
    </p>
  );
}

// A day planned earlier: collapsed, and opened on tap (each stop's name is
// read live from Google Maps, so nothing is fetched until they look).
export function SavedDayRow({ city, day }: { city: string; day: SavedDay }) {
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<Record<string, { name: string; area: string; mapsUri: string }>>({});

  async function show() {
    setOpen(!open);
    if (open || Object.keys(names).length) return;
    const found = await Promise.all(
      day.stops.map((st) =>
        livePlace(st.placeId)
          .then((p) => (p ? ([st.placeId, p] as const) : null))
          .catch(() => null),
      ),
    );
    setNames(Object.fromEntries(found.filter(Boolean) as [string, { name: string; area: string; mapsUri: string }][]));
  }

  return (
    <div className={styles.savedDay}>
      <button type="button" className={styles.savedHead} onClick={show} aria-expanded={open}>
        <span>
          {city} · {day.label}
        </span>
        <small>
          {day.stops.length} stops {open ? "▴" : "▾"}
        </small>
      </button>
      {open && (
        <ol className={styles.savedStops}>
          {day.stops.map((st) => {
            const n = names[st.placeId];
            return (
              <li key={st.placeId}>
                {st.travel && <small className={styles.savedTravel}>{st.travel}</small>}
                <span className={styles.savedTime}>{st.time}</span>
                <span>
                  <small>{st.slot}</small>
                  {n ? (
                    <a href={n.mapsUri} target="_blank" rel="noopener noreferrer">
                      {n.name}
                    </a>
                  ) : (
                    "…"
                  )}
                  {n?.area && <small>{n.area}</small>}
                </span>
              </li>
            );
          })}
          {day.back && (
            <li>
              <small className={styles.savedTravel}>{day.back}</small>
            </li>
          )}
        </ol>
      )}
      {open && (
        <p className={styles.hint}>
          Places from <span translate="no">Google Maps</span>.
        </p>
      )}
    </div>
  );
}
