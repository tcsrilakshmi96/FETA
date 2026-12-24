"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import PickPhoto from "@/components/PickPhoto";
import { TripProgress } from "@/components/TripStart";
import { TripChat, TripTop } from "@/components/TripSteps";
import { loadTrip, tripAction, type Trip } from "@/lib/trip-client";
import setup from "./Setup.module.css";
import styles from "./TripStart.module.css";

// Plan a trip, step 3 (founder, 1 Dec 2026): the route Venice planned, to
// change right here: nights − and +, the order, a stop removed or added.
// "Looks good" saves it (getting around, stays and days are worked out
// from it after).
type Stop = Trip["cities"][number];

export default function TripRoute({ id }: { id: string }) {
  const router = useRouter();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [cities, setCities] = useState<Stop[]>([]);
  const [adding, setAdding] = useState(false);
  const [newStop, setNewStop] = useState("");
  const [saving, setSaving] = useState(false);
  // A photo for each stop, by its name (so it follows the stop when moved):
  // a signed reference to the stop's place on Google Maps, whose photo is
  // fetched once it's on screen (testers, 23 Dec 2026).
  const [photos, setPhotos] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    loadTrip(id).then((t) => {
      if (!live) return;
      setTrip(t);
      setCities(t?.cities ?? []);
      if (!t?.cities.length) return;
      tripAction<{ photos: (string | null)[] }>({ id, action: "photos" }).then((r) => {
        if (!live || !r?.photos) return;
        setPhotos(Object.fromEntries(t.cities.flatMap((c, i) => (r.photos[i] ? [[c.name, r.photos[i]!]] : []))));
      });
    });
    return () => {
      live = false;
    };
  }, [id]);

  const nights = cities.reduce((n, c) => n + c.nights, 0);
  const place = trip?.title.replace(/^\d+ nights? in /, "") ?? "";
  const set = (i: number, patch: Partial<Stop>) => setCities(cities.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const move = (i: number, by: number) => {
    const next = [...cities];
    const [c] = next.splice(i, 1);
    next.splice(i + by, 0, c);
    setCities(next);
  };

  async function save() {
    setSaving(true);
    await tripAction({ id, action: "save", cities });
    router.push(`/trip/${id}?step=stays`);
  }

  if (!trip)
    return (
      <main className={setup.screen}>
        <p className={setup.sub}>Opening your trip…</p>
      </main>
    );

  return (
    <main className={setup.screen}>
      <div className={setup.top}>
        <button type="button" onClick={() => router.push("/trip/new")}>
          ‹ Start again
        </button>
        <TripTop at={3} />
      </div>
      <TripProgress at={3} />
      <span className={setup.kick}>Your route · {place}</span>
      <h1 className={setup.title}>
        {nights} {nights === 1 ? "night" : "nights"},{" "}
        <strong>
          {cities.length} {cities.length === 1 ? "stop" : "stops"}
        </strong>
      </h1>
      <p className={setup.sub}>Change the nights or the order. Your stays and days are planned from here.</p>
      {cities.map((c, i) => (
        <div key={`${c.name}${i}`} className={styles.leg}>
          {photos[c.name] && (
            <span className={styles.legPic}>
              <PickPhoto photo={{ uri: "", ref: photos[c.name], credit: "" }} creditClass={styles.picCredit} />
            </span>
          )}
          <span className={styles.legNo}>{i + 1}</span>
          <div>
            <b>{c.name}</b>
            {c.focus && <small className={styles.legFor}>For: {c.focus}</small>}
            {c.story && <small>{c.story}</small>}
            {/* Where to stay there and why (already planned with the route, never shown before; testers, 23 Dec 2026). */}
            {(c.areas ?? []).length > 0 ? (
              <ul className={styles.areaList}>
                {(c.areas ?? []).map((a) => (
                  <li key={a.name}>
                    <b>
                      {a.name}
                      {c.base === a.name ? " ✓" : ""}
                    </b>
                    {a.why ? ` · ${a.why}` : ""}
                  </li>
                ))}
              </ul>
            ) : null}
            {c.base && !(c.areas ?? []).some((a) => a.name === c.base) && <small>Staying in {c.base}</small>}
            <span className={styles.stopActs}>
              {i > 0 && (
                <button type="button" aria-label={`Move ${c.name} earlier`} onClick={() => move(i, -1)}>
                  ↑ Earlier
                </button>
              )}
              {i < cities.length - 1 && (
                <button type="button" aria-label={`Move ${c.name} later`} onClick={() => move(i, 1)}>
                  ↓ Later
                </button>
              )}
              {cities.length > 1 && (
                <button type="button" aria-label={`Remove ${c.name}`} onClick={() => setCities(cities.filter((_, k) => k !== i))}>
                  ✕ Remove
                </button>
              )}
            </span>
          </div>
          <span className={styles.pm}>
            <button type="button" aria-label={`One night less in ${c.name}`} disabled={c.nights <= 1} onClick={() => set(i, { nights: c.nights - 1 })}>
              −
            </button>
            <b>{c.nights}</b>
            <button type="button" aria-label={`One night more in ${c.name}`} disabled={c.nights >= 30} onClick={() => set(i, { nights: c.nights + 1 })}>
              +
            </button>
          </span>
        </div>
      ))}
      {adding ? (
        <form
          className={styles.chatBar}
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            const name = newStop.trim();
            if (!name) return;
            setCities([...cities, { name: name.slice(0, 40), country: cities[cities.length - 1]?.country ?? "", cityId: null, nights: 2, story: "", focus: "", areas: [], base: null }]);
            setNewStop("");
            setAdding(false);
          }}
        >
          <input id="trip-add-stop" value={newStop} onChange={(e) => setNewStop(e.target.value)} placeholder="A place to add, e.g. Gokarna" aria-label="A place to add" autoFocus maxLength={40} />
          <button type="submit" aria-label="Add">
            ＋
          </button>
        </form>
      ) : (
        <button type="button" className={styles.addStop} style={{ marginTop: 12 }} onClick={() => setAdding(true)}>
          ＋ Add a stop
        </button>
      )}
      <div className={setup.grow} />
      <TripChat
        id={id}
        onChange={(t) => {
          setTrip(t);
          setCities(t.cities);
        }}
      />
      <button type="button" className="btn-primary" disabled={saving || cities.length === 0} onClick={save}>
        {saving ? "Saving…" : "Looks good"}
      </button>
    </main>
  );
}
