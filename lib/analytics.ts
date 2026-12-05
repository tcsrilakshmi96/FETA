// "Help improve Feta" (founder, 4 Dec 2026): Microsoft Clarity's heat maps
// and recordings, only for people who said yes (the last Welcome card, You →
// Settings). The choice lives on the phone so it applies from the first
// screen; it is also saved to their account and the consent log (lib/db.ts).
// Every word on screen is masked for Clarity (data-clarity-mask on the app,
// app/layout.tsx), so Google's place data never reaches it; taps and
// scrolls still show. Only on Feta's own site, never on test servers, and
// never for test visitors (?qa=<tester code>): they aren't counted as people,
// and Clarity would record the link with the tester code in it.
import { isQa } from "@/lib/supabase";

const KEY = "feta.analytics";
const PROJECT = "znq57jjvj0";
const LIVE = /(^|\.)askfeta\.com$|^feta-beige\.vercel\.app$/;

type Clarity = ((...args: unknown[]) => void) & { q?: unknown[] };
declare global {
  interface Window {
    clarity?: Clarity;
  }
}

export function analyticsOn(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAnalytics(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {}
  if (on) startAnalytics();
  else {
    window.clarity?.("consent", false);
    window.clarity?.("stop");
  }
}

export function startAnalytics() {
  if (typeof window === "undefined" || !analyticsOn() || !LIVE.test(location.hostname) || isQa() || window.clarity) return;
  const c: Clarity = (...args: unknown[]) => {
    (c.q = c.q ?? []).push(args);
  };
  window.clarity = c;
  const s = document.createElement("script");
  s.async = true;
  s.src = `https://www.clarity.ms/tag/${PROJECT}`;
  document.head.appendChild(s);
}
