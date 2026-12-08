"use client";

import { useEffect, useRef, useState } from "react";
import { type Align, type Block, type BlockType, type Design, type Pad, FONTS, SWATCHES, WIDTH, blockRow, duplicateBlock, insertAt, moveBlock, newBlock, padOf, patchBlock, removeBlock, textCss } from "@/lib/blast-design";

/**
 * The email blast designer (Jonathan, Dec 8, 2026: "I want it to work more like my HubSpot emailer"). The email is a stack of
 * modules: drag one in from the left (or click it), click a part of the email to change it, drag a part up or down by its
 * handle. Words are typed straight into the email; pictures are uploaded and hosted by the CRM. Everything it makes is the
 * data in src/lib/blast-design.ts, and what the canvas shows is the very HTML that is sent.
 */

const MODULES: { type: BlockType; label: string; hint: string; glyph: string }[] = [
  { type: "text", label: "Text", hint: "Headings, paragraphs, lists, links", glyph: "A≡" },
  { type: "image", label: "Image", hint: "A picture, a logo, a banner", glyph: "▣" },
  { type: "button", label: "Button", hint: "A link drawn as a button", glyph: "▭" },
  { type: "divider", label: "Divider", hint: "A line across the email", glyph: "—" },
  { type: "spacer", label: "Spacer", hint: "Empty room between parts", glyph: "↕" },
  { type: "html", label: "HTML", hint: "Your own HTML, as it is", glyph: "</>" },
];
const FIELDS: { label: string; token: string }[] = [
  { label: "First name", token: "{{contact.firstName|there}}" },
  { label: "Their company", token: "{{company.name}}" },
  { label: "Your name", token: "{{sender.name}}" },
];
const SIZES = [11, 12, 14, 15, 18, 21, 24, 28, 34];

type Drag = { kind: "new"; type: BlockType } | { kind: "move"; id: string };

