"use client";

import { useEffect, useRef, useState } from "react";
import { fetchPhoto, type Pick } from "@/lib/picks-client";

// A pick's photo. Picks arrive without the photo address; it is asked for
// only when the photo is about to come on screen, so places nobody scrolls
// to cost nothing.
export default function PickPhoto({ photo, className }: { photo: Pick["photo"]; className?: string }) {
  const [uri, setUri] = useState(photo?.uri || null);
  const ref = useRef<HTMLSpanElement>(null);
  const fellBack = useRef(false);

  useEffect(() => {
    if (uri || !photo?.ref || !ref.current) return;
    const ask = photo.ref;
    let live = true;
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        seen.disconnect();
        fetchPhoto(ask).then((u) => live && u && setUri(u));
      },
      { rootMargin: "200px" },
    );
    seen.observe(ref.current);
    return () => {
      live = false;
      seen.disconnect();
    };
  }, [photo, uri]);

  if (!photo) return null;
  return uri ? (
    // Google's photo address is short-lived, so it is shown as is. A list
    // place's own picture that won't load falls back to Google's photo,
    // once: a Google photo that won't load isn't asked for again and again.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={uri}
      alt=""
      referrerPolicy="no-referrer"
      draggable={false}
      className={className}
      onError={() => {
        if (!photo.ref || fellBack.current) return;
        fellBack.current = true;
        setUri(null);
      }}
    />
  ) : (
    <span ref={ref} aria-hidden="true" style={{ position: "absolute", inset: 0 }} />
  );
}
