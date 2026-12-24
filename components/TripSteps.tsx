"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import PickPhoto from "@/components/PickPhoto";
import { TRIP_STEPS, TripProgress } from "@/components/TripStart";
import { useToast } from "@/components/Toast";
import WaitFun from "@/components/WaitFun";
import { loadCity, type City } from "@/lib/cities";
import { livePlace } from "@/lib/my-places";
import { formatMoney, type Currency } from "@/lib/currency";
import type { Pick } from "@/lib/picks-client";
import { loadTrip, tripAction, type DaysReply, type Stay, type Trip, type TripTransport } from "@/lib/trip-client";
import { hotelPricesLink, shortDates, stayDates, stayGuests } from "@/lib/trip-links";
import setup from "./Setup.module.css";
import styles from "./TripStart.module.css";

// Plan a trip, steps 4 to 6 (founder, 1 Dec 2026, from her approved
// mock-up): where to stay in each place (the area, then 3 stays in their
// budget, Google's), getting there and around (rough estimates), and the
// days, near the stay they chose. Each is kept on the trip as they go.
export type TripStep = "stays" | "travel" | "days";
const MODE_ICON: Record<string, string> = { train: "🚆", flight: "✈️", bus: "🚌", ferry: "⛴", car: "🚕" };
const hours = (m: number) => (m < 60 ? `${m} min` : `about ${Math.floor(m / 60)} h${m % 60 >= 15 ? ` ${Math.round((m % 60) / 5) * 5}` : ""}`);

// Stays found for a trip, kept on the phone for an hour (Google's data, as
// picks are), each place's only while its area and the budget are the same.
const STAYS_KEY = "feta.trip.stays.";
const STAYS_MS = 60 * 60 * 1000;
type KeptStays = { at: number; budget: string | null; places: { base: string | null; name: string; stays: Stay[] }[] };
function keptStays(id: string, trip: Trip): (Stay[] | null)[] | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(STAYS_KEY + id) ?? "null") as KeptStays | null;
    if (!k || Date.now() - k.at > STAYS_MS || k.budget !== (trip.hotel_budget ?? null)) return null;
    return trip.cities.map((c, i) => (k.places[i] && k.places[i].name === c.name && k.places[i].base === (c.base ?? null) ? k.places[i].stays : null));
  } catch {
    return null;
  }
}
function keepStays(id: string, trip: Trip, stays: Stay[][]) {
  try {
    const k: KeptStays = { at: Date.now(), budget: trip.hotel_budget ?? null, places: trip.cities.map((c, i) => ({ base: c.base ?? null, name: c.name, stays: stays[i] ?? [] })) };
    sessionStorage.setItem(STAYS_KEY + id, JSON.stringify(k));
  } catch {
    // Storage full or blocked: found again next time.
  }
}