export function BlastDesigner({ design, onChange }: { design: Design; onChange: (d: Design) => void }) {
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<"add" | "edit" | "design">("add");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const past = useRef<Design[]>([]);
  const future = useRef<Design[]>([]);
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const [steps, setSteps] = useState({ undo: 0, redo: 0 }); // how many steps each way, for the two buttons
  const count = () => setSteps({ undo: past.current.length, redo: future.current.length });
  const range = useRef<Range | null>(null);
  // on a narrow window the email is shown smaller rather than cut off: the whole 600 pixel column always fits its frame
  const canvas = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const fit = () => setZoom(Math.max(0.5, Math.min(1, (el.clientWidth - 36) / WIDTH)));
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, []);

  /** Every change goes through here so it can be undone; a run of typing or of dragging one slider is one step. */
  const commit = (next: Design, key?: string) => {
    const now = Date.now(); // eslint-disable-line react-hooks/purity -- only ever called from an event handler, never while rendering
    if (!(key && lastKey.current?.key === key && now - lastKey.current.at < 1500)) {
      past.current = [...past.current.slice(-59), design];
      future.current = [];
    }
    lastKey.current = key ? { key, at: now } : null;
    onChange(next);
    count();
  };
  const undo = () => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(design);
    lastKey.current = null;
    onChange(prev);
    count();
  };
  const redo = () => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(design);
    lastKey.current = null;
    onChange(next);
    count();
  };

  const block = design.blocks.find((b) => b.id === sel) ?? null;
  const patch = (p: Partial<Block>, key?: string) => block && commit(patchBlock(design, block.id, p), key ? `${block.id}:${key}` : undefined);
  const select = (id: string | null) => {
    setSel(id);
    setTab(id ? "edit" : "add");
  };
  const footerLast = () => { const l = design.blocks[design.blocks.length - 1]; return Boolean(l && "html" in l && l.html.includes("{{unsubscribeUrl}}")); };
  const add = (type: BlockType, index?: number) => {
    const b = newBlock(type);
    const at = index ?? (sel ? design.blocks.findIndex((x) => x.id === sel) + 1 : design.blocks.length - (footerLast() ? 1 : 0));
    commit(insertAt(design, b, Math.max(0, at)));
    select(b.id);
  };
  const drop = (index: number) => {
    if (drag?.kind === "new") add(drag.type, index);
    else if (drag?.kind === "move") commit(moveBlock(design, drag.id, index));
    setDrag(null);
    setOver(null);
  };

  // the words being typed keep their place while a toolbar control (a list, a colour) takes the focus
  useEffect(() => {
    const onSel = () => {
      const s = document.getSelection();
      if (!s || !s.rangeCount) return;
      const r = s.getRangeAt(0);
      const host = r.commonAncestorContainer instanceof Element ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
      if (host?.closest("[data-bd-text]")) range.current = r.cloneRange();
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);
  const editable = () => (sel ? (document.querySelector(`[data-bd-text="${sel}"]`) as HTMLElement | null) : null);
  /** Run a formatting command on the words selected in the open Text module. */
  const exec = (cmd: string, value?: string, css = true) => {
    const el = editable();
    if (!el) return;
    el.focus();
    const r = range.current;
    if (r && el.contains(r.commonAncestorContainer)) {
      const s = document.getSelection();
      s?.removeAllRanges();
      s?.addRange(r);
    }
    document.execCommand("styleWithCSS", false, css ? "true" : "false");
    document.execCommand(cmd, false, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const setSize = (px: number) => {
    const el = editable();
    if (!el) return;
    exec("fontSize", "7", false); // marks the selection; the marks become real sizes below
    el.querySelectorAll("font[size='7']").forEach((f) => {
      const span = document.createElement("span");
      span.style.fontSize = `${px}px`;
      span.innerHTML = f.innerHTML;
      f.replaceWith(span);
    });
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const link = () => {
    const url = window.prompt("Where should the link go? (a web address, or mailto:someone@firm.com)", "https://");
    if (url && url.trim() && url.trim() !== "https://") exec("createLink", url.trim());
  };

  const tb = "rounded px-2 py-1 text-xs hover:bg-cream disabled:opacity-40";
  const keep = (e: React.MouseEvent) => e.preventDefault(); // a toolbar button must not take the selection away

  return (
    <div className="grid gap-3 lg:grid-cols-[260px_1fr]">
      <style>{`${textCss(design, ".bdx")}\n.bdx:focus{outline:none}.bdx b,.bdx strong{font-weight:bold}.bdx a{cursor:text}`}</style>

      {/* the panel: modules to add, the selected part's settings, the email's own colours */}
      <div className="h-[78vh] overflow-y-auto rounded-md border border-line bg-paper text-sm">
        <div className="sticky top-0 z-10 flex border-b border-line bg-paper text-xs font-semibold">
          {(["add", "edit", "design"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={`flex-1 px-3 py-2.5 ${tab === t ? "border-b-2 border-ink" : "text-muted hover:bg-cream"}`}>
              {t === "add" ? "Add" : t === "edit" ? "Edit" : "Design"}
            </button>
          ))}
        </div>
        {tab === "add" && (
          <div className="p-3">
            <div className="mb-2 text-xs text-muted">Drag a module onto the email, or click it to add it{sel ? " under the selected part" : ""}.</div>
            <div className="grid grid-cols-2 gap-2">
              {MODULES.map((m) => (
                <button
                  key={m.type}
                  type="button"
                  draggable
                  onDragStart={(e) => { e.dataTransfer.setData("text/plain", m.type); e.dataTransfer.effectAllowed = "copy"; setDrag({ kind: "new", type: m.type }); }}
                  onDragEnd={() => { setDrag(null); setOver(null); }}
                  onClick={() => add(m.type)}
                  title={m.hint}
                  className="flex cursor-grab flex-col items-center gap-1 rounded-md border border-line bg-paper px-2 py-3 hover:border-ink hover:bg-cream active:cursor-grabbing"
                >
                  <span className="text-base leading-none text-ink">{m.glyph}</span>
                  <span className="text-xs font-medium">{m.label}</span>
                </button>
              ))}
            </div>
            <div className="mt-4 text-xs leading-relaxed text-muted">Click any part of the email to change it. Type words straight into it. Drag a part by its handle (⋮⋮) to move it.</div>
          </div>
        )}
        {tab === "edit" && !block && <div className="p-4 text-xs text-muted">Click a part of the email to see its settings here.</div>}
        {tab === "edit" && block && <BlockPanel key={block.id} block={block} patch={patch} />}
        {tab === "design" && (
          <div className="space-y-4 p-3">
            <Color label="Page background" hint="around the email" value={design.pageBg} onChange={(v) => commit({ ...design, pageBg: v }, "pageBg")} />
            <Color label="Email background" value={design.contentBg} onChange={(v) => commit({ ...design, contentBg: v }, "contentBg")} />
            <Color label="Words" value={design.text} onChange={(v) => commit({ ...design, text: v }, "text")} />
            <Color label="Links" value={design.link} onChange={(v) => commit({ ...design, link: v }, "link")} />
            <div>
              <div className="label">Font</div>
              <select className="input" value={design.font} onChange={(e) => commit({ ...design, font: e.target.value })}>
                {FONTS.map((f) => (
                  <option key={f.css} value={f.css}>
                    {f.label}
                  </option>
                ))}
              </select>
              <div className="mt-1 text-xs text-muted">Mail clients only show fonts the reader already has, so these are the safe ones.</div>
            </div>
          </div>
        )}
      </div>

      {/* the email */}
      <div className="min-w-0">
        <div className="mb-2 flex min-h-9 flex-wrap items-center gap-0.5 rounded-md border border-line bg-paper px-2 py-1 text-ink">
          <button type="button" className={tb} disabled={!steps.undo} onClick={undo} title="Undo">↶</button>
          <button type="button" className={tb} disabled={!steps.redo} onClick={redo} title="Redo">↷</button>
          <span className="mx-1 h-4 w-px bg-line" />
          {block?.type === "text" ? (
            <>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("formatBlock", "h1")} title="Heading">Heading</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("formatBlock", "h2")} title="Subheading">Subheading</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("formatBlock", "h3")} title="A small spaced label, like CHECK SIZE">Label</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("formatBlock", "p")} title="Paragraph">Paragraph</button>
              <span className="mx-1 h-4 w-px bg-line" />
              <button type="button" className={`${tb} font-bold`} onMouseDown={keep} onClick={() => exec("bold")} title="Bold">B</button>
              <button type="button" className={`${tb} italic`} onMouseDown={keep} onClick={() => exec("italic")} title="Italic">I</button>
              <button type="button" className={`${tb} underline`} onMouseDown={keep} onClick={() => exec("underline")} title="Underline">U</button>
              <select className="rounded border border-line bg-paper px-1 py-0.5 text-xs" value="" onChange={(e) => e.target.value && setSize(Number(e.target.value))} title="Size of the selected words">
                <option value="">Size</option>
                {SIZES.map((s) => (
                  <option key={s} value={s}>{s}px</option>
                ))}
              </select>
              <label className={`${tb} flex cursor-pointer items-center gap-1`} title="Colour of the selected words">
                Colour
                <input type="color" className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0" onChange={(e) => exec("foreColor", e.target.value)} />
              </label>
              <span className="mx-1 h-4 w-px bg-line" />
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("justifyLeft")} title="Left">⇤</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("justifyCenter")} title="Centre">↔</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("justifyRight")} title="Right">⇥</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("insertUnorderedList")} title="Bullets">• List</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("insertOrderedList")} title="Numbered list">1. List</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={link} title="Make the selected words a link">Link</button>
              <button type="button" className={tb} onMouseDown={keep} onClick={() => exec("unlink")} title="Take the link off">Unlink</button>
              <select className="rounded border border-line bg-paper px-1 py-0.5 text-xs" value="" onChange={(e) => e.target.value && exec("insertText", e.target.value)} title="Filled in per person when the blast goes out">
                <option value="">Insert a field</option>
                {FIELDS.map((f) => (
                  <option key={f.token} value={f.token}>{f.label}</option>
                ))}
              </select>
            </>
          ) : (
            <span className="px-1 text-xs text-muted">{block ? "Settings for this part are on the left." : "Click into the words to type; the formatting buttons appear here."}</span>
          )}
        </div>

        <div
          ref={canvas}
          className="h-[72vh] overflow-auto rounded-md border border-line"
          style={{ background: design.pageBg }}
          onClick={(e) => e.target === e.currentTarget && select(null)}
          onDragOver={(e) => { if (drag) { e.preventDefault(); if (over == null) setOver(design.blocks.length); } }}
          onDrop={(e) => { e.preventDefault(); if (drag) drop(over ?? design.blocks.length); }}
        >
          <div className="mx-auto my-6" style={{ width: WIDTH, zoom, background: design.contentBg, fontFamily: design.font, color: design.text }}>
            {design.blocks.length === 0 && <div className="border border-dashed border-ink/40 px-6 py-16 text-center text-sm text-muted">Drag a module here to start the email.</div>}
            {design.blocks.map((b, i) => (
              <div
                key={b.id}
                className={`group relative ${sel === b.id ? "outline outline-2 -outline-offset-2 outline-sky-600" : "hover:outline hover:outline-1 hover:-outline-offset-1 hover:outline-sky-400"}`}
                onClick={(e) => { e.stopPropagation(); if ((e.target as HTMLElement).closest("a") && b.type !== "text") e.preventDefault(); if (sel !== b.id) select(b.id); }}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  const at = e.clientY < r.top + r.height / 2 ? i : i + 1;
                  if (at !== over) setOver(at);
                }}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (drag) drop(over ?? i); }}
              >
                {drag && over === i && <div className="pointer-events-none absolute inset-x-0 -top-0.5 z-20 h-1 bg-sky-600" />}
                {drag && over === design.blocks.length && i === design.blocks.length - 1 && <div className="pointer-events-none absolute inset-x-0 -bottom-0.5 z-20 h-1 bg-sky-600" />}
                {sel === b.id && (
                  <div className="absolute -top-3 right-2 z-30 flex items-center overflow-hidden rounded bg-ink text-xs text-white shadow">
                    <span
                      draggable
                      onDragStart={(e) => { e.dataTransfer.setData("text/plain", b.id); e.dataTransfer.effectAllowed = "move"; const host = e.currentTarget.closest(".group"); if (host) e.dataTransfer.setDragImage(host, 30, 12); setDrag({ kind: "move", id: b.id }); }}
                      onDragEnd={() => { setDrag(null); setOver(null); }}
                      className="cursor-grab px-2 py-1 hover:bg-white/15 active:cursor-grabbing"
                      title="Drag to move this part"
                    >
                      ⋮⋮
                    </span>
                    <button type="button" className="px-2 py-1 hover:bg-white/15 disabled:opacity-40" disabled={i === 0} onClick={(e) => { e.stopPropagation(); commit(moveBlock(design, b.id, i - 1)); }} title="Move up">↑</button>
                    <button type="button" className="px-2 py-1 hover:bg-white/15 disabled:opacity-40" disabled={i === design.blocks.length - 1} onClick={(e) => { e.stopPropagation(); commit(moveBlock(design, b.id, i + 2)); }} title="Move down">↓</button>
                    <button type="button" className="px-2 py-1 hover:bg-white/15" onClick={(e) => { e.stopPropagation(); commit(duplicateBlock(design, b.id)); }} title="Duplicate">⧉</button>
                    <button type="button" className="px-2 py-1 hover:bg-red-600" onClick={(e) => { e.stopPropagation(); commit(removeBlock(design, b.id)); select(null); }} title="Delete this part">✕</button>
                  </div>
                )}
                {b.type === "text" ? (
                  <div style={{ padding: `${padOf(b).t}px ${padOf(b).x}px ${padOf(b).b}px`, background: b.bg || undefined, fontSize: 15, lineHeight: 1.55 }}>
                    <TextEditable id={b.id} html={b.html} onChange={(html) => commit(patchBlock(design, b.id, { html }), `${b.id}:html`)} onFocus={() => sel !== b.id && select(b.id)} />
                  </div>
                ) : (
                  <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "collapse" }}>
                    <tbody dangerouslySetInnerHTML={{ __html: blockRow(b, design) }} />
                  </table>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Words typed straight into the email. The box owns its text while the caret is in it, so typing never loses its place. */
