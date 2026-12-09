"use client";

import { useEffect, useRef, useState } from "react";
import { blastFirmPeopleAction, searchBlastPeopleAction } from "../actions";

export type KeptOff = { id: string; name: string; company: string | null };
type Found = { people: (KeptOff & { email: string })[]; firms: { id: string; name: string; people: number }[] };

/**
 * People who are not to receive this one blast (Jonathan, Dec 9, 2026: "a box for people that are not to receive the specific
 * blast"). Type a name, an email or a firm; tick a person to keep them off, or "Everyone at" a firm to keep all its people off.
 * The list stays open so several people can be ticked for one search ("check off multiple contacts ... without collapsing the
 * dropdown"); Done, Escape or clearing the box closes it. What starts with the words typed comes first (src/lib/search-rank.ts).
 * It applies to this blast only: nobody is unsubscribed or changed on their contact page.
 */
export function KeepOff({ value, onChange }: { value: KeptOff[]; onChange: (v: KeptOff[]) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [firmsDone, setFirmsDone] = useState<string[]>([]);
  const latest = useRef(0);
  const text = q.trim();

  useEffect(() => {
    if (text.length < 2) return;
    const mine = ++latest.current;
    const t = setTimeout(() => {
      setBusy(true);
      searchBlastPeopleAction(text)
        .then((r) => {
          if (latest.current === mine) setFound(r);
        })
        .finally(() => {
          if (latest.current === mine) setBusy(false);
        });
    }, 250);
    return () => clearTimeout(t);
  }, [text]);

  const has = (id: string) => value.some((v) => v.id === id);
  const add = (people: KeptOff[]) => {
    const fresh = people.filter((p) => !has(p.id)).map((p) => ({ id: p.id, name: p.name, company: p.company }));
    if (fresh.length) onChange([...value, ...fresh]);
  };
  const addFirm = async (id: string) => {
    setBusy(true);
    const people = await blastFirmPeopleAction(id).catch(() => []);
    setBusy(false);
    add(people);
    setFirmsDone((d) => [...d, id]);
  };
  const toggle = (p: KeptOff) => (has(p.id) ? onChange(value.filter((v) => v.id !== p.id)) : add([p]));
  const show = text.length >= 2 ? found : null;

  return (
    <div className="mt-3 border-t border-line pt-3">
      <label className="text-sm font-semibold" htmlFor="keepOff">
        Keep off this blast
      </label>
      <div className="mb-1.5 text-xs text-muted">People who should not get this one. They stay on your lists for every other blast.</div>
      <input
        id="keepOff"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setQ("");
        }}
        className="input"
        placeholder="Type a name, an email or a firm"
        autoComplete="off"
      />
      {text.length >= 2 && (
        <div className="mt-1 rounded-md border border-line bg-paper text-sm">
          <div className="flex items-center justify-between border-b border-line bg-cream px-2.5 py-1 text-xs text-muted">
            <span>Tick everyone to keep off. The list stays open.</span>
            <button type="button" onClick={() => setQ("")} className="font-semibold text-ink hover:underline">
              Done
            </button>
          </div>
          <div className="max-h-64 overflow-y-auto" data-keepoff-list>
          {show?.firms.map((f) => (
            <button key={`f${f.id}`} type="button" onClick={() => addFirm(f.id)} disabled={firmsDone.includes(f.id)} className="block w-full border-b border-line px-2.5 py-1.5 text-left hover:bg-cream disabled:opacity-60">
              <b>Everyone at {f.name}</b> <span className="text-xs text-muted">· {firmsDone.includes(f.id) ? "all kept off" : `${f.people} ${f.people === 1 ? "person" : "people"}`}</span>
            </button>
          ))}
          {show?.people.map((p) => (
            <label key={p.id} className={`flex cursor-pointer items-start gap-2 border-b border-line px-2.5 py-1.5 last:border-b-0 hover:bg-cream ${has(p.id) ? "bg-sky/30" : ""}`}>
              <input type="checkbox" className="mt-1 accent-ink" checked={has(p.id)} onChange={() => toggle(p)} />
              <span className="min-w-0">
                {p.name}
                <span className="block truncate text-xs text-muted">
                  {p.company ? `${p.company} · ` : ""}
                  {p.email}
                </span>
              </span>
            </label>
          ))}
          {show && !show.people.length && !show.firms.length && <div className="px-2.5 py-2 text-xs text-muted">Nobody with an email matches that.</div>}
          {!show && <div className="px-2.5 py-2 text-xs text-muted">{busy ? "Looking…" : ""}</div>}
          </div>
        </div>
      )}
      {value.length > 0 && (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between text-xs text-muted">
            <span>
              {value.length} kept off
            </span>
            <button type="button" onClick={() => onChange([])} className="hover:text-ink hover:underline">
              Clear all
            </button>
          </div>
          <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
            {value.map((v) => (
              <span key={v.id} className="chip bg-cream text-xs" title={v.company ?? undefined}>
                {v.name}
                {v.company && <span className="text-muted"> · {v.company}</span>}
                <button type="button" onClick={() => onChange(value.filter((x) => x.id !== v.id))} className="ml-1 text-muted hover:text-red-700" aria-label={`Put ${v.name} back on this blast`} title="Put back on this blast">
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
