"use client";

import { useEffect, useRef, useState } from "react";
import { fetchPhoto, type Pick } from "@/lib/picks-client";

// A pick's photo. Picks arrive without the photo address; it is asked for
// only when the photo is about to come on screen, so places nobody scrolls
// to cost nothing.
// What was loaded belongs to one photo (founder, 1 Dec 2026: after a fresh
// set, Home's tile showed the new place's name over the old place's photo,
// and the new one was never asked for), and a picture that won't load falls
// back to Google's once, never over and over (audit, 30 Nov 2026).
export default function PickPhoto({ photo, className }: { photo: Pick["photo"]; className?: string }) {
  const key = `${photo?.uri ?? ""}|${photo?.ref ?? ""}`;
  const [got, setGot] = useState<{ key: string; uri: string | null; failed?: boolean }>({ key, uri: photo?.uri || null });
  const mine = got.key === key ? got : { key, uri: photo?.uri || null };
  const uri = mine.uri;
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (uri || !photo?.ref || !ref.current || (mine.failed && !photo.uri)) return;
    const ask = photo.ref;
    let live = true;
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        seen.disconnect();
        fetchPhoto(ask).then((u) => live && u && setGot({ key, uri: u, failed: true }));
      },
      { rootMargin: "200px" },
    );
    seen.observe(ref.current);
    return () => {
      live = false;
      seen.disconnect();
    };
  }, [photo, uri, key, mine.failed]);

  if (!photo) return null;
  return uri ? (
    // Google's photo address is short-lived, so it is shown as is. A list
    // place's own picture that won't load falls back to Google's photo.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={uri}
      src={uri}
      alt=""
      referrerPolicy="no-referrer"
      draggable={false}
      className={className}
      onError={() => !mine.failed && photo.ref && setGot({ key, uri: null, failed: true })}
    />
  ) : (
    <span ref={ref} aria-hidden="true" style={{ position: "absolute", inset: 0 }} />
  );
}
