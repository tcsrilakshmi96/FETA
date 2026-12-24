import { FAKE } from "@/lib/server/fake-places";
import { cityById } from "@/lib/server/cities";
import { askIs, limitNoticeHere, overBudget, withCosts } from "@/lib/server/costs";
import { makeLooks, recentPieces, swapPiece, type LookAsk, styleGuide } from "@/lib/server/style";
import { userDb, userIdFor } from "@/lib/server/taste";
import { SLOTS, WHERES, budgetLabels, styleById, type Look, type LookFor, type Slot, type Where } from "@/lib/style";
import type { Currency } from "@/lib/currency";

// Two Gemini calls at most (a look redone once) fit inside this (founder,
// 23 Nov 2026: at 45 s a slow redo was cut off: "couldn't put looks together").
export const maxDuration = 60;

// What to wear (founder, 22–23 Nov 2026, docs/style-spec.md): 3 complete
// looks for one outing, or one piece of a look changed. What they are,
// their wardrobe, usual brands and what was off are read here from their
// account, not taken from the phone.
const t = (v: unknown, n: number) => String(v ?? "").slice(0, n);

function forOf(x: unknown): LookFor | null {
  const f = x as Partial<LookFor> | null;
  if (!f || typeof f !== "object") return null;
  const where = f.where === "plan" || WHERES.some((w) => w.id === f.where) ? (f.where as Where | "plan") : null;
  if (!where) return null;
  return {
    key: t(f.key, 200),
    text: t(f.text, 120),
    where,
    stops: (Array.isArray(f.stops) ? f.stops : []).slice(0, 5).map((s) => ({ name: t(s.name, 60), kind: t(s.kind, 40), time: s.time ? t(s.time, 12) : undefined })),
    walkKm: typeof f.walkKm === "number" && Number.isFinite(f.walkKm) ? f.walkKm : null,
    place: f.place ? t(f.place, 160) : undefined,
    setting: (Array.isArray(f.setting) ? f.setting : []).slice(0, 4).map((s) => t(s, 30)),
    avoid: f.avoid ? t(f.avoid, 160) : undefined,
    own: f.own ? t(f.own, 80) : undefined,
    tomorrow: !!f.tomorrow,
  };
}

function lookOf(x: unknown): Look | null {
  const l = x as Partial<Look> | null;
  // A piece Feta doesn't know refuses the look rather than dropping it, so
  // the phone's piece number still points at the same piece (audit, 24 Nov 2026).
  if (!l || !Array.isArray(l.pieces) || l.pieces.length > 12 || !styleById(String(l.style)) || l.pieces.some((p) => !SLOTS.includes(p?.slot as Slot))) return null;
  return {
    id: t(l.id, 40),
    style: String(l.style),
    title: t(l.title, 60),
    why: t(l.why, 220),
    pieces: l.pieces.map((p) => ({ slot: p.slot as Slot, name: t(p.name, 60) })),
  };
}

// Their clothes budget per piece in words ("₹1,000–3,000"), so every piece
// is one they'd buy (testers, 23 Dec 2026: the budget never reached the looks).
function budgetWords(levels: string[], currency: string | null | undefined): string | null {
  if (!levels.length || !currency) return null;
  const labels = budgetLabels(currency as Currency);
  const picked = levels.map((l) => labels[Number(l.slice(1)) - 1]).filter(Boolean);
  return picked.length ? picked.join(" or ") : null;
}

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const db = token ? userDb(token) : null;
  const userId = token && db ? await userIdFor(db, token) : null;
  if (!db || !userId) return Response.json({ error: "Not signed in" }, { status: 401 });
  let body: { for?: unknown; cityId?: string; localTime?: string; avoid?: string[]; swap?: { look?: unknown; index?: number; tried?: string[] } };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const lookFor = forOf(body.for);
  if (!lookFor) return Response.json({ error: "Bad request" }, { status: 400 });
  // Looks shown in the last week, so new ones vary their main pieces
  // (tester, 30 Nov 2026: "repetition in the recs").
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const [{ data: p }, { data: loved }, { data: worn }, { data: shown }] = await Promise.all([
    db.from("style_profiles").select("*").maybeSingle(),
    db.from("loved_brands").select("brands (name)"),
    db.from("style_sets").select("looks, chosen").not("chosen", "is", null).order("chosen_at", { ascending: false }).limit(8),
    db.from("style_sets").select("looks").gte("day", weekAgo).order("created_at", { ascending: false }).limit(14),
  ]);
  // Every style they chose takes its turn (testers, 23 Dec 2026: only the
  // first 6 were ever used).
  const styles: string[] = (p?.styles ?? []).filter((s: string) => styleById(s)).slice(0, 37);
  if (!styles.length) return Response.json({ error: "No styles" }, { status: 400 });
  if (!FAKE && (await overBudget(db))) return Response.json({ notice: await limitNoticeHere("style"), limited: true });
  const ask: LookAsk = {
    styles,
    wears: p?.wears === "men" || p?.wears === "both" ? p.wears : "women",
    for: lookFor,
    city: cityById(body.cityId)?.name ?? "their city",
    localTime: t(body.localTime, 48),
    count: 3,
    wardrobe: (p?.wardrobe ?? []).slice(0, 30),
    usuals: ((loved ?? []) as unknown as { brands: { name: string } | null }[]).map((r) => r.brands?.name).filter((n): n is string => !!n),
    cues: (p?.cues ?? []).slice(0, 8),
    budget: budgetWords(p?.budget ?? [], p?.currency),
    worn: ((worn ?? []) as { looks: Look[]; chosen: number }[]).map((r) => r.looks?.[r.chosen]?.title).filter((x): x is string => !!x),
    off: (p?.off_notes ?? []).slice(-6),
    avoid: (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 9).map((a) => t(a, 160)),
    recent: recentPieces(((shown ?? []) as { looks: Look[] }[]).flatMap((r) => r.looks ?? [])),
    guide: await styleGuide(db, styles).catch(() => ""),
  };
  if (body.swap) {
    const look = lookOf(body.swap.look);
    const index = Number(body.swap.index);
    if (!look || !Number.isInteger(index) || !look.pieces[index]) return Response.json({ error: "Bad request" }, { status: 400 });
    return withCosts(db, "style_swap", async () => {
    askIs({ key: [look.id, index, (body.swap?.tried ?? []).length], label: `swap a ${look.pieces[index].slot}` });
      try {
        return Response.json({ look: await swapPiece(ask, look, index, (body.swap?.tried ?? []).slice(0, 6).map((x) => t(x, 60))) });
      } catch (error) {
        console.error(error);
        return Response.json({ notice: "Couldn't find another one just now." });
      }
    });
  }
  return withCosts(db, "style_looks", async () => {
    askIs({ key: [lookFor.key, ask.avoid.length], label: `looks · ${lookFor.where}${lookFor.tomorrow ? " · tomorrow" : ""}` });
    try {
      return Response.json({ looks: await makeLooks(ask) });
    } catch (error) {
      console.error(error);
      return Response.json({ notice: "Feta couldn't put looks together just now. Try again in a moment." });
    }
  });
}
