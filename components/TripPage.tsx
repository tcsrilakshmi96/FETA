"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import LetsGo from "@/components/LetsGo";
import PickDetails from "@/components/PickDetails";
import TripCard from "@/components/TripCard";
import TripRoute from "@/components/TripRoute";
import TripSteps from "@/components/TripSteps";
import { loadCity, type City } from "@/lib/cities";
import { deleteTrip } from "@/lib/trip-client";
import type { Pick } from "@/lib/picks-client";
import styles from "./TripPage.module.css";

// A saved trip on its own page (founder, 14 Nov 2026: opening a trip from
// Saved should show everything planned, not the chat): the route with the
// stories, getting around, the hotels and the days, all still changeable.
export default function TripPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  // Just planned: the route to change first (Plan a trip, step 3).
  // A saved trip opens at its days; Back goes through travel, stays and route.
  const step = useSearchParams().get("step") ?? "days";
  const [home, setHome] = useState<City | null>(null);
  const [detail, setDetail] = useState<Pick | null>(null);
  const [going, setGoing] = useState<Pick | null>(null);
  // Remove this trip (founder, 1 Dec 2026), asked once on the page itself.
  const [removing, setRemoving] = useState<"" | "ask" | "busy">("");

  async function remove() {
    setRemoving("busy");
    if (await deleteTrip(id)) router.push("/lists");
    else setRemoving("ask");
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the city is only readable in the browser
    setHome(loadCity());
  }, []);

  if (step === "route") return <TripRoute id={id} />;
  if (step === "stays" || step === "travel" || step === "days")
    return (
      <>
        <TripSteps id={id} step={step} onStop={setDetail} />
        {detail && <PickDetails pick={detail} onClose={() => setDetail(null)} onSave={() => setDetail(null)} onGo={() => (setGoing(detail), setDetail(null))} />}
        {going && <LetsGo pick={going} cityId={home?.id ?? ""} onClose={() => setGoing(null)} />}
      </>
    );
  return (
    <main className={styles.screen}>
      <div className={styles.top}>
        <button type="button" className={styles.back} onClick={() => router.push("/lists")}>
          ‹ Saved
        </button>
        <button type="button" className={styles.chat} onClick={() => router.push(`/ask?trip=${id}`)}>
          Change it in chat 🧀
        </button>
      </div>
      <TripCard id={id} home={home} onStop={setDetail} page />
      <div className={styles.remove}>
        {removing ? (
          <>
            <span>Remove this trip? It can&apos;t be brought back.</span>
            <button type="button" className={styles.removeYes} disabled={removing === "busy"} onClick={remove}>
              Yes, remove
            </button>
            <button type="button" onClick={() => setRemoving("")}>
              Keep it
            </button>
          </>
        ) : (
          <button type="button" className={styles.removeYes} onClick={() => setRemoving("ask")}>
            Remove this trip
          </button>
        )}
      </div>
      {detail && (
        <PickDetails
          pick={detail}
          onClose={() => setDetail(null)}
          onSave={() => setDetail(null)}
          onGo={() => {
            setGoing(detail);
            setDetail(null);
          }}
        />
      )}
      {going && <LetsGo pick={going} cityId={home?.id ?? ""} onClose={() => setGoing(null)} />}
    </main>
  );
}
