"use client";

import { useRef, useState, useTransition } from "react";
import { previewCopyAction, sendTestCopyAction } from "@/app/campaigns/actions";
import { type Design, designFromHtml, readDesign, renderDesign, stripDesign } from "@/lib/blast-design";
import { BlastDesigner } from "@/components/blast-designer";

export type BlastCopy = { subject: string; bodyHtml: string };

const PREHEADER_RE = /<div style="display:none[^"]*">([\s\S]*?)<\/div>/i;
export const readPreheader = (html: string) => html.match(PREHEADER_RE)?.[1]?.replace(/<[^>]+>/g, "").trim() ?? "";
export const writePreheader = (html: string, text: string) => {
  const div = `<div style="display:none;font-size:1px;color:#f6f9fc;line-height:1px;max-height:0;overflow:hidden">${text}</div>`;
  return PREHEADER_RE.test(html) ? html.replace(PREHEADER_RE, div) : `${div}\n${html}`;
};

const frame = (html: string, editable: boolean) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>html,body{margin:0;padding:0;background:#f6f9fc}body{font-family:Helvetica,Arial,sans-serif;color:#1a2321}${editable ? "body:focus{outline:none}[contenteditable] a{cursor:text}" : ""}</style></head><body${editable ? ' contenteditable="true" spellcheck="true"' : ""}>${html}</body></html>`;

/**
 * The email, the way HubSpot shows it: who it goes to, from, subject line, preview text, then the email itself. An email made
 * in the designer (src/components/blast-designer.tsx; Dec 8, 2026) opens there: modules dragged in, words typed in place,
 * pictures uploaded. One written as HTML before that still opens the old way (edit in place, HTML) with a button that brings
 * its words into the designer. "As the reader sees it" shows the merged result on a desktop or a phone; a test goes to you.
 */
export function BlastEditor({ copy, onChange, onSave, sendTo, from, me, templateKey, designer = true }: { copy: BlastCopy; onChange: (c: BlastCopy) => void; onSave?: (c: BlastCopy) => Promise<void>; sendTo: React.ReactNode; from: string; me: string | null; templateKey?: string; /** false on RJL Israel: its blasts send through il-blasts.ts, which does not read designs, and the designer's banner and footer are Capital Advisors' */ designer?: boolean }) {
  const [design, setDesignState] = useState<Design | null>(() => readDesign(copy.bodyHtml));
  const [mode, setMode] = useState<"design" | "edit" | "reader" | "html">(() => (readDesign(copy.bodyHtml) ? "design" : "edit"));
  const [phone, setPhone] = useState(false);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [saving, startSave] = useTransition();
  const iframe = useRef<HTMLIFrameElement>(null);
  // the editable frame is only re-created when the template changes or we come back from another mode,
  // so typing inside it never loses the cursor
  const [frameKey, setFrameKey] = useState(0);
  // another template was picked: its email replaces this one, in the designer when it was made there
  const [seenKey, setSeenKey] = useState(templateKey);
  if (seenKey !== templateKey) {
    setSeenKey(templateKey);
    setFrameKey((k) => k + 1);
    const d = readDesign(copy.bodyHtml);
    setDesignState(d);
    setMode(d ? "design" : "edit");
  }

  const setBody = (bodyHtml: string) => onChange({ ...copy, bodyHtml });
  const setDesign = (d: Design) => {
    setDesignState(d);
    setBody(renderDesign(d));
  };
  const preheader = design ? design.preheader : readPreheader(copy.bodyHtml);
  const setPreheader = (text: string) => (design ? setDesign({ ...design, preheader: text }) : setBody(writePreheader(copy.bodyHtml, text)));

  const wire = () => {
    const doc = iframe.current?.contentDocument;
    if (!doc) return;
    const body = doc.body;
    body.addEventListener("input", () => setBody(body.innerHTML));
    body.addEventListener("blur", () => setBody(body.innerHTML));
  };

  const showReader = () =>
    start(async () => {
      setPreview(await previewCopyAction(copy));
      setMode("reader");
    });
  const test = () =>
    start(async () => {
      const r = await sendTestCopyAction(copy);
      setNote(r);
    });
  const save = () => onSave && startSave(async () => {
    await onSave(copy);
    setNote("Saved.");
  });
  const openInDesigner = () => {
    if (!window.confirm("Open this email in the designer? Its words are kept and become a Text module you can build around; the old layout is replaced.")) return;
    setDesign(designFromHtml(copy.bodyHtml));
    setMode("design");
  };
  const leaveDesigner = () => {
    if (!window.confirm("Edit the HTML by hand? The email stays as it looks now, but it leaves the designer: modules can no longer be dragged or restyled.")) return;
    setDesignState(null);
    setBody(stripDesign(copy.bodyHtml));
    setMode("html");
  };

  const tab = (on: boolean) => `rounded-md px-3 py-1.5 ${on ? "bg-ink text-white" : "hover:bg-cream"}`;
  return (
    <div className="card">
      <div className="space-y-2 border-b border-line px-5 py-4 text-sm">
        <div className="flex gap-2">
          <span className="w-24 shrink-0 font-semibold">Send to:</span>
          <span className="min-w-0">{sendTo}</span>
        </div>
        <div className="flex gap-2">
          <span className="w-24 shrink-0 font-semibold">From:</span>
          <span>{from}</span>
        </div>
        <div className="flex items-center gap-2">
          <label className="w-24 shrink-0 font-semibold" htmlFor="blastSubject">
            Subject line:
          </label>
          <input id="blastSubject" value={copy.subject} onChange={(e) => onChange({ ...copy, subject: e.target.value })} className="input" />
        </div>
        <div className="flex items-center gap-2">
          <label className="w-24 shrink-0 font-semibold" htmlFor="blastPreview">
            Preview text:
          </label>
          <input id="blastPreview" value={preheader} onChange={(e) => setPreheader(e.target.value)} className="input" placeholder="The line the inbox shows under the subject" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-cream-50 px-5 py-2 text-xs">
        {design ? (
          <button type="button" onClick={() => setMode("design")} className={tab(mode === "design")}>
            Design
          </button>
        ) : (
          <button type="button" onClick={() => { setMode("edit"); setFrameKey((k) => k + 1); }} className={tab(mode === "edit")}>
            Edit in place
          </button>
        )}
        <button type="button" onClick={showReader} className={tab(mode === "reader")}>
          {busy && mode !== "reader" ? "Rendering…" : "As the reader sees it"}
        </button>
        <button type="button" onClick={() => setMode("html")} className={tab(mode === "html")}>
          HTML
        </button>
        {mode === "reader" && (
          <span className="flex overflow-hidden rounded-md border border-line">
            <button type="button" onClick={() => setPhone(false)} className={`px-2 py-1 ${!phone ? "bg-ink text-white" : "bg-paper hover:bg-cream"}`}>Desktop</button>
            <button type="button" onClick={() => setPhone(true)} className={`px-2 py-1 ${phone ? "bg-ink text-white" : "bg-paper hover:bg-cream"}`}>Phone</button>
          </span>
        )}
        {!design && designer && (
          <button type="button" onClick={openInDesigner} className="rounded-md border border-ink px-3 py-1.5 font-semibold hover:bg-cream" title="Build this email from modules (banner, text, button, divider) instead of HTML">
            Open in the designer
          </button>
        )}
        <span className="text-muted">
          {mode === "design" ? "Drag modules in, click a part to change it, type in the email. Enter starts a new paragraph; Shift+Enter a new line." : mode === "edit" ? "Click into the email and type. Merge fields like {{contact.firstName|there}} fill in per person." : mode === "reader" ? `Merged for ${me ?? "you"} as a sample reader.` : design ? "The HTML the designer makes for this email." : "The raw HTML of the email."}
        </span>
        <span className="ml-auto flex items-center gap-2">
          {note && <span className="text-muted">{note}</span>}
          {onSave && (
            <button type="button" className="btn-secondary px-3 py-1.5 text-xs" disabled={saving} onClick={save}>
              {saving ? "Saving…" : "Save copy"}
            </button>
          )}
          {me && (
            <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={test}>
              Send a test to {me}
            </button>
          )}
        </span>
      </div>

      <div className="bg-[#f6f9fc] p-4">
        {mode === "design" && design && <BlastDesigner design={design} onChange={setDesign} />}
        {mode === "edit" && <iframe key={frameKey} ref={iframe} title="Email" srcDoc={frame(copy.bodyHtml, true)} onLoad={wire} className="h-[75vh] w-full rounded-md border border-line bg-white" />}
        {mode === "reader" && preview && <iframe title="Email as the reader sees it" srcDoc={frame(preview.html, false)} className="mx-auto block h-[75vh] rounded-md border border-line bg-white" style={{ width: phone ? 390 : "100%" }} />}
        {mode === "reader" && !preview && <div className="py-10 text-center text-sm text-muted">Rendering…</div>}
        {mode === "html" && design && (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
              <span>This email is made in the designer, so its HTML is written for you. Change the email under Design.</span>
              <button type="button" className="text-sky-800 hover:underline" onClick={leaveDesigner}>
                Edit the HTML by hand instead
              </button>
            </div>
            <textarea value={stripDesign(copy.bodyHtml)} readOnly rows={30} className="input h-[70vh] bg-cream-50 font-mono text-[12px]" spellCheck={false} />
          </>
        )}
        {mode === "html" && !design && <textarea value={copy.bodyHtml} onChange={(e) => setBody(e.target.value)} rows={30} className="input h-[75vh] font-mono text-[12px]" spellCheck={false} />}
      </div>
    </div>
  );
}
