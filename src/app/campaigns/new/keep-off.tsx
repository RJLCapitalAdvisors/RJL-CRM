"use client";

import { useEffect, useRef, useState } from "react";
import { blastFirmPeopleAction, searchBlastPeopleAction } from "../actions";

export type KeptOff = { id: string; name: string; company: string | null };
type Found = { people: (KeptOff & { email: string })[]; firms: { id: string; name: string; people: number }[] };

/**
 * People who are not to receive this one blast (Jonathan, Dec 9, 2026: "a box for people that are not to receive the specific
 * blast"). Type a name, an email or a firm; click a person to keep them off, or "Everyone at" a firm to keep all its people off.
 * It applies to this blast only: nobody is unsubscribed or changed on their contact page.
 */
export function KeepOff({ value, onChange }: { value: KeptOff[]; onChange: (v: KeptOff[]) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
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
    setQ("");
  };
  const show = text.length >= 2 ? found : null;

  return (
    <div className="mt-3 border-t border-line pt-3">
      <label className="text-sm font-semibold" htmlFor="keepOff">
        Keep off this blast
      </label>
      <div className="mb-1.5 text-xs text-muted">People who should not get this one. They stay on your lists for every other blast.</div>
      <input id="keepOff" value={q} onChange={(e) => setQ(e.target.value)} className="input" placeholder="Type a name, an email or a firm" autoComplete="off" />
      {text.length >= 2 && (
        <div className="mt-1 max-h-64 overflow-y-auto rounded-md border border-line bg-paper text-sm">
          {show?.firms.map((f) => (
            <button key={`f${f.id}`} type="button" onClick={() => addFirm(f.id)} className="block w-full border-b border-line px-2.5 py-1.5 text-left hover:bg-cream">
              <b>Everyone at {f.name}</b> <span className="text-xs text-muted">· {f.people} {f.people === 1 ? "person" : "people"}</span>
            </button>
          ))}
          {show?.people.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={has(p.id)}
              onClick={() => {
                add([p]);
                setQ("");
              }}
              className="block w-full border-b border-line px-2.5 py-1.5 text-left last:border-b-0 hover:bg-cream disabled:opacity-50"
            >
              {p.name} {has(p.id) && <span className="text-xs text-muted">· already kept off</span>}
              <div className="truncate text-xs text-muted">
                {p.company ? `${p.company} · ` : ""}
                {p.email}
              </div>
            </button>
          ))}
          {show && !show.people.length && !show.firms.length && <div className="px-2.5 py-2 text-xs text-muted">Nobody with an email matches that.</div>}
          {!show && <div className="px-2.5 py-2 text-xs text-muted">{busy ? "Looking…" : ""}</div>}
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