function TextEditable({ id, html, onChange, onFocus }: { id: string; html: string; onChange: (html: string) => void; onFocus: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.innerHTML !== html && document.activeElement !== el) el.innerHTML = html;
  }, [html]);
  return (
    <div
      ref={ref}
      data-bd-text={id}
      className="bdx"
      contentEditable
      suppressContentEditableWarning
      spellCheck
      onFocus={() => { document.execCommand("defaultParagraphSeparator", false, "p"); onFocus(); }}
      onInput={() => ref.current && onChange(ref.current.innerHTML)}
      onPaste={(e) => {
        // words only: what Word and web pages bring along (fonts, spans, tables) does not survive a mail client anyway
        e.preventDefault();
        document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
      }}
    />
  );
}

// ---------- the settings of one part ----------

function BlockPanel({ block, patch }: { block: Block; patch: (p: Partial<Block>, key?: string) => void }) {
  const pad = padOf(block);
  const setPad = (p: Partial<Pad>) => patch({ pad: { ...pad, ...p } }, "pad");
  return (
    <div className="space-y-4 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted">{MODULES.find((m) => m.type === block.type)?.label}</div>
      {block.type === "text" && <div className="text-xs text-muted">Type in the email itself. Select words to make them a heading, bold, a link or a colour with the bar above the email.</div>}
      {block.type === "image" && <ImageFields block={block} patch={patch} maxWidth={WIDTH - 2 * pad.x} />}
      {block.type === "button" && (
        <>
          <Field label="Words on the button" value={block.label} onChange={(v) => patch({ label: v }, "label")} />
          <Field label="Where it goes" hint="a web address, or mailto:you@firm.com to start an email to you" value={block.href} onChange={(v) => patch({ href: v }, "href")} />
          <Color label="Button colour" value={block.color} onChange={(v) => patch({ color: v }, "color")} />
          <Color label="Words colour" value={block.textColor} onChange={(v) => patch({ textColor: v }, "textColor")} />
          <Num label="Rounded corners" value={block.radius} min={0} max={30} onChange={(v) => patch({ radius: v }, "radius")} />
          <AlignField value={block.align} onChange={(v) => patch({ align: v })} />
        </>
      )}
      {block.type === "divider" && (
        <>
          <Color label="Line colour" value={block.color} onChange={(v) => patch({ color: v }, "color")} />
          <Num label="Thickness" value={block.thickness} min={1} max={12} onChange={(v) => patch({ thickness: v }, "thickness")} />
        </>
      )}
      {block.type === "spacer" && <Num label="Height" value={block.height} min={4} max={160} onChange={(v) => patch({ height: v }, "height")} />}
      {block.type === "html" && (
        <div>
          <div className="label">HTML</div>
          <textarea className="input h-64 font-mono text-[11px]" spellCheck={false} value={block.html} onChange={(e) => patch({ html: e.target.value }, "html")} />
          <div className="mt-1 text-xs text-muted">Goes into the email exactly as written. Mail clients ignore scripts and most CSS that is not inline.</div>
        </div>
      )}
      <Color label="Background" hint="of this part; empty means the email's own" value={block.bg ?? ""} allowEmpty onChange={(v) => patch({ bg: v || undefined }, "bg")} />
      {block.type !== "spacer" && (
        <div>
          <div className="label">Room around it (pixels)</div>
          <div className="grid grid-cols-3 gap-2">
            <Num label="Above" small value={pad.t} min={0} max={120} onChange={(v) => setPad({ t: v })} />
            <Num label="Below" small value={pad.b} min={0} max={120} onChange={(v) => setPad({ b: v })} />
            <Num label="Sides" small value={pad.x} min={0} max={120} onChange={(v) => setPad({ x: v })} />
          </div>
        </div>
      )}
    </div>
  );
}

