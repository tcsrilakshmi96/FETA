"use client";

// What someone typed in Search travels to the next screen inside this tab,
// never in the page address (audit, 5 and 12 Dec 2026: Clarity records
// addresses, and the privacy page says every word on screen is hidden from
// it). The address carries only a random key; a reload in the same tab
// still finds the words.
const KEY = "feta.typed.";

export function passTyped(text: string): string {
  const id = Math.random().toString(36).slice(2, 10);
  try {
    sessionStorage.setItem(KEY + id, text.slice(0, 200));
  } catch {
    // Storage blocked: the next screen opens without the words.
  }
  return id;
}

export function typedFrom(params: URLSearchParams): string | null {
  const id = params.get("t");
  if (!id) return null;
  try {
    return sessionStorage.getItem(KEY + id);
  } catch {
    return null;
  }
}