export default function TripSteps({ id, step, onStop }: { id: string; step: TripStep; onStop: (p: Pick) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [city, setCity] = useState(0);
  const [stays, setStays] = useState<(Stay[] | null)[] | null>(null);
  const [transport, setTransport] = useState<TripTransport | null>(null);
  const [busy, setBusy] = useState("");
  const [dayAt, setDayAt] = useState("");
  const [adding, setAdding] = useState(false);
  const [addWish, setAddWish] = useState("");
  // What each stop on the trip is, from the plans made here, else read live
  // (name and area, about ₹1.7 each) for the day on screen.
  const [places, setPlaces] = useState<Record<string, { name: string; area?: string; pick?: Pick; photo?: Pick["photo"] }>>({});
  const learn = (picks: Pick[]) => setPlaces((m) => ({ ...m, ...Object.fromEntries(picks.map((p) => [p.placeId, { name: p.name, area: p.area, pick: p }])) }));
  const [notice, setNotice] = useState("");
  const [home, setHome] = useState<City | null>(null);
  const [read, setRead] = useState(false); // the phone's city has been read (it may be none)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the city is only readable in the browser
    setHome(loadCity());
    setRead(true);
    loadTrip(id).then((t) => {
      setTrip(t);
      setTransport(t?.transport ?? null);
    });
  }, [id]);

  // The stays for every place, in their budget (one search a place, about
  // ₹3). The phone keeps what it found for an hour, as it does picks, so
  // coming back to this step or changing one place's area searches only the
  // places it has nothing for (audit, 2 Dec 2026; founder's yes, 15 Dec 2026).
  useEffect(() => {
    if (step !== "stays" || !trip || !read) return;
    const have = stays ?? keptStays(id, trip);
    const only = trip.cities.map((_, i) => i).filter((i) => !have?.[i]);
    if (!only.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the phone's kept stays are only readable in the browser
      if (!stays) setStays(have);
      return;
    }
    let live = true;
    tripAction<{ stays: (Stay[] | null)[]; error?: string }>({ id, action: "stays", budget: trip.hotel_budget, home: home?.id ?? null, only }).then((r) => {
      if (!live) return;
      if (r?.stays) {
        const next = trip.cities.map((_, i) => r.stays[i] ?? have?.[i] ?? []);
        setStays(next);
        keepStays(id, trip, next);
      } else setNotice(r?.error ?? "Couldn't find stays just now. Try again in a minute.");
    });
    return () => {
      live = false;
    };
  }, [step, trip, stays, id, home, read]);

  // Getting there and around, worked out once and kept on the trip.
  useEffect(() => {
    if (step !== "travel" || !trip || transport || !read) return;
    let live = true;
    tripAction<{ transport: TripTransport; error?: string }>({ id, action: "transport", home: home?.id ?? null }).then((r) => {
      if (!live) return;
      if (r?.transport) setTransport(r.transport);
      else setNotice(r?.error ?? "Couldn't work out the travel just now. Try again.");
    });
    return () => {
      live = false;
    };
  }, [step, trip, transport, id, home, read]);

  // Names for the day on screen that weren't planned on this visit.
  const onScreen = step === "days" && trip ? ((trip.days?.[String(city)] ?? []).find((d) => d.date === dayAt) ?? (trip.days?.[String(city)] ?? [])[0]) : undefined;
  const missing = (onScreen?.stops ?? []).map((st) => st.placeId).filter((pid) => !places[pid]).join(",");
  useEffect(() => {
    if (!missing) return;
    let live = true;
    const ids = missing.split(",");
    // Their photos too, as signed references fetched once on screen (testers, 23 Dec 2026: a reopened trip lost its photos).
    Promise.all([Promise.all(ids.map((pid) => livePlace(pid))), tripAction<{ places?: Record<string, string> }>({ id, action: "photos", places: ids })]).then(([found, refs]) => {
      if (!live) return;
      const got = ids.flatMap((pid, i) => {
        const p = found[i];
        const ref = refs?.places?.[pid];
        return p ? [[pid, { name: p.name, area: p.area, ...(ref ? { photo: { uri: "", ref, credit: "" } } : {}) }] as const] : [];
      });
      setPlaces((m) => ({ ...m, ...Object.fromEntries(got) }));
    });
    return () => {
      live = false;
    };
  }, [missing, id]);

  if (!trip)
    return (
      <main className={setup.screen}>
        <p className={setup.sub}>Opening your trip…</p>
      </main>
    );

  const place = trip.title.replace(/^\d+ nights? in /, "");
  const c = trip.cities[city];
  const go = (s: TripStep | "done") => router.push(s === "done" ? `/trip/${id}` : `/trip/${id}?step=${s}`);
  const at = step === "stays" ? 4 : step === "travel" ? 5 : 6;
  const back = step === "stays" ? "route" : step === "travel" ? "stays" : "travel";
  const head = (kick: string, title: React.ReactNode) => (
    <>
      <div className={setup.top}>
        <button type="button" onClick={() => router.push(`/trip/${id}?step=${back}`)}>
          ‹ Back
        </button>
        <TripTop at={at} />
      </div>
      <TripProgress at={at} />
      <span className={setup.kick}>{kick}</span>
      <h1 className={setup.title}>{title}</h1>
    </>
  );
  // One place at a time when the trip has more than one.
  const cityTabs = trip.cities.length > 1 && (
    <div className={`${setup.chips} ${setup.small}`} style={{ marginTop: 14 }}>
      {trip.cities.map((x, i) => (
        <button key={`${x.name}${i}`} type="button" className={i === city ? setup.on : ""} onClick={() => setCity(i)}>
          {x.name}
        </button>
      ))}
    </div>
  );

  if (step === "stays") {
    const chosen = trip.stays?.[String(city)]?.chosen ?? null;
    const list = stays?.[city] ?? [];
    const areas = (c.areas ?? []).map((a) => a.name);
    const dates = stayDates(trip, city, new Intl.DateTimeFormat("en-CA").format(new Date()));
    async function area(name: string) {
      setBusy("area");
      const r = await tripAction<{ trip: Trip }>({ id, action: "base", index: city, base: name });
      if (r?.trip) setTrip(r.trip);
      // Only this place's stays are found again.
      setStays((all) => all && all.map((l, i) => (i === city ? null : l)));
      setBusy("");
    }
    async function choose(placeId: string) {
      const next = chosen === placeId ? null : placeId;
      setTrip({ ...trip!, stays: { ...trip!.stays, [String(city)]: { shown: trip!.stays?.[String(city)]?.shown ?? list.map((s) => s.placeId), chosen: next } } });
      await tripAction({ id, action: "choose", index: city, placeId: next });
    }
    return (
      <main className={setup.screen}>
        {head(`Where to stay · ${c.name}`, <>Pick your <strong>stay</strong></>)}
        {cityTabs}
        {areas.length > 0 && (
          <>
            <p className={setup.label}>Area</p>
            <div className={`${setup.chips} ${setup.small}`}>
              {areas.map((a) => (
                <button key={a} type="button" className={c.base === a ? setup.on : ""} disabled={busy === "area"} onClick={() => area(a)}>
                  {a}
                </button>
              ))}
            </div>
          </>
        )}
        {stays === null && !notice ? (
          <div style={{ marginTop: 18 }}>
            <WaitFun kind="areas" compact />
          </div>
        ) : list.length === 0 ? (
          <p className={setup.sub}>{notice || `No well-reviewed stays found in your budget${c.base ? ` in ${c.base}` : ""}. Try another area.`}</p>
        ) : (
          list.map((s) => (
            <div key={s.placeId}>
              <button type="button" className={`${styles.stay} ${chosen === s.placeId ? styles.stayOn : ""}`} onClick={() => choose(s.placeId)}>
                <span className={styles.stayPic}>
                  <PickPhoto photo={s.photo} />
                </span>
                <div style={{ textAlign: "left" }}>
                  <b>{s.name}</b>
                  <small>
                    {s.rating ? `★ ${s.rating.toFixed(1)} · ` : ""}
                    {s.area}
                  </small>
                  <small>Google Maps</small>
                </div>
                <span className={styles.choose}>{chosen === s.placeId ? "✓ Chosen" : "Choose"}</span>
              </button>
              {/* A look at the place and its price, both on Google (testers, 23 Dec 2026); Feta never shows a price. */}
              <span className={styles.stayLinks}>
                <a href={s.mapsUri} target="_blank" rel="noopener noreferrer">
                  See it on Google Maps ↗
                </a>
                {s.website && (
                  <a href={s.website} target="_blank" rel="noopener noreferrer">
                    Their website ↗
                  </a>
                )}
                <a href={hotelPricesLink(s.name, c.base ? `${c.base}, ${c.name}` : c.name, dates, stayGuests(trip.who))} target="_blank" rel="noopener noreferrer">
                  Check prices{dates ? ` · ${shortDates(dates)}` : ""} ↗
                </a>
              </span>
            </div>
          ))
        )}
        <p className={setup.hint}>Well-reviewed stays for your budget. &ldquo;Check prices&rdquo; opens Google Hotels{dates ? " for your dates" : ""}; Feta never shows or promises a price.</p>
        <div className={setup.grow} />
        <div className={setup.actions}>
          <button type="button" className="btn-primary" onClick={() => go("travel")}>
            Next: getting there
          </button>
          <button type="button" className={setup.ghost} onClick={() => go("travel")}>
            Decide later
          </button>
        </div>
      </main>
    );
  }

  if (step === "travel")
    return (
      <main className={setup.screen}>
        {head("Getting there and around", <>{home && !trip.cities.some((x) => x.cityId === home.id) ? <>{home.name} → <strong>{place}</strong></> : <>Getting <strong>around</strong></>}</>)}
        <p className={setup.sub}>Rough estimates to plan with. Book with the airline or app you like.</p>
        {!transport ? (
          notice ? (
            <p className={setup.sub}>{notice}</p>
          ) : (
            <div style={{ marginTop: 18 }}>
              <WaitFun kind="areas" compact />
            </div>
          )
        ) : (
          <>
            {transport.legs.map((l, i) => (
              <div key={i} className={styles.legRow}>
                <span className={styles.legIcon} aria-hidden="true">
                  {MODE_ICON[l.mode] ?? "🚆"}
                </span>
                <div>
                  <b>
                    {l.mode === "flight" ? "Fly " : ""}
                    {l.from} → {l.to}
                  </b>
                  <small>
                    {hours(l.minutes)}
                    {l.note ? ` · ${l.note}` : ""}
                  </small>
                  {l.cost > 0 && <small className={styles.cost}>Usually about {formatMoney(l.cost, transport.currency as Currency)} per person</small>}
                </div>
              </div>
            ))}
            {transport.tip && <p className={setup.hint}>💡 {transport.tip}</p>}
            {transport.flights > 0 && (
              <p className={setup.hint}>
                Estimates, never prices.{" "}
                <a href={`https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights to ${place}`)}`} target="_blank" rel="noopener noreferrer">
                  Compare flights on Google Flights ↗
                </a>
              </p>
            )}
          </>
        )}
        <div className={setup.grow} />
        <button type="button" className="btn-primary" onClick={() => go("days")}>
          Next: your days
        </button>
      </main>
    );

  // The days, one place at a time and one day at a time, near the stay they
  // chose: each stop can be swapped or removed, and something added; the
  // chat at the bottom changes anything (founder, 1 Dec 2026).
  const saved = trip.days?.[String(city)] ?? [];
  const planned = saved.length;
  const shown = saved.find((d) => d.date === dayAt) ?? saved[0];
  // Every day of this place in one go, 3 at a time behind the scenes
  // (founder, 2 Dec 2026: 4 nights in Gulmarg showed only 3 days).
  async function plan() {
    setBusy("days");
    setNotice("");
    let from = planned;
    let first = "";
    while (from < c.nights) {
      const r = await tripAction<DaysReply>({ id, action: "days", index: city, fromDay: from, hotel: null });
      if (!r?.itinerary) {
        setNotice(r?.notice ?? "Couldn't plan those days just now. Try again.");
        break;
      }
      learn(r.itinerary.days.flatMap((d) => d.stops.map((x) => x.pick)));
      first ||= r.itinerary.days[0]?.date ?? "";
      from += Math.max(1, r.itinerary.days.length);
    }
    const t = await loadTrip(id);
    if (t) setTrip(t);
    if (first) setDayAt(first);
    setBusy("");
  }
  async function edit(op: "remove" | "swap" | "add", stop?: number, wish?: string) {
    if (!shown) return;
    setBusy(`${op}${stop ?? ""}`);
    setNotice("");
    const r = await tripAction<{ days: Trip["days"]; pick?: Pick; notice?: string }>({ id, action: "edit", index: city, date: shown.date, op, stop, wish });
    if (r?.pick) learn([r.pick]);
    if (r?.days) setTrip({ ...trip!, days: r.days });
    if (r?.notice) setNotice(r.notice);
    setBusy("");
  }
  return (
    <main className={setup.screen}>
      {head(`Your days · ${place}`, <>{shown ? <>{shown.label} · <strong>{c.base ?? c.name}</strong></> : <>Day by <strong>day</strong></>}</>)}
      {cityTabs}
      {saved.length > 0 && (
        <div className={`${setup.chips} ${setup.small}`} style={{ marginTop: 10 }}>
          {saved.map((d) => (
            <button key={d.date} type="button" className={d.date === shown?.date ? setup.on : ""} onClick={() => setDayAt(d.date)}>
              {new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric" }).format(new Date(`${d.date}T12:00:00Z`))}
            </button>
          ))}
        </div>
      )}
      {shown && (
        <div className={styles.day}>
          {/* An empty day says why, never a blank (testers, 23 Dec 2026). */}
          {shown.stops.length === 0 && (
            <p className={styles.emptyDay}>
              <b>Nothing on {shown.label} yet.</b> {shown.why ?? "Add something below, or ask in the chat."}
            </p>
          )}
          {shown.stops.map((st, k) => {
            const p = places[st.placeId];
            return (
              <div key={`${st.placeId}${k}`} className={styles.stop}>
                <span className={styles.at}>{st.time}</span>
                <span className={styles.stayPic} style={{ width: 56, height: 56 }}>
                  {(p?.pick?.photo ?? p?.photo) && <PickPhoto photo={(p?.pick?.photo ?? p?.photo)!} />}
                </span>
                <div>
                  <small>{st.slot}</small>
                  {p?.pick ? (
                    <button type="button" className={styles.stopName} onClick={() => onStop(p.pick!)}>
                      {p.name}
                    </button>
                  ) : (
                    <b>{p?.name ?? "…"}</b>
                  )}
                  {p?.area && <small>{p.area}</small>}
                  {/* Why it's there: the reason made with the plan, else how far it is (testers, 23 Dec 2026). */}
                  {st.because ? <small className={styles.stopWhy}>{st.because}</small> : st.travel && <small className={styles.stopWhy}>{st.travel} from {k === 0 ? "your stay" : "the stop before"}</small>}
                  <span className={styles.stopActs}>
                    <button type="button" disabled={!!busy} onClick={() => edit("swap", k)}>
                      {busy === `swap${k}` ? "Finding…" : "Swap"}
                    </button>
                    <button type="button" disabled={!!busy} aria-label={`Remove ${p?.name ?? "this stop"}`} onClick={() => edit("remove", k)}>
                      ✕ Remove
                    </button>
                  </span>
                </div>
              </div>
            );
          })}
          {adding ? (
            <form
              className={styles.chatBar}
              onSubmit={(e) => {
                e.preventDefault();
                const wish = addWish.trim();
                setAdding(false);
                setAddWish("");
                edit("add", undefined, wish || undefined);
              }}
            >
              <input id="trip-add" value={addWish} onChange={(e) => setAddWish(e.target.value)} placeholder="What? e.g. a sunset spot, gelato" aria-label="What to add" autoFocus maxLength={80} />
              <button type="submit" aria-label="Add">
                ＋
              </button>
            </form>
          ) : (
            <button type="button" className={styles.addStop} disabled={!!busy} onClick={() => setAdding(true)}>
              {busy === "add" ? "Finding something…" : shown.stops.length ? "＋ Add something to this day" : "＋ Add something"}
            </button>
          )}
        </div>
      )}
      {busy === "days" ? (
        <div style={{ marginTop: 24 }}>
          <WaitFun kind="plan" compact game />
        </div>
      ) : (
        planned < c.nights && (
          <button type="button" className={styles.addStop} style={{ marginTop: 12 }} onClick={plan}>
            {planned === 0 ? `Plan my ${c.nights} days in ${c.name}` : `Plan days ${planned + 1}–${c.nights} in ${c.name}`}
          </button>
        )
      )}
      {notice && <p className={setup.hint}>{notice}</p>}
      <div className={setup.grow} />
      <TripChat
        id={id}
        onChange={(t, found) => {
          learn(found);
          setTrip(t);
        }}
      />
      {/* Everything is kept as they go; this says so and goes to Saved (founder, 2 Dec 2026: it did nothing). */}
      <button
        type="button"
        className="btn-primary"
        onClick={() => {
          toast("Trip saved. It's in Saved, under your trips.");
          router.push("/lists");
        }}
      >
        Save my trip
      </button>
    </main>
  );
}

// "Plan a trip · 4 of 6" and a way out to Home at every step (founder, 2 Dec
// 2026: "how do i go back to home"); the trip is kept as they go.
export function TripTop({ at }: { at: number }) {
  const router = useRouter();
  return (
    <span className={styles.topRight}>
      Plan a trip · {at} of {TRIP_STEPS}
      <button type="button" aria-label="Leave to Home (your trip is kept in Saved)" onClick={() => router.push("/home")}>
        ✕
      </button>
    </span>
  );
}

// The chat inside the trip, like Mindtrip (founder, 1 Dec 2026): what they
// type changes the plan on screen, and Feta says what it changed. This
// trip only; Ask Feta is separate. About ₹2 a message.
export function TripChat({ id, onChange }: { id: string; onChange: (trip: Trip, found: Pick[]) => void }) {
  const [text, setText] = useState("");
  const [said, setSaid] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setSaid(message);
    setReply("");
    setText("");
    const r = await tripAction<{ reply: string; trip?: Trip; found?: Pick[] }>({ id, action: "chat", message });
    setReply(r?.reply ?? "Couldn't change the trip just now. Try again.");
    if (r?.trip) onChange(r.trip, r.found ?? []);
    setBusy(false);
  }
  return (
    <div className={styles.chat}>
      {said && (
        <p className={styles.said}>
          <span>{said}</span>
        </p>
      )}
      {(reply || busy) && (
        <p className={styles.reply}>
          <span aria-hidden="true">🧀</span> {busy ? "Changing your trip…" : reply}
        </p>
      )}
      <form
        className={styles.chatBar}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input id="trip-chat" value={text} onChange={(e) => setText(e.target.value)} placeholder="Change anything: a stop, a day, the hotel…" aria-label="Change anything in this trip" maxLength={400} disabled={busy} />
        <button type="submit" aria-label="Send" disabled={busy || !text.trim()}>
          ↑
        </button>
      </form>
    </div>
  );
}
