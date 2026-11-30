import { askIs, overBudget, withCosts } from "@/lib/server/costs";
import { photoName, photoPlace } from "@/lib/server/photo-ref";
import { placePhotoName, photoUri } from "@/lib/server/places";
import { userDb, userIdFor } from "@/lib/server/taste";

// One pick's photo, asked for by the phone only when the card is on screen.
export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { ref } = (await request.json().catch(() => ({}))) as { ref?: string };
  const name = ref ? photoName(ref) : null;
  const place = ref && !name ? photoPlace(ref) : null;
  if (!name && !place) return Response.json({ error: "Bad photo" }, { status: 400 });
  const db = userDb(token);
  if (!(await userIdFor(db, token))) return Response.json({ error: "Not signed in" }, { status: 401 });
  // Nothing more is spent once their day's limit is reached (audit, 24 Nov 2026).
  if (await overBudget(db)) return Response.json({ uri: null });
  const uri = await withCosts(db, "photo", async () => {
    askIs({ key: name ?? `place:${place}`, label: "place photo" });
    // A list place shown from Feta's own data: find its photo first.
    const which = name ?? (await placePhotoName(place!));
    return which ? photoUri(which) : null;
  });
  return Response.json({ uri });
}
