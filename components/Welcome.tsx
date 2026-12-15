"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import Mascot from "@/components/Mascot";
import ThemeToggle from "@/components/ThemeToggle";
import { useToast } from "@/components/Toast";
import { signInReturning } from "@/lib/auth";
import { setAnalytics } from "@/lib/analytics";
import { restoreFromAccount, saveAgeConfirmed, saveAnalyticsConsent, setUpOnThisPhone } from "@/lib/db";
import { supabase } from "@/lib/supabase";
import styles from "./Welcome.module.css";

// Three swipeable intro cards that say what Feta is (testers: "explain the
// concept first"; wording B, founder, 14 Nov 2026): going out, style
// (20 Nov 2026), trips; then the 18+ check on the last one. Back with ‹, a dot, or a swipe right.
const SLIDES = [
  { kick: "Meet Feta", head: "Where should we go tonight?", em: "Ask Feta.", sub: "Places to eat and things to do, checked against your budget and opening hours. Picked for you.", photo: "/welcome.jpg" },
  // Style has its own card (founder, 20 Nov 2026: the intro said nothing about it).
  { kick: "Your stylist", head: "Dressed for", em: "your plans.", sub: "What to wear for wherever you're going, from your own style, and brands that fit it.", photo: "/swipes/style.jpg" },
  { kick: "Your travel planner", head: "Trips,", em: "planned for you.", sub: "Any city, day by day, to your taste.", photo: "/swipes/trip.jpg" },
];

export default function Welcome() {
  const [slide, setSlide] = useState(0);
  const [isAdult, setIsAdult] = useState(false);
  // "Help improve Feta" (founder, 4 Dec 2026): said plainly, and left for
  // them to tick (founder, 15 Dec 2026, after the audit: India's and EU
  // privacy rules expect people to opt in themselves); also in You → Settings.
  const [helpOn, setHelpOn] = useState(false);
  const touchX = useRef<number | null>(null);
  const router = useRouter();
  const toast = useToast();
  const last = slide === SLIDES.length - 1;
  // Nothing shows until Feta knows they're new (founder, 25 Nov 2026: the
  // installed app flashed Welcome and "Sign in" on every open before Home).
  const [show, setShow] = useState(false);
  // Signed in with Google, but no Feta on that account yet (founder, 2 Dec
  // 2026: a new tester tapped "Already use Feta? Sign in", came back to this
  // screen and kept signing in): straight to the last card to set up, with
  // no Sign in to tap again.
  const [googleNew, setGoogleNew] = useState(false);
  const [opening, setOpening] = useState(false);

  // Returning people skip the setup: straight to their picks, from this
  // phone's copy or, if this phone is already signed in, from their account.
  useEffect(() => {
    if (setUpOnThisPhone()) {
      router.replace("/home");
      return;
    }
    supabase()
      .auth.getSession()
      .then(async ({ data }) => {
        if (!data.session) return setShow(true);
        if (await restoreFromAccount()) return router.replace("/home");
        // Back from "Sign in" with a Google account that never set up Feta.
        if (!data.session.user.is_anonymous) {
          setGoogleNew(true);
          setSlide(SLIDES.length - 1);
        }
        setShow(true);
      })
      .catch(() => setShow(true));
  }, [router, toast]);

  // One tap opens Google; tapping again while it opens does nothing.
  async function signIn() {
    if (opening) return;
    setOpening(true);
    const error = await signInReturning();
    if (error) {
      setOpening(false);
      toast("Couldn't reach Google. Try again.");
    }
  }

  function go(i: number) {
    setSlide(Math.max(0, Math.min(SLIDES.length - 1, i)));
  }

  function start() {
    saveAgeConfirmed().then(() => saveAnalyticsConsent(helpOn));
    setAnalytics(helpOn);
    router.push("/start");
  }

  if (!show) return <main className={styles.screen} aria-busy="true" />;
  const s = SLIDES[slide];
  return (
    <main
      className={styles.screen}
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        touchX.current = null;
        if (dx > 50) go(slide - 1);
        if (dx < -50) go(slide + 1);
      }}
    >
      <div className={styles.photo}>
        {SLIDES.map((x, i) => (
          <Image
            key={x.photo}
            src={x.photo}
            alt=""
            fill
            priority={i === 0}
            sizes="(max-width: 430px) 100vw, 430px"
            className={`kenburns ${i === slide ? styles.photoOn : ""}`}
          />
        ))}
        <div className={styles.scrim} />
        {/* Light or dark from the very first screen. */}
        <span className={styles.look}>
          <ThemeToggle onPhoto />
        </span>
        {!last && (
          <button type="button" className={styles.skip} onClick={() => go(SLIDES.length - 1)}>
            Skip
          </button>
        )}
      </div>

      <div className={styles.body}>
        {/* The cheese says hello, looks things up, then packs for a trip. */}
        <Mascot key={`cheese${slide}`} pose={slide === 1 ? "walk" : "wave"} prop={slide === 2 ? "suitcase" : undefined} size={92} pop className={styles.cheese} />
        <div className={styles.text} key={slide}>
          <p className={styles.kick}>
            {s.kick}
            {/* Feta is in beta for testers (founder, 24 Nov 2026). */}
            {s.kick === "Meet Feta" && <span className={styles.beta}>BETA</span>}
          </p>
          <h1 className={styles.headline}>
            {s.head} <em>{s.em}</em>
          </h1>
          <p className={styles.sub}>{s.sub}</p>
        </div>
        {googleNew && <p className={styles.signedIn}>✓ You&apos;re signed in with Google. Tick below and set up your Feta.</p>}
        {last && (
          <button type="button" role="checkbox" aria-checked={isAdult} className={styles.ageRow} onClick={() => setIsAdult(!isAdult)}>
            <span className={`${styles.tick} ${isAdult ? styles.tickOn : ""}`}>{isAdult ? "✓" : ""}</span>
            I&apos;m 18 or older
          </button>
        )}
        {last && (
          <button type="button" role="checkbox" aria-checked={helpOn} className={styles.ageRow} onClick={() => setHelpOn(!helpOn)}>
            <span className={`${styles.tick} ${helpOn ? styles.tickOn : ""}`}>{helpOn ? "✓" : ""}</span>
            <span>
              Help improve Feta
              <span className={styles.helpNote}>Anonymous taps and scrolls, through Microsoft Clarity</span>
            </span>
          </button>
        )}
        <div className={styles.nav}>
          <div className={styles.dots} role="tablist" aria-label="Intro">
            {SLIDES.map((_, i) => (
              <button key={i} type="button" role="tab" aria-selected={i === slide} aria-label={`Card ${i + 1}`} className={i === slide ? styles.dotOn : ""} onClick={() => go(i)} />
            ))}
          </div>
          {slide > 0 && (
            <button type="button" className={styles.back} onClick={() => go(slide - 1)}>
              ‹ Back
            </button>
          )}
        </div>
        <button type="button" className="btn-primary" disabled={last && !isAdult} onClick={() => (last ? start() : go(slide + 1))}>
          {last ? (googleNew ? "Set up my Feta" : "Let's start") : "Next"}
        </button>
        {!googleNew && (
          <button type="button" className={styles.signIn} onClick={signIn} disabled={opening}>
            {opening ? (
              "Opening Google…"
            ) : (
              <>
                Already use Feta? <b>Sign in</b>
              </>
            )}
          </button>
        )}
      </div>
    </main>
  );
}
