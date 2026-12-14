"use client";

import { useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { REACH_PART_BYTES, reachFileParts, reachFileProblem } from "@/lib/reach-files";

export type AddedFile = { key: string; name: string; size: number; url?: string | null; removeId?: string };

/**
 * "Add a file" on a reach out's Send page (Jonathan, Dec 14, 2026: "attach a new or specific pdf, in addition to the
 * brochure"). The file goes up in parts, is kept for this reach out only, and comes back ticked in the list above the
 * button; the brochure is untouched. `have` is the names already in that list, so a second copy is refused before it uploads.
 */
export function ReachFileAdd({ dealId, have, onAdded }: { dealId: string; have: string[]; onAdded: (f: AddedFile) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    const problem = reachFileProblem(file.name, file.size, have);
    if (problem) return setError(problem);
    const parts = reachFileParts(file.size);
    try {
      for (let i = 0; i < parts; i++) {
        setBusy(`Adding ${file.name}${parts > 1 ? `: ${Math.round((i / parts) * 100)}%` : "…"}`);
        const chunk = file.slice(i * REACH_PART_BYTES, Math.min((i + 1) * REACH_PART_BYTES, file.size));
        const qs = new URLSearchParams({ deal: dealId, part: String(i), parts: String(parts), name: file.name, size: String(file.size), type: file.type || "application/pdf" });
        const res = await fetch(`/api/outreach/files?${qs}`, { method: "POST", body: chunk, headers: { "Content-Type": "application/octet-stream" } });
        const j = (await res.json().catch(() => ({ ok: false, error: `the upload failed (${res.status})` }))) as { ok: boolean; error?: string; done?: boolean; file?: AddedFile };
        if (!j.ok) throw new Error(j.error ?? "the upload failed");
        if (j.done && j.file) onAdded(j.file);
      }
      setBusy(null);
    } catch (e) {
      setBusy(null);
      setError(String(e instanceof Error ? e.message : e));
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={input} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
      <button type="button" className="btn-secondary flex items-center gap-1.5 px-2.5 py-1 text-xs" disabled={Boolean(busy)} onClick={() => input.current?.click()} title="A PDF (or a Word, Excel or PowerPoint file) up to 20 MB. It goes on this reach out's emails beside the brochure, and on no other reach out.">
        <Paperclip className="h-3.5 w-3.5" />
        Add a file to this reach out
      </button>
      {busy && <span className="text-xs text-muted">{busy}</span>}
      {error && <span className="text-xs text-red-700">{error}</span>}
      {!busy && !error && <span className="text-xs text-muted">Goes on these emails with the brochure. Untick it to leave it off, or remove it with the x.</span>}
    </div>
  );
}
