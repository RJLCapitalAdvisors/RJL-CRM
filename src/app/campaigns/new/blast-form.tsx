"use client";

import { useEffect, useState, useTransition } from "react";
import { countSegmentAction, createBlastAction, updateBlastAction } from "../actions";
import { BlastEditor, type BlastCopy } from "@/components/blast-editor";
import { BLAST_AUDIENCES, NO_CLASS, type BlastAudience } from "@/lib/blast-audience";
import { KeepOff, type KeptOff } from "./keep-off";

type Template = { id: string; name: string; subject: string; bodyHtml: string };
/** A blast that has not gone out, opened from its send page to be changed: the form starts from it and saves over it. */
type Editing = { id: string; name: string; audience: BlastAudience; classes: string[]; keptOff: KeptOff[]; copy: BlastCopy; scheduledAt: string | null; followUpDays: number[] };

/**
 * New blast, the HubSpot way: the email is the main thing on the page, shown exactly as it will look and editable
 * in place, with a test send at hand. Who gets it, when, and the follow-up cadence sit in the narrow column.
 */
export function BlastForm({ templates, initialTemplateId, assetClasses, defaultFrom, me, editing }: { templates: Template[]; initialTemplateId?: string; assetClasses: string[]; defaultFrom: string; me: string | null; editing?: Editing }) {
  const first = templates.find((t) => t.id === initialTemplateId) ?? templates[0];
  const [audience, setAudience] = useState<BlastAudience>(editing?.audience ?? "Investor");
  const [classes, setClasses] = useState<string[]>(editing?.classes ?? []);
  const [keptOff, setKeptOff] = useState<KeptOff[]>(editing?.keptOff ?? []); // people not to receive this one blast (Dec 9, 2026)
  const [templateId, setTemplateId] = useState(first?.id ?? "");
  const [copy, setCopy] = useState<BlastCopy>(editing?.copy ?? { subject: first?.subject ?? "", bodyHtml: first?.bodyHtml ?? "" });
  const [name, setName] = useState(editing?.name ?? "");
  const [when, setWhen] = useState<"now" | "later">(editing && !editing.scheduledAt ? "now" : "later");
  const [at, setAt] = useState(() => {
    const p = (n: number) => String(n).padStart(2, "0");
    if (editing?.scheduledAt) {
      const s = new Date(editing.scheduledAt);
      return `${s.getFullYear()}-${p(s.getMonth() + 1)}-${p(s.getDate())}T${p(s.getHours())}:${p(s.getMinutes())}`;
    }
    const d = new Date(Date.now() + 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T09:00`;
  });
  const [followUps, setFollowUps] = useState(Boolean(editing?.followUpDays.length)); // off by default (Jonathan, Dec 8, 2026: "This isn't mail merge, this is an email blast")
  const [days, setDays] = useState(editing?.followUpDays.length ? editing.followUpDays.join(", ") : "3, 7");
  const [count, setCount] = useState<{ total: number; sample: string[] } | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      countSegmentAction({ audience, assetClasses: classes, exclude: keptOff.map((k) => k.id) }).then((r) => {
        if (!cancelled) setCount(r);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [audience, classes, keptOff]);

  const tpl = templates.find((t) => t.id === templateId);
  const pickTemplate = (id: string) => {
    const t = templates.find((x) => x.id === id);
    setTemplateId(id);
    if (t) setCopy({ subject: t.subject, bodyHtml: t.bodyHtml });
  };
  const audienceLabel = audience === "All" ? "everyone" : BLAST_AUDIENCES.find((a) => a.key === audience)!.words;
  const submit = () => {
    setError(null);
    start(async () => {
      const payload = { name: name.trim() || `${tpl?.name ?? "Blast"} to ${audienceLabel}${classes.length ? ` (${classes.join(", ")})` : ""}`, templateId, segment: { audience, assetClasses: classes, exclude: keptOff.map((k) => k.id) }, scheduledAt: when === "later" ? new Date(at).toISOString() : null, followUpDays: followUps ? days.split(/[,\s]+/).map(Number).filter((n) => n > 0) : [], copy };
      const r = editing ? await updateBlastAction(editing.id, payload) : await createBlastAction(payload);
      if (r && "error" in r) setError(r.error);
    });
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[290px_minmax(0,1fr)]">
      <div className="space-y-4">
        <div className="card p-4">
          <div className="mb-2 text-sm font-semibold">Who gets it</div>
          <div className="flex flex-wrap gap-2">
            {BLAST_AUDIENCES.map((a) => (
              <button key={a.key} type="button" onClick={() => setAudience(a.key)} title={a.key === "All" ? "Every contact, with a label or without" : a.key === "Both" ? "Everyone labelled Sponsor or Investor, by their own label or their firm's" : `Everyone labelled ${a.key}, by their own label or their firm's`} className={`rounded-full border px-3 py-1 text-sm ${audience === a.key ? "border-ink bg-ink text-white" : "border-line bg-paper hover:bg-cream"}`}>
                {a.label}
              </button>
            ))}
          </div>
          {audience !== "All" && (
            <>
              <div className="mb-1.5 mt-3 text-xs text-muted">Asset classes (empty means all). Add Undefined to keep firms with no asset class on file.</div>
              <div className="flex flex-wrap gap-1.5">
                {[...assetClasses.filter((ac) => ac !== NO_CLASS), NO_CLASS].map((ac) => {
                  const on = classes.includes(ac);
                  return (
                    <button key={ac} type="button" onClick={() => setClasses((s) => (on ? s.filter((x) => x !== ac) : [...s, ac]))} title={ac === NO_CLASS ? "Firms with no asset class on file, in case our data is not complete" : undefined} className={`chip text-xs ${on ? "bg-sky" : ac === NO_CLASS ? "border border-dashed border-line bg-paper hover:bg-sky/40" : "bg-cream hover:bg-sky/40"}`}>
                      {ac}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          <div className="mt-3 text-sm">
            {count ? (
              <>
                <b>{count.total.toLocaleString()}</b> people
                {count.sample.length > 0 && <span className="text-muted"> · e.g. {count.sample.join(", ")}</span>}
              </>
            ) : (
              <span className="text-muted">Counting…</span>
            )}
          </div>
          <KeepOff value={keptOff} onChange={setKeptOff} />
        </div>

        <div className="card p-4">
          <div className="mb-2 text-sm font-semibold">Start from</div>
          <select value={templateId} onChange={(e) => pickTemplate(e.target.value)} className="input">
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <div className="mt-1 text-xs text-muted">Picking a template replaces the email on the right. Blast templates are kept on the step before this one.</div>
          <label className="label mt-3" htmlFor="blastName">
            Name (for your records)
          </label>
          <input id="blastName" value={name} onChange={(e) => setName(e.target.value)} className="input" placeholder={`${tpl?.name ?? "Blast"} to ${audienceLabel}`} />
        </div>

        <div className="card p-4">
          <div className="mb-2 text-sm font-semibold">When</div>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="when" className="accent-ink" checked={when === "later"} onChange={() => setWhen("later")} /> Schedule
          </label>
          {when === "later" && <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="input mt-1" />}
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="radio" name="when" className="accent-ink" checked={when === "now"} onChange={() => setWhen("now")} /> Save as a draft, I will send it from the next screen
          </label>
        </div>

        <div className="card p-4">
          <div className="mb-2 text-sm font-semibold">Follow-ups</div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 accent-ink" checked={followUps} onChange={(e) => setFollowUps(e.target.checked)} />
            <span>Send again to anyone who has not replied, as a reply on the same subject, after these many days:</span>
          </label>
          {followUps && <input value={days} onChange={(e) => setDays(e.target.value)} className="input mt-2 w-32" placeholder="3, 7" />}
          <div className="mt-1 text-xs text-muted">Stops the moment they reply or unsubscribe.</div>
        </div>

        <div className="card p-4 text-xs text-muted">Sent the way Mailchimp and HubSpot send: through Resend on the company domain, not through your mailbox, so nothing lands in your Sent folder. Replies come to your inbox. Every email carries a one-click unsubscribe; bounces and unsubscribes come off the list by themselves.</div>
        {error && <div className="text-sm text-red-700">{error}</div>}
        <button type="button" className="btn-primary w-full justify-center py-3" disabled={pending || !templateId || !count?.total} onClick={submit}>
          {pending ? "Creating…" : editing ? `Save and go to the send page (${count?.total.toLocaleString() ?? ""} people)` : when === "later" ? `Schedule for ${count?.total.toLocaleString() ?? ""} people` : `Create draft for ${count?.total.toLocaleString() ?? ""} people`}
        </button>
      </div>

      <BlastEditor
        copy={copy}
        onChange={setCopy}
        templateKey={templateId}
        me={me}
        from={defaultFrom}
        sendTo={
          count ? (
            <>
              <b>{count.total.toLocaleString()}</b> {audienceLabel}
              {classes.length ? ` in ${classes.join(", ")}` : ""}
              {keptOff.length > 0 && <span className="text-muted"> · {keptOff.length} kept off</span>}
              {count.sample.length > 0 && <span className="text-muted"> · e.g. {count.sample.join(", ")}</span>}
            </>
          ) : (
            <span className="text-muted">Counting…</span>
          )
        }
      />
    </div>
  );
}