type Uploaded = { id: string; src: string; name: string; width: number | null; height: number | null };

/** Scale a picture to email size in the browser (1,200 pixels wide at most), then hand it to the CRM to host. */
async function uploadPicture(file: File): Promise<{ src: string; width: number | null } | { error: string }> {
  try {
    let blob: Blob = file;
    let type = file.type.toLowerCase();
    let width: number | null = null, height: number | null = null;
    if (type !== "image/gif") {
      const bmp = await createImageBitmap(file);
      width = bmp.width;
      height = bmp.height;
      const direct = (type === "image/png" || type === "image/jpeg") && bmp.width <= 1200 && file.size <= 1_500_000;
      if (!direct) {
        const scale = Math.min(1, 1200 / bmp.width);
        const c = document.createElement("canvas");
        c.width = Math.round(bmp.width * scale);
        c.height = Math.round(bmp.height * scale);
        c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
        type = type === "image/png" ? "image/png" : "image/jpeg"; // a PNG keeps its transparency; everything else becomes a JPG
        blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("could not read that picture"))), type, 0.88));
        width = c.width;
        height = c.height;
      }
    }
    const q = new URLSearchParams({ name: file.name, type, ...(width ? { width: String(width), height: String(height) } : {}) });
    const res = await fetch(`/api/email-image?${q}`, { method: "POST", body: blob });
    const j = (await res.json().catch(() => null)) as { ok?: boolean; src?: string; width?: number | null; error?: string } | null;
    if (!res.ok || !j?.ok || !j.src) return { error: j?.error ?? `The upload did not go through (${res.status}).` };
    return { src: j.src, width: j.width ?? width };
  } catch (e) {
    return { error: String(e instanceof Error ? e.message : e).slice(0, 160) };
  }
}

