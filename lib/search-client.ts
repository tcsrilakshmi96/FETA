"use client";

import type { SearchRead } from "@/lib/search-reading";
import { currentUserId, supabase } from "@/lib/supabase";

// Reads a sentence typed in Search (/api/search; about ₹0.3, the same
// sentence free for a day). Kept in this tab with the words themselves
// (lib/typed.ts), so a reload or going back reads nothing again.
const KEY = "feta.read.";

export async function readSentence(text: string, cityId: string): Promise<SearchRead | null> {
  const key = `${KEY}${cityId}|${text.trim().toLowerCase().slice(0, 200)}`;
  try {
    const kept = sessionStorage.getItem(key);
    if (kept) return JSON.parse(kept) as SearchRead;
  } catch {
    // Read again.
  }
  await currentUserId();
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) return null;
  try {
    const res = await fetch("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: text.slice(0, 200), cityId }),
    });
    if (!res.ok) return null;
    const read = (await res.json()) as SearchRead;
    if (!read?.reading) return null;
    try {
      sessionStorage.setItem(key, JSON.stringify(read));
    } catch {
      // Not kept; read again next time.
    }
    return read;
  } catch {
    return null;
  }
}
