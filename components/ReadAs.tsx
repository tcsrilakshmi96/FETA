"use client";

import { useState } from "react";
import { findCities } from "@/lib/cities";
import type { Origin } from "@/lib/origin";
import { KIND_LABEL, WHEN_LABEL, type ReadKind, type ReadWhen, type SearchRead } from "@/lib/search-reading";
import styles from "./ReadAs.module.css";

// "Feta read it as" (founder, 24 Dec 2026, mock section 2): what Feta read
// from a sentence typed in Search, as Where · What · When · Kind pills. A
// tap opens that one to change; a change searches again with the new value
// (no second reading). The city is found in Feta's free city list.
type Edit = "where" | "what" | "when" | "kind" | null;

export default function ReadAs({ read, here, onChange }: { read: SearchRead; here: Origin; onChange: (r: SearchRead) => void }) {
  const [edit, setEdit] = useState<Edit>(null);
  const [text, setText] = useState("");
  const [miss, setMiss] = useState<string | null>(null);
  const r = read.reading;
  const away = !!read.city && read.city.id !== here.city.id;
  const where = away ? read.city!.name : here.source === "gps" ? "Near you" : here.source === "area" ? here.label : here.city.name;
  const what = r.wide ? "What's on, for what you're into" : r.what;
  const open = (e: Edit, start = "") => {
    setEdit(edit === e ? null : e);
    setText(start);
    setMiss(null);
  };
  const change = (next: Partial<SearchRead["reading"]>, city?: SearchRead["city"]) => {
    onChange({ reading: { ...r, ...next }, city: city === undefined ? read.city : city });
    setEdit(null);
  };
  async function findWhere() {
    const q = text.trim();
    if (!q) return;
    const [c] = await findCities(q);
    if (!c) return setMiss(`No city called “${q}” in Feta yet.`);
    change({ where: c.name }, c);
  }
  const note = read.unknown ?? (r.wide ? "That's wide, so Feta uses what you're into." : away ? `Not where you are, so it searches anywhere in ${read.city!.name}.` : null);

  return (
    <section className={styles.box} aria-label="Feta read it as">
      <p className={styles.kick}>Feta read it as</p>
      <div className={styles.pills}>
        <button type="button" className={`${styles.pill} ${edit === "where" ? styles.on : ""}`} onClick={() => open("where", away ? read.city!.name : "")}>
          <em>Where</em> {where} ✎
        </button>
        <button type="button" className={`${styles.pill} ${edit === "what" ? styles.on : ""}`} onClick={() => open("what", r.what)}>
          <em>What</em> {what} ✎
        </button>
        <button type="button" className={`${styles.pill} ${edit === "when" ? styles.on : ""}`} onClick={() => open("when")}>
          <em>When</em> {WHEN_LABEL[r.when]} ✎
        </button>
        <button type="button" className={`${styles.pill} ${edit === "kind" ? styles.on : ""}`} onClick={() => open("kind")}>
          <em>Kind</em> {r.food ? "Places to eat and drink" : KIND_LABEL[r.kind]} ✎
        </button>
      </div>

      {edit === "where" && (
        <form
          className={styles.edit}
          onSubmit={(e) => {
            e.preventDefault();
            void findWhere();
          }}
        >
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="A city" aria-label="Where" maxLength={60} />
          <button type="submit" className={styles.go}>
            Search
          </button>
          {away && (
            <button type="button" className={styles.choice} onClick={() => change({ where: null }, null)}>
              {here.source === "gps" ? "Near you" : here.source === "area" ? here.label : here.city.name}
            </button>
          )}
          {miss && <p className={styles.miss}>{miss}</p>}
        </form>
      )}
      {edit === "what" && (
        <form
          className={styles.edit}
          onSubmit={(e) => {
            e.preventDefault();
            const t = text.trim().slice(0, 60);
            if (t) change({ what: t, wide: false });
          }}
        >
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. jazz, pop-ups, pottery" aria-label="What" maxLength={60} />
          <button type="submit" className={styles.go}>
            Search
          </button>
          {!r.wide && (
            <button type="button" className={styles.choice} onClick={() => change({ what: "", wide: true, food: false, kind: "events" })}>
              What I&apos;m into
            </button>
          )}
        </form>
      )}
      {edit === "when" && (
        <div className={styles.edit}>
          {(Object.keys(WHEN_LABEL) as ReadWhen[]).map((w) => (
            <button key={w} type="button" className={`${styles.choice} ${r.when === w ? styles.choiceOn : ""}`} onClick={() => change({ when: w })}>
              {WHEN_LABEL[w]}
            </button>
          ))}
        </div>
      )}
      {edit === "kind" && (
        <div className={styles.edit}>
          {(Object.keys(KIND_LABEL) as ReadKind[]).map((k) => (
            <button key={k} type="button" className={`${styles.choice} ${!r.food && r.kind === k ? styles.choiceOn : ""}`} onClick={() => change({ kind: k, food: false })}>
              {KIND_LABEL[k]}
            </button>
          ))}
          <button type="button" className={`${styles.choice} ${r.food ? styles.choiceOn : ""}`} onClick={() => change({ kind: "places", food: true })}>
            Places to eat and drink
          </button>
        </div>
      )}

      {note && !edit && <p className={styles.note}>{note}</p>}
    </section>
  );
}