function ImageFields({ block, patch, maxWidth }: { block: Extract<Block, { type: "image" }>; patch: (p: Partial<Block>, key?: string) => void; maxWidth: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [library, setLibrary] = useState<Uploaded[] | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const take = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError(null);
    const r = await uploadPicture(f);
    setBusy(false);
    if ("error" in r) return setError(r.error);
    patch({ src: r.src, width: Math.min(maxWidth, r.width ?? maxWidth), alt: block.alt || f.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ") });
  };
  const openLibrary = async () => {
    setError(null);
    const res = await fetch("/api/email-image");
    const j = (await res.json().catch(() => null)) as { ok?: boolean; images?: Uploaded[]; error?: string } | null;
    if (!res.ok || !j?.ok) return setError(j?.error ?? "Could not list the pictures.");
    setLibrary(j.images ?? []);
  };
  return (
    <>
      <div
        className="rounded-md border border-dashed border-ink/40 p-3 text-center"
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void take(e.dataTransfer.files[0]); } }}
      >
        <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ""; }} />
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={() => file.current?.click()}>
          {busy ? "Uploading…" : block.src ? "Replace the picture" : "Upload a picture"}
        </button>
        <div className="mt-1 text-[11px] text-muted">or drop a file here. Large pictures are scaled to email size.</div>
        <button type="button" className="mt-1 text-[11px] text-sky-800 hover:underline" onClick={openLibrary}>
          Use one uploaded before
        </button>
      </div>
      {error && <div className="text-xs text-red-700">{error}</div>}
      {library && (
        <div className="grid grid-cols-3 gap-1.5">
          {library.length === 0 && <div className="col-span-3 text-xs text-muted">Nothing uploaded yet.</div>}
          <button type="button" className="rounded border border-line bg-[#bcd4ea] p-1 hover:border-ink" title="The firm's banner" onClick={() => patch({ src: "/email/logo-header.png", width: maxWidth, alt: "RJL Capital Advisors" })}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/email/logo-header.png" alt="The firm's banner" className="h-12 w-full object-contain" />
          </button>
          {library.map((im) => (
            <button key={im.id} type="button" className="rounded border border-line bg-cream-50 p-1 hover:border-ink" title={im.name} onClick={() => patch({ src: im.src, width: Math.min(maxWidth, im.width ?? maxWidth), alt: block.alt || im.name.replace(/\.[a-z0-9]+$/i, "") })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={im.src} alt={im.name} className="h-12 w-full object-contain" />
            </button>
          ))}
        </div>
      )}
      <Field label="Picture address" hint="filled in by an upload; or paste the address of a picture that is already online" value={block.src} onChange={(v) => patch({ src: v.trim() }, "src")} />
      <Field label="Described in words" hint="shown when a mail client hides pictures" value={block.alt} onChange={(v) => patch({ alt: v }, "alt")} />
      <Field label="Clicking it opens" hint="optional: a web address or mailto:" value={block.href ?? ""} onChange={(v) => patch({ href: v.trim() || undefined }, "href")} />
      <div>
        <div className="label">Width: {Math.min(block.width, maxWidth)}px</div>
        <input type="range" min={40} max={maxWidth} step={2} value={Math.min(block.width, maxWidth)} onChange={(e) => patch({ width: Number(e.target.value) }, "width")} className="w-full accent-ink" />
      </div>
      <AlignField value={block.align} onChange={(v) => patch({ align: v })} />
    </>
  );
}

