"use client";

import { useEffect, useRef, useState } from "react";
import { BlastEditor, type BlastCopy } from "@/components/blast-editor";
import { saveTemplateInline } from "../actions";

/**
 * A blast template on its own page: its name, then the same email maker as a blast (the designer, the reader's view, a test to
 * yourself). It saves itself a moment after every change. Until Dec 8, 2026 this page showed a blast template in the deal-email
 * box, which keeps words only, and saving there took a designed email's layout away.
 */
export function BlastTemplateEditor({ t, me, from }: { t: { id: string; name: string; subject: string; bodyHtml: string }; me: string | null; from: string }) {
  const [name, setName] = useState(t.name);
  const [copy, setCopy] = useState<BlastCopy>({ subject: t.subject, bodyHtml: t.bodyHtml });
  const [state, setState] = useState<"saved" | "saving" | "unsaved" | "error">("saved");
  // what is on file; nothing is saved until something differs from it (opening the page never writes)
  const onFile = useRef(JSON.stringify([t.name, t.subject, t.bodyHtml]));
  useEffect(() => {
    const now = JSON.stringify([name, copy.subject, copy.bodyHtml]);
    if (now === onFile.current) return;
    const h = setTimeout(() => {
      setState("saving");
      saveTemplateInline(t.id, { name, subject: copy.subject, bodyHtml: copy.bodyHtml })
        .then(() => {
          onFile.current = now;
          setState("saved");
        })
        .catch(() => setState("error"));
    }, 900);
    return () => clearTimeout(h);
  }, [name, copy, t.id]);
  const changed = (set: () => void) => {
    setState("unsaved");
    set();
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <label className="text-sm font-semibold" htmlFor="tplName">
          Template name
        </label>
        <input id="tplName" value={name} onChange={(e) => changed(() => setName(e.target.value))} className="input max-w-md" />
        <span className={`text-xs ${state === "error" ? "text-red-700" : "text-muted"}`}>{state === "saved" ? "Saved" : state === "saving" ? "Saving…" : state === "unsaved" ? "Not saved yet" : "Could not save; change something to try again"}</span>
      </div>
      <BlastEditor copy={copy} onChange={(c) => changed(() => setCopy(c))} me={me} from={from} sendTo={<span className="text-muted">picked when you start a blast with this template</span>} />
    </div>
  );
}
