import { cityById, cityNamed, isCountryName } from "@/lib/server/cities";
import { askIs, LimitReached, withCosts } from "@/lib/server/costs";
import { readSearch } from "@/lib/server/search-reader";
import { userDb, userIdFor } from "@/lib/server/taste";
import { isSentence, readByRules, type SearchRead } from "@/lib/search-reading";

export const maxDuration = 20;

// Search reads a whole sentence (founder, 24 Dec 2026): what they typed
// becomes Where, What, When and Kind (search-reader.ts, about ₹0.3, the same
// sentence free for a day), and Where becomes a city Feta knows with the
// free city list. Nothing is searched or stored here, and a search never
// changes their taste: the picks list then searches with what was read.
// What they typed is never logged (askIs keeps only a keyed hash).

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const db = token ? userDb(token) : null;
  if (!token || !db || !(await userIdFor(db, token))) return Response.json({ error: "Not signed in" }, { status: 401 });
  let body: { text?: unknown; cityId?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Bad request" }, { status: 400 });
  }
  const text = typeof body.text === "string" ? body.text.slice(0, 200).trim() : "";
  const here = cityById(typeof body.cityId === "string" ? body.cityId : null);
  if (!text || !here) return Response.json({ error: "Bad request" }, { status: 400 });

  return withCosts(db, "search", async () => {
    askIs({ key: [text.toLowerCase()], label: "read a search" });
    // A short search, or past today's limit, is read by Feta's own rules (₹0).
    const reading = isSentence(text)
      ? await readSearch(text).catch((error) => {
          if (!(error instanceof LimitReached)) console.error(error);
          return readByRules(text);
        })
      : readByRules(text);
    const named = reading.where ? cityNamed(reading.where) : null;
    const reply: SearchRead = {
      reading,
      city: named,
      ...(reading.where && !named ? { unknown: isCountryName(reading.where) ? `“${reading.where}” is a whole country, so Feta searched ${here.name}. Name a city there to search it.` : `Feta doesn't know “${reading.where}” as a city yet, so it searched ${here.name}.` } : {}),
    };
    return Response.json(reply);
  });
}