function Field({ label, hint, value, onChange }: { label: string; hint?: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <div className="label">{label}</div>
      <input className="input" value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <div className="mt-0.5 text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

function Num({ label, value, min, max, small, onChange }: { label: string; value: number; min: number; max: number; small?: boolean; onChange: (v: number) => void }) {
  return (
    <div>
      <div className={small ? "text-[11px] text-muted" : "label"}>{label}</div>
      <input type="number" className="input py-1" min={min} max={max} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0))))} />
    </div>
  );
}

function AlignField({ value, onChange }: { value: Align; onChange: (v: Align) => void }) {
  return (
    <div>
      <div className="label">Position</div>
      <div className="flex overflow-hidden rounded-md border border-line text-xs">
        {(["left", "center", "right"] as const).map((a) => (
          <button key={a} type="button" onClick={() => onChange(a)} className={`flex-1 px-2 py-1.5 ${value === a ? "bg-ink text-white" : "bg-paper hover:bg-cream"}`}>
            {a === "left" ? "Left" : a === "center" ? "Centre" : "Right"}
          </button>
        ))}
      </div>
    </div>
  );
}

const HEX = /^#[0-9a-f]{6}$/i;
function Color({ label, hint, value, allowEmpty, onChange }: { label: string; hint?: string; value: string; allowEmpty?: boolean; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // what is being typed while it is not yet a whole colour
  const text = draft ?? value;
  return (
    <div>
      <div className="label">{label}</div>
      <div className="flex items-center gap-1.5">
        <input type="color" value={HEX.test(value) ? value : "#ffffff"} onChange={(e) => onChange(e.target.value)} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-line bg-paper p-0.5" />
        <input className="input py-1 font-mono text-xs" value={text} placeholder={allowEmpty ? "none" : "#000000"} onBlur={() => setDraft(null)} onChange={(e) => { const v = e.target.value.trim(); if (HEX.test(v) || (allowEmpty && !v)) { setDraft(null); onChange(v); } else setDraft(v); }} />
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {allowEmpty && (
          <button type="button" onClick={() => onChange("")} className="h-5 rounded border border-line bg-paper px-1.5 text-[10px] text-muted hover:border-ink" title="No background of its own">
            none
          </button>
        )}
        {SWATCHES.map((c) => (
          <button key={c} type="button" onClick={() => onChange(c)} title={c} className={`h-5 w-5 rounded border ${value.toLowerCase() === c ? "border-ink ring-1 ring-ink" : "border-line"} hover:border-ink`} style={{ background: c }} />
        ))}
      </div>
      {hint && <div className="mt-0.5 text-[11px] text-muted">{hint}</div>}
    </div>
  );
}
