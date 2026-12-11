import { distanceKm } from "@/lib/cities";
import type { Pick } from "@/lib/server/picks";

// Of the first 3, the one nearest `to` moves to the front (a short distance
// apart counts as near, so the best fit stays first when they're all close).
export function nearestFirst(picks: Pick[], to: Pick | undefined): Pick[] {
  if (!to || to.lat === undefined || to.lng === undefined || picks.length < 2) return picks;
  const at = { lat: to.lat, lng: to.lng };
  const km = (p: Pick) => (p.lat === undefined || p.lng === undefined ? Infinity : distanceKm(at, { lat: p.lat, lng: p.lng }));
  const first = km(picks[0]);
  if (first <= NEAR_KM) return picks;
  const best = picks.slice(0, 3).reduce((b, p) => (km(p) < km(b) ? p : b), picks[0]);
  return best === picks[0] ? picks : [best, ...picks.filter((p) => p !== best)];
}
const NEAR_KM = 3;

// Home's tiles take turns through the top 3 each visit (`visitNumber`): this
// visit's pick first, the rest after it in order.
export function inTurn(picks: Pick[], turn: number): Pick[] {
  if (!picks.length) return picks;
  const k = turn % Math.min(3, picks.length);
  return k ? [picks[k], ...picks.filter((_, i) => i !== k)] : picks;
}

// Home's Do tile when Eat is shown too: this visit's thing to do, unless one
// of the top 3 is much nearer the Eat tile's place (the two read as one
// outing; audit, 11 Dec 2026: from the second visit the Eat tile had moved
// on to another place, so Do could be far from it again).
export function doTileFor(doPicks: Pick[], eat: Pick | undefined, turn: number): Pick | undefined {
  return nearestFirst(inTurn(doPicks, turn), eat)[0];
}
