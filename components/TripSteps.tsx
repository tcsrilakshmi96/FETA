"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import ItineraryView from "@/components/ItineraryView";
import PickPhoto from "@/components/PickPhoto";
import { SavedDayRow } from "@/components/TripCard";
import { TRIP_STEPS, TripProgress } from "@/components/TripStart";
import WaitFun from "@/components/WaitFun";
import { loadCity, type City } from "@/lib/cities";
import { formatMoney, type Currency } from "@/lib/currency";
import type { Pick } from "@/lib/picks-client";
import type { Itinerary } from "@/lib/server/itinerary";
import { loadTrip, tripAction, type DaysReply, type Stay, type Trip, type TripTransport } from "@/lib/trip-client";
import setup from "./Setup.module.css";
import styles from "./TripStart.module.css";

// Plan a trip, steps 4 to 6 (founder, 1 Dec 2026, from her approved
// mock-up): where to stay in each place (the area, then 3 stays in their
// budget, Google's), getting there and around (rough estimates), and the
// days, near the stay they chose. Each is kept on the trip as they go.
export type TripStep = "stays" | "travel" | "days";
const MODE_ICON: Record<string, string> = { train: "🚆", flight: "✈️", bus: "🚌", ferry: "⛴", car: "🚕" };
const hours = (m: number) => (m < 60 ? `${m} min` : `about ${Math.floor(m / 60)} h${m % 60 >= 15 ? ` ${Math.round((m % 60) / 5) * 5}` : ""}`);

export default function TripSteps({ id, step, onStop }: { id: string; step: TripStep; onStop: (p: Pick) => void }) {
  const router = useRouter();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [city, setCity] = useState(0);
  const [stays, setStays] = useState<Stay[][] | null>(null);
  const [transport, setTransport] = useState<TripTransport | null>(null);
  const [days, setDays] = useState<Record<number, Itinerary[]>>({});
  const [busy, setBusy] = useState("");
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

  // The stays for every place, in their budget (one search a place, about ₹3).
  useEffect(() => {
    if (step !== "stays" || !trip || stays || !read) return;
    let live = true;
    tripAction<{ stays: Stay[][]; error?: string }>({ id, action: "stays", budget: trip.hotel_budget, home: home?.id ?? null }).then((r) => {
      if (!live) return;
      if (r?.stays) setStays(r.stays);
      else setNotice(r?.error ?? "Couldn't find stays just now. Try again in a minute.");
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
        <span>
          Plan a trip · {at} of {TRIP_STEPS}
        </span>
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
    async function area(name: string) {
      setBusy("area");
      const r = await tripAction<{ trip: Trip }>({ id, action: "base", index: city, base: name });
      if (r?.trip) setTrip(r.trip);
      setStays(null);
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
            <button key={s.placeId} type="button" className={`${styles.stay} ${chosen === s.placeId ? styles.stayOn : ""}`} onClick={() => choose(s.placeId)}>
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
          ))
        )}
        <p className={setup.hint}>Well-reviewed stays for your budget. Prices aren&apos;t on Google for most stays, so check before you book.</p>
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

  // The days, one place at a time, 3 days per tap, near the stay they chose.
  const saved = trip.days?.[String(city)] ?? [];
  const fresh = new Set((days[city] ?? []).flatMap((it) => it.days.map((d) => d.date)));
  const planned = saved.length;
  const next = Math.min(c.nights, planned + 3);
  async function plan() {
    setBusy("days");
    setNotice("");
    const r = await tripAction<DaysReply>({ id, action: "days", index: city, fromDay: planned, hotel: null });
    if (r?.itinerary) {
      setDays({ ...days, [city]: [...(days[city] ?? []), r.itinerary] });
      const t = await loadTrip(id);
      if (t) setTrip(t);
    } else setNotice(r?.notice ?? "Couldn't plan those days just now. Try again.");
    setBusy("");
  }
  return (
    <main className={setup.screen}>
      {head(`Your days · ${place}`, <>Day by <strong>day</strong></>)}
      {cityTabs}
      <div className={styles.day}>
        {saved
          .filter((d) => !fresh.has(d.date))
          .map((d) => (
            <SavedDayRow key={d.date} city={c.name} day={d} />
          ))}
        {(days[city] ?? []).map((it, k) => (
          <ItineraryView key={k} itinerary={it} onStop={onStop} />
        ))}
      </div>
      {busy === "days" ? (
        <WaitFun kind="plan" compact game />
      ) : (
        planned < c.nights && (
          <button type="button" className={styles.addStop} onClick={plan}>
            {planned === 0 ? `Plan my days in ${c.name}` : `Plan days ${planned + 1}–${next} in ${c.name}`}
          </button>
        )
      )}
      {notice && <p className={setup.hint}>{notice}</p>}
      <div className={setup.grow} />
      <button type="button" className="btn-primary" style={{ marginTop: 16 }} onClick={() => go("done")}>
        Save my trip
      </button>
    </main>
  );
}
