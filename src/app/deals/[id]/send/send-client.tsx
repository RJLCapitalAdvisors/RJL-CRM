"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ClaudeMark } from "@/components/claude-mark";
import { useRouter } from "next/navigation";
import { Bold, File, FileImage, FileSpreadsheet, FileText, Italic, List, ListOrdered, PenLine, Presentation, Underline } from "lucide-react";
import { CompanyLogo } from "@/components/company-logo";
import { hasMarker, withFirstName, withoutName } from "@/lib/first-name-marker";
import { applyEdits, diffBlocks, greetingName, splitBlocks, type FirmDraft } from "@/lib/firm-draft";
import { Send, Star } from "lucide-react";
import { dealFieldsOf, MERGE_FIELDS, refreshDealFields } from "@/lib/merge";
import { refreshFromLatestAction, addFirmAction, cancelLaunchAction, launchAction, learnFirstNameAction, previewFollowupEmail, previewGeneralEmail, previewToMeAction, pumpLaunchAction, retryFailedAction, reviseGeneralEmailAction, rowStagesAction, saveSendStateAction, searchInvestorCompanies } from "./actions";
import { Eye, X } from "lucide-react";
import { ReachFileAdd } from "@/components/reach-file-add";
import { fileDrag } from "@/components/file-drag";
import { EmailRow, type EmailRowData } from "@/components/email-row";
import { statusOf } from "@/lib/tracker";
import { autoGreet, autoTo as autoToFor, emptyEmail, keepsSaved, touchedByHand } from "@/lib/send-picks";
import type { LaunchStatus } from "@/lib/launch-queue";
import { fromNyInput } from "@/lib/format";

/** Something is going out now (as opposed to all of it waiting for a set time): the page follows it. */
const goingNow = (st: LaunchStatus) => st.queued > 0 && !st.scheduledFor;

/** A send time as the page says it: "Mon, Dec 21, 11:00 AM", always on the New York clock. */
const nyWhen = (d: Date | string) => new Date(d).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export type Person = { id: string; name: string; firstName?: string; lastName?: string | null; email: string; title: string | null; bounced?: boolean; unsubscribed?: boolean; phone?: string | null; linkedin?: string | null; lastActivityAt?: string | null };
export type Firm = { rowId: string; status: number; company: string; domain: string | null; people: Person[]; primaryContactId: string; addressTo?: string[]; picks?: string[]; extraContactIds: string[]; defaultContactIds: string[]; rotated?: { contactId: string; quiet: { name: string; at: string }[] } | null; openingLine: string | null; bodyOverride: string | null; draftOpen: boolean; followupTo?: string | null; sentOn?: string | null; sentEmail?: EmailRowData | null; followups?: number; departures?: { contactId: string; name: string; replacements: string[] }[]; unreached?: boolean };
/** removeId: the record behind a file that was added to this reach out by hand (it can be taken off again). */
export type DealFileLite = { key: string; name: string; size: number; url?: string | null; removeId?: string };
/** fields: each marked ticket field as it was last refreshed, so a later refresh can tell an edited paragraph (kept) from an untouched one (replaced). */
type Draft = { subject: string; html: string; touched: boolean; fields?: Record<string, string> };
/** A marked field's visible text, for telling whether the ticket moved under an edit. */
const plain = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&nbsp;|&#8203;|​/g, "").replace(/\s+/g, " ").trim();
/** A field's name as the person knows it: the merge list's label up to its first parenthesis or colon. */
const fieldLabel = (k: string) => (MERGE_FIELDS.find((f) => f.key === k)?.label ?? k.replace(/^deal\.(details\.)?/, "")).split(/[(:]/)[0].trim();
/** Everything on this page that is worth keeping if you leave and come back (kept on the deal, per deal). A firm's draft is its block edits over the General email (an older save may carry a full html copy, converted on load). */
export type SendState = { templateId?: string; general?: Draft | null; drafts?: Record<string, FirmDraft | Draft>; include?: string[]; to?: Record<string, string[]>; primary?: Record<string, string[]>; chosenFiles?: string[]; cc?: string; savedAt?: string; autoTicked?: string[]; toTouched?: string[]; greetTouched?: string[] };

/** Where the caret sits in an editor, as a count of text characters before it (survives the editor's html being put back). */
function caretOffset(root: HTMLElement): number | null {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  const r = sel.getRangeAt(0).cloneRange();
  r.selectNodeContents(root);
  r.setEnd(sel.anchorNode!, sel.anchorOffset);
  return r.toString().length;
}
function placeCaret(root: HTMLElement, offset: number) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last: Text | null = null;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    last = n;
    if (left <= n.length) {
      const r = document.createRange();
      r.setStart(n, left);
      r.collapse(true);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
      return;
    }
    left -= n.length;
  }
  if (last) {
    const r = document.createRange();
    r.setStart(last, last.length);
    r.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(r);
  }
}

const GENERAL = "general";

/** The icon a file gets in the attachments row: Excel green, PDF red, Word blue, PowerPoint orange, pictures, anything else grey. */
function FileIcon({ name }: { name: string }) {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  const cls = "h-4 w-4 shrink-0";
  if (["xlsx", "xlsm", "xls", "csv"].includes(ext)) return <FileSpreadsheet className={`${cls} text-emerald-700`} aria-label="Excel" />;
  if (ext === "pdf") return <FileText className={`${cls} text-red-700`} aria-label="PDF" />;
  if (["doc", "docx"].includes(ext)) return <FileText className={`${cls} text-sky-700`} aria-label="Word" />;
  if (["ppt", "pptx"].includes(ext)) return <Presentation className={`${cls} text-orange-600`} aria-label="PowerPoint" />;
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) return <FileImage className={`${cls} text-violet-700`} aria-label="Picture" />;
  return <File className={`${cls} text-muted`} />;
}

/**
 * Send deal. Top: the General token, then one token per firm (logo, name, the people it goes to).
 * General is the email with nobody's name in it: edit it (by hand, or by asking the CRM for a change) and every
 * firm's email follows, each with its own person's first name in the greeting. Click a firm to see its email
 * and tweak just that one; click its caret to pick people, x to leave the firm out.
 * Everything you do here saves itself to the deal a second after you do it, so you can leave and come back.
 * Bottom: "Send preview email to me" (the General one goes with a blank greeting) and LAUNCH (each firm gets its own email).
 */
export function SendClient({ mode = "send", round = 1, dealId, firms: firmsAtOpen, templates, defaultTemplateId, files: filesAtOpen, saved, team = [], initialLaunch = null, filesEmptyNote, addFilesTo }: { mode?: "send" | "followup"; round?: number; dealId: string; firms: Firm[]; templates: { id: string; name: string }[]; defaultTemplateId: string; files: DealFileLite[]; saved: SendState | null; team?: { name: string; email: string }[]; initialLaunch?: LaunchStatus | null; filesEmptyNote?: string; addFilesTo?: string }) {
  const followup = mode === "followup";
  // a reach out takes files of its own beside the brochure (Jonathan, Dec 14, 2026): one added here joins the list ticked, one
  // removed leaves it, and neither needs the page opened again. addFilesTo is the reach out's id when it is this person's to change.
  const [addedFiles, setAddedFiles] = useState<DealFileLite[]>([]);
  const [removedFiles, setRemovedFiles] = useState<Set<string>>(new Set());
  const [fileNote, setFileNote] = useState<string | null>(null);
  const files = useMemo(() => [...filesAtOpen, ...addedFiles.filter((a) => !filesAtOpen.some((f) => f.key === a.key))].filter((f) => !removedFiles.has(f.key)), [filesAtOpen, addedFiles, removedFiles]);
  /**
   * The stages as they stand now, not as they stood when the page opened (Jonathan, Dec 1, 2026: "ordered by color as responses come
   * in"). Once a minute while the tab is showing, and when it comes back, the page asks which tracker rows changed since it last
   * asked (a first full read, then only the changed rows: a few bytes) and lays them over the firms it was opened with; the
   * colour, the wording and the order of the tokens all follow, and on Follow ups a firm that answers leaves the round by itself.
   */
  const opened = useRef(firmsAtOpen);
  const stagesAsOf = useRef<string | null>(null);
  const [stages, setStages] = useState<{ from: Firm[]; map: Record<string, number> }>({ from: firmsAtOpen, map: {} });
  useEffect(() => {
    if (opened.current === firmsAtOpen) return;
    opened.current = firmsAtOpen; // the page was read again: what it holds is the newest there is, so the next ask starts over
    stagesAsOf.current = null;
  }, [firmsAtOpen]);
  const firms = useMemo(() => {
    if (stages.from !== firmsAtOpen) return firmsAtOpen;
    let moved = false;
    const now = firmsAtOpen.map((f) => {
      const st = stages.map[f.rowId];
      if (st == null || st === f.status) return f;
      moved = true;
      return { ...f, status: st };
    });
    return moved ? now : firmsAtOpen;
  }, [firmsAtOpen, stages]);
  useEffect(() => {
    let alive = true;
    let busy = false;
    let last = Date.now(); // the page has just been read: the first ask waits its minute
    const read = async () => {
      if (busy || document.visibilityState !== "visible" || Date.now() - last < 30_000) return;
      busy = true;
      last = Date.now();
      const from = opened.current;
      const r = await rowStagesAction(dealId, stagesAsOf.current).catch(() => null);
      busy = false;
      if (!alive || !r || opened.current !== from) return;
      stagesAsOf.current = r.at;
      if (r.rows.length) setStages((s) => ({ from, map: { ...(s.from === from ? s.map : {}), ...Object.fromEntries(r.rows) } }));
    };
    const t = setInterval(read, 60_000);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [dealId]);
  // Follow ups come in rounds (Jonathan, Oct 8, 2026): round 1 goes to firms sent and quiet; the final round (2) to firms still quiet after follow-up 1
  const wantStatus = round > 1 ? 3 : 2;
  /** Follow ups: a firm that answered, passed, was already followed up, or has no sent email on record is shaded out and left out by default. */
  // what each firm's launch did this session; declared before the helpers below read it (the Follow ups page crashed on first render when it came after them, Oct 1, 2026)
  // per firm: the launch's result, who it went to and who it bounced for (to/received span this week's sends to the firm)
  const [results, setResults] = useState<Record<string, { ok: boolean; error?: string; pending?: boolean; bounced?: string[]; to?: { id: string; name: string; email: string }[]; received?: string[] }>>({});
  /**
   * The stage as it stands now: a follow-up sent in this session reads Followed Up at once (yellow, at the bottom), before the page
   * refreshes (Jonathan, Oct 1, 2026); on Send deal a firm whose email went out reads Deal Sent at once (purple; Nov 25, 2026).
   */
  const statusNow = (f: Firm) => (!results[f.rowId]?.ok ? f.status : followup ? (f.status === 2 ? 3 : f.status) : f.status <= 1 ? 2 : f.status);
  /** This round's firms: at the stage the round is for, with the earlier rounds behind them, a thread to reply on, and not sent in this session. A firm turned on with + gets whatever round it is due. */
  const shaded = (f: Firm) => followup && (statusNow(f) !== wantStatus || (round > 1 ? (f.followups ?? 0) < round - 1 : (f.followups ?? 0) !== 0) || !f.followupTo || Boolean(f.unreached) || Boolean(results[f.rowId]?.ok));
  /**
   * Follow ups: this round's firms first, then everyone else by colour (Jonathan, Dec 1, 2026: the purple "nobody there has it" firms
   * sat scattered among the yellow followed up ones): the rest of the round's own colour, the other quiet colour, then taking a look,
   * interested, intro made, term sheet, the grey not sent ones, and the passes last. Inside a colour a firm with no sent email on
   * record sits after the ones that have one, and otherwise the firms keep the order they came in.
   */
  const bucket = (f: Firm) => {
    if (!shaded(f)) return 0;
    const st = statusNow(f);
    const colour = st === 7 || st === 8 ? 50 : st <= 1 ? 30 : st === wantStatus ? 1 : st === 2 || st === 3 ? 2 : 10 + st;
    return colour + (f.followupTo ? 0 : 0.5);
  };
  /**
   * Send deal: the tokens sit together by colour (Jonathan, Nov 25, 2026: "as they change color they'll organize themselves by color",
   * as Follow ups does): not sent yet first, then sent, followed up, taking a look, interested, intro made, term sheet, and the
   * passes last. A firm moves the moment its email goes out, and again when its answer moves it on the tracker (the minute's read above);
   * inside a colour the firms keep the order they came in.
   */
  const sendBucket = (f: Firm) => { const st = statusNow(f); return st <= 1 ? 0 : st === 7 || st === 8 ? 20 : st; };
  /** Each token wears its stage colour, see-through; a pass is a light red (Follow ups since Oct 2026; Send deal too, Jonathan, Oct 28, 2026). */
  const tone = (f: Firm, selected = false): React.CSSProperties | undefined => {
    const st = statusOf(statusNow(f));
    const hex = statusNow(f) === 7 || statusNow(f) === 8 ? "#ffcfc9" : st.bg;
    const n = parseInt(hex.slice(1), 16);
    const rgb = `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
    // the token you are on: the stage colour at full strength with the stage's dark edge, so it stands out from the rest
    if (selected) return { backgroundColor: `rgba(${rgb}, 1)`, borderColor: st.c, boxShadow: `0 0 0 2px ${st.c}` };
    return { backgroundColor: `rgba(${rgb}, ${shaded(f) ? 0.35 : 0.6})`, borderColor: `rgba(${rgb}, 0.9)` };
  };
  const [chosenFiles, setChosenFiles] = useState<Set<string>>(new Set(saved?.chosenFiles?.filter((k) => files.some((f) => f.key === k)) ?? (followup ? [] : files.slice(0, 6).map((f) => f.key)))); // the FAQ, OM and model first; a whole data room is not the default; a follow-up carries nothing unless ticked
  const [templateId, setTemplateId] = useState(saved?.templateId && templates.some((t) => t.id === saved.templateId) ? saved.templateId : defaultTemplateId);
  const [pickOpen, setPickOpen] = useState(!saved?.templateId); // the template list is open until one has been chosen for this deal
  const savedInclude = saved?.include?.filter((id) => firms.some((f) => f.rowId === id)) ?? [];
  const [include, setInclude] = useState<Set<string>>(new Set(savedInclude.length ? savedInclude : firms.filter((f) => (followup ? !shaded(f) : f.status <= 1)).map((f) => f.rowId)));
  /**
   * The people ticked at a firm before anyone touches it (send-picks.ts): the ones ticked "on deal emails" on the company page, all of
   * them (Jonathan, Dec 1, 2026); with none ticked there, the usual people, never more than three on a deal email (Oct 27, 2026); a
   * follow-up goes to everyone the deal email went to. A firm whose people were changed here by hand keeps that (toTouched, saved
   * with the page); any other firm not yet sent follows the company page every time the page opens.
   */
  const autoTo = (f: Firm) => autoToFor(f, followup);
  const savedStands = (f: Firm) => !followup && keepsSaved(f, saved?.to?.[f.rowId], saved?.toTouched);
  const toTouched = useRef<Set<string>>(new Set(saved?.toTouched ?? firmsAtOpen.filter((f) => touchedByHand(f, saved?.to?.[f.rowId], undefined)).map((f) => f.rowId)));
  /**
   * Someone at the firm left and their notice named a colleague (Jonathan, Oct 27, 2026: "when someone leaves a firm (like CBRE) the
   * suggested new contact is added ... immediately so I could resend to them"): when the person who left was picked, was the report's
   * contact or got this deal's email, they come off the picks and the colleague goes on. Each replacement is ticked once (autoTicked),
   * so unticking them sticks.
   */
  const initialTicked = new Set(saved?.autoTicked ?? []);
  const swapDeparted = (f: Firm, ids: Set<string>, ticked: Set<string>) => {
    if (followup) return ids;
    const sentTo = new Set((initialLaunch?.rows.find((x) => x.rowId === f.rowId)?.to ?? []).map((p) => p.id));
    for (const d of f.departures ?? []) {
      if (!ids.has(d.contactId) && !sentTo.has(d.contactId) && f.primaryContactId !== d.contactId) continue;
      ids.delete(d.contactId);
      for (const r of d.replacements) if (!ticked.has(r) && f.people.some((p) => p.id === r)) { ids.add(r); ticked.add(r); }
    }
    return ids;
  };
  const [to, setTo] = useState<Record<string, Set<string>>>(() => Object.fromEntries(firms.map((f) => [f.rowId, swapDeparted(f, new Set((savedStands(f) ? saved?.to?.[f.rowId] : null)?.filter((id) => f.people.some((p) => p.id === id)) ?? autoTo(f)), initialTicked)]))); // Follow ups: the people the deal email went to, every time
  const [autoTicked] = useState<Set<string>>(initialTicked);
  const [general, setGeneral] = useState<Draft | null>(saved?.general && !emptyEmail(saved.general) ? saved.general : null); // a saved General with nothing in it is no General
  const [cc, setCc] = useState<string>(saved?.cc ?? ""); // copied on every firm's email (teammates, usually)
  const ccList = () => cc.split(/[,;\s]+/).map((x) => x.trim()).filter((x) => x.includes("@"));
  const [drafts, setDrafts] = useState<Record<string, FirmDraft>>(() => Object.fromEntries(Object.entries(saved?.drafts ?? {}).map(([k, v]) => [k, "edits" in v ? v : { edits: [], touched: true, html: v.html, subject: v.subject }]))); // firms whose email was edited on its own: block edits over the General email
  // who the greeting addresses at each firm: the row's person, or whoever Jonathan stars (several: "Hi Dave/Jon")
  // On Follow ups the greeting follows the email that went out (the page hands each firm the people that email greeted, Dec 16,
  // 2026) unless a star was changed here by hand (greetTouched, saved with the page): the page used to save "the row's person"
  // for every firm the first time it was opened, and that saved list then stood for good.
  const greetTouched = useRef<Set<string>>(new Set(saved?.greetTouched ?? []));
  const savedGreeting = (f: Firm) => ((followup ? saved?.greetTouched?.includes(f.rowId) : savedStands(f)) ? saved?.primary?.[f.rowId] : null);
  const [primary, setPrimary] = useState<Record<string, Set<string>>>(() => Object.fromEntries(firms.map((f) => [f.rowId, new Set((savedGreeting(f) ?? autoGreet(f)).filter((id) => f.people.some((p) => p.id === id)))]))); // starred on the company page first (Oct 8, 2026)
  const [learned, setLearned] = useState<Record<string, string>>({}); // first names typed into a greeting this session, by contact id
  // "Who is receiving this?" (Jonathan, Oct 28, 2026): the people ticked across the firms, with what we hold on them, and a first-name box that saves to the contact
  const [whoOpen, setWhoOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState<Record<string, string>>({});
  const [nameSaved, setNameSaved] = useState<Record<string, boolean>>({});
  const saveFirstName = (p: Person, typed: string) => {
    const v = typed.trim();
    if (!v || v === (learned[p.id] ?? (p.firstName ?? "").trim())) return;
    setLearned((s) => ({ ...s, [p.id]: v }));
    setNameSaved((s) => ({ ...s, [p.id]: true }));
    setVersion((x) => x + 1); // the greeting follows the name at once
    learnFirstNameAction(p.id, v).catch(() => null);
  };
  const [current, setCurrent] = useState<string>(GENERAL);
  const [picker, setPicker] = useState<string | null>(null);
  const [launching, setLaunching] = useState(Boolean(initialLaunch && initialLaunch.queued > 0 && !initialLaunch.scheduledFor)); // a launch still running resumes when the page opens
  // follow-ups set for a later time (Jonathan, Dec 18, 2026: "send follow ups that hit the mailbox on Monday at 11"): the box's value
  // (a day and time on the New York clock; empty = now), and the time the ones already queued are set for
  const [sendAt, setSendAt] = useState("");
  const [scheduledFor, setScheduledFor] = useState<string | null>(initialLaunch?.queued ? initialLaunch.scheduledFor ?? null : null);
  // when that time comes with the page still open, it starts following the send like any launch
  useEffect(() => {
    if (!scheduledFor) return;
    const ms = new Date(scheduledFor).getTime() - Date.now();
    if (ms > 2_000_000_000) return; // further out than a timer holds: the next page load picks it up
    const t = setTimeout(() => { setScheduledFor(null); setLaunching(true); }, Math.max(0, ms) + 5_000);
    return () => clearTimeout(t);
  }, [scheduledFor]);
  const [note, setNote] = useState<string | null>(null);
  const [ask, setAsk] = useState("");
  const [pending, start] = useTransition();
  const [rendering, setRendering] = useState(false);
  const [reload, setReload] = useState(0); // bump to re-render General from the template
  const [refresh, setRefresh] = useState(0); // bump to pull the ticket's latest numbers into the saved emails (every open, and when the tab comes back)
  const lastReload = useRef(0); // the reload value the render effect last saw: a change means "reset to template" was clicked
  const pendingNote = useRef<string | null>(null); // what "refresh from latest info" changed on the ticket, shown with the refresh's own note
  const [version, setVersion] = useState(0); // bump to push html into the editor (never on keystrokes, so the caret stays put)
  const [saveState, setSaveState] = useState<"idle" | "dirty" | "saving" | "saved">("idle");
  const editor = useRef<HTMLDivElement>(null);
  const pickerBox = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const known = useRef<Set<string>>(new Set(firms.map((f) => f.rowId)));
  const router = useRouter();

  const cur = current === GENERAL ? null : firms.find((f) => f.rowId === current) ?? null;
  /** The people the greeting addresses: the starred ones among those picked, else the row's person, else the first picked. */
  const primariesFor = (f: Firm): string[] => {
    const picked = to[f.rowId] ?? new Set<string>();
    const starred = [...(primary[f.rowId] ?? new Set<string>())].filter((id) => picked.has(id));
    if (starred.length) return f.people.filter((p) => starred.includes(p.id)).map((p) => p.id);
    // nobody starred: everyone ticked, in the firm's order (Jonathan, Oct 28, 2026: a person ticked beside or instead of the row's one is greeted too)
    return f.people.filter((p) => picked.has(p.id)).map((p) => p.id);
  };
  const firstNameOf = (p: Person) => learned[p.id] ?? (p.firstName ?? "").trim();
  /** "Dave", "Dave/Jon", or blank when no first name is known (never an email address). */
  const greetingFor = (f: Firm) => primariesFor(f).map((id) => f.people.find((p) => p.id === id)).filter((p): p is Person => Boolean(p)).map(firstNameOf).filter(Boolean).join("/");
  /** The General email as this firm sees it: its people's names in the greeting. */
  const baseFor = (f: Firm) => (general ? withFirstName(general.html, greetingFor(f)) : "");
  /** A firm's email: the General email with the firm's own block edits laid over it; the General subject unless the firm's own still stands. */
  const draftFor = (f: Firm): Draft | null => {
    if (!general) return null;
    const d = drafts[f.rowId];
    const base = baseFor(f);
    if (d?.html && !d.edits.length) return { subject: d.subject ?? general.subject, html: d.html, touched: true }; // an older save, until converted
    const html = d?.edits.length ? applyEdits(base, d.edits) : base;
    const subject = d?.subject != null && d.subjectBase === general.subject ? d.subject : general.subject;
    return { subject, html, touched: Boolean(d && (d.edits.length || (d.subject != null && d.subjectBase === general.subject))) };
  };
  const shown: Draft | null = cur ? draftFor(cur) : general;

  useEffect(() => {
    if (!general) return;
    setDrafts((s) => {
      let changed = false;
      const n: typeof s = {};
      for (const [k, d] of Object.entries(s)) {
        const f = firms.find((x) => x.rowId === k);
        if (d.html && !d.edits.length && f) {
          const base = baseFor(f);
          n[k] = { edits: diffBlocks(splitBlocks(base).blocks, splitBlocks(d.html).blocks), touched: true, ...(d.subject != null && d.subject !== general.subject ? { subject: d.subject, subjectBase: general.subject } : {}) };
          changed = true;
        } else n[k] = d;
      }
      return changed ? n : s;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [general?.html]);

  // a firm added while the page is open (or on the Agreed groups page) gets its default people and is included
  useEffect(() => {
    setTo((s) => {
      const n = { ...s };
      let changed = false;
      for (const f of firms) if (!n[f.rowId]) { n[f.rowId] = swapDeparted(f, new Set(autoTo(f)), autoTicked); changed = true; }
      return changed ? n : s;
    });
    setPrimary((s) => {
      const n = { ...s };
      let changed = false;
      for (const f of firms) if (!n[f.rowId]) { n[f.rowId] = new Set(autoGreet(f)); changed = true; }
      return changed ? n : s;
    });
    setInclude((s) => {
      const fresh = firms.filter((f) => (followup ? !shaded(f) : f.status <= 1) && !known.current.has(f.rowId)).map((f) => f.rowId);
      for (const f of firms) known.current.add(f.rowId);
      // Follow ups: a firm that has answered, passed or been followed up since the page opened leaves the list
      const gone = followup ? firms.filter((f) => shaded(f) && s.has(f.rowId)).map((f) => f.rowId) : [];
      if (!fresh.length && !gone.length) return s;
      const n = new Set([...s, ...fresh]);
      for (const id of gone) n.delete(id);
      return n;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firms]);

  // the General email, from the template. A saved, hand-edited one is kept, but the ticket's numbers in it are
  // replaced by the current ones every time the page opens or the tab comes back (Jonathan, Sep 24, 2026: the ticket
  // autosaves and the email must follow). "reset to template" renders it afresh.
  useEffect(() => {
    let cancelled = false;
    // only the run that a "reset to template" click started renders afresh; every later refresh keeps the edits made since (Oct 26, 2026:
    // this read `reload === 0`, so once a reset had been clicked, coming back to the tab rebuilt the email and dropped the edits made after it)
    const resetNow = reload !== lastReload.current;
    lastReload.current = reload;
    // edited in this session or saved as edited earlier: kept (Oct 8, 2026: a tab switch rebuilt Jonathan's follow-up note from the default
    // because only the state saved before the page opened was consulted, and the autosave then wrote the default over his work)
    // an empty email is never "edits to keep" (emptyEmail in send-picks.ts)
    const keepEdits = !resetNow && ((Boolean(general?.touched) && !emptyEmail(general)) || (Boolean(saved?.general?.touched) && !emptyEmail(saved?.general))) && (followup || saved?.templateId === templateId || general?.touched);
    const t = setTimeout(() => !cancelled && setRendering(true), 0);
    (followup ? previewFollowupEmail(dealId, round) : previewGeneralEmail(dealId, templateId))
      .then((r) => {
        if (cancelled) return;
        if (keepEdits) {
          let unmarked = false;
          let keptFields: string[] = [];
          let staleFields: string[] = [];
          setGeneral((g) => {
            if (!g || emptyEmail(g)) return { subject: r.subject, html: r.html, touched: false, fields: dealFieldsOf(r.html) };
            // the ticket's numbers go in where nothing was changed; a paragraph edited here or by a revision stands (Oct 8, 2026)
            const merged = refreshDealFields(g.html, r.html, g.fields);
            if (merged == null) {
              if (/data-deal=/.test(r.html)) unmarked = true; // the edited email carries no field marks any more: it stands as it is, numbers and all
              return g;
            }
            keptFields = merged.kept;
            // an edited paragraph whose ticket figures moved since it was edited: kept as written, but named so it can be checked
            const fresh = dealFieldsOf(r.html);
            staleFields = merged.kept.filter((k) => g.fields?.[k] != null && fresh[k] != null && plain(g.fields[k]) !== plain(fresh[k]));
            return merged.html === g.html && g.fields ? { ...g, fields: merged.fields } : { ...g, html: merged.html, fields: merged.fields };
          });
          setDrafts((s) => {
            let changed = false;
            const n: typeof s = {};
            for (const [k, d] of Object.entries(s)) {
              if (!d.html) { n[k] = d; continue; } // block edits ride on the General email, which was refreshed above
              const merged = refreshDealFields(d.html, r.html, (d as Draft).fields);
              if (merged == null) { n[k] = d; continue; } // nothing to refresh, or no marks left: the firm's edit stands
              n[k] = merged.html === d.html ? d : { ...d, html: merged.html, fields: merged.fields };
              if (n[k] !== d) changed = true;
            }
            return changed ? n : s;
          });
          const lead = pendingNote.current ? `${pendingNote.current} ` : "";
          pendingNote.current = null;
          const stale = staleFields.length ? ` The ticket's figures changed under ${staleFields.length === 1 ? "a part" : "parts"} you edited, which kept your wording: ${staleFields.map(fieldLabel).join("; ")}. Check ${staleFields.length === 1 ? "it" : "them"} before launching.` : "";
          if (unmarked) setNote(`${lead}Your edited email was kept as it is. The ticket's numbers in it are not refreshed automatically any more, because the edited text no longer carries the field marks; check them before launching, or reset to template.`);
          else if (keptFields.length) setNote(`${lead}Your edits were kept (${keptFields.length} paragraph${keptFields.length === 1 ? "" : "s"} you changed); the rest took the ticket's current numbers.${stale}`);
          else if (lead) setNote(`${lead}The email took the ticket's current numbers.`);
        } else {
          setGeneral({ subject: r.subject, html: r.html, touched: false, fields: dealFieldsOf(r.html) });
          if (pendingNote.current) { setNote(`${pendingNote.current} The email took the ticket's current numbers.`); pendingNote.current = null; }
        }
        setVersion((v) => v + 1);
      })
      .catch(() => null)
      .finally(() => !cancelled && setRendering(false));
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, templateId, reload, refresh]);

  // back from the ticket (another tab, or the browser's back button): the numbers are read again
  // (at most once every 20 seconds: a click back into the window fires both events, and each refresh re-reads the ticket)
  const lastShow = useRef(0);
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastShow.current < 20_000) return;
      lastShow.current = Date.now();
      setRefresh((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, []);

  // put the html into the editor when the token changes or a fresh version arrives. Oct 27, 2026: Jonathan clicked into the email to type
  // and the caret jumped to the start. Clicking back into the window fired the refresh below, and its result rewrote the editor even when
  // nothing had changed. Now the editor is left alone when it already shows that html, and when it does change while he is typing, the
  // caret goes back to the same place in the text.
  useEffect(() => {
    const el = editor.current;
    if (!el) return;
    const html = shown?.html ?? "";
    if (el.innerHTML === html) return;
    const typing = document.activeElement === el;
    const at = typing ? caretOffset(el) : null;
    el.innerHTML = html;
    if (typing && at != null) placeCaret(el, at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, version]);

  // autosave: a second after anything changes, the whole state goes onto the deal
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const t0 = setTimeout(() => setSaveState("dirty"), 0);
    const t = setTimeout(() => {
      setSaveState("saving");
      const state: SendState = { templateId, general, drafts, include: [...include], to: Object.fromEntries(Object.entries(to).map(([k, v]) => [k, [...v]])), primary: Object.fromEntries(Object.entries(primary).map(([k, v]) => [k, [...v]])), chosenFiles: [...chosenFiles], cc, savedAt: new Date().toISOString(), autoTicked: [...autoTicked], toTouched: [...toTouched.current], greetTouched: [...greetTouched.current] };
      saveSendStateAction(dealId, state, mode, round)
        .then((r) => setSaveState(r?.ok === false ? "idle" : "saved")) // a colleague's reach out is look-only: nothing was saved, so it does not say Saved
        .catch(() => setSaveState("dirty"));
    }, 1000);
    return () => {
      clearTimeout(t0);
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId, general, drafts, include, to, primary, chosenFiles, cc]);

  async function removeFile(f: DealFileLite) {
    if (!addFilesTo || !f.removeId) return;
    setFileNote(null);
    const res = await fetch(`/api/outreach/files?${new URLSearchParams({ deal: addFilesTo, file: f.removeId })}`, { method: "DELETE" }).catch(() => null);
    const j = res ? ((await res.json().catch(() => null)) as { ok: boolean; error?: string } | null) : null;
    if (!j?.ok) return setFileNote(j?.error ?? "The file could not be removed. Try again.");
    setRemovedFiles((s) => new Set(s).add(f.key));
    setChosenFiles((s) => { const n = new Set(s); n.delete(f.key); return n; });
  }

  // the people picker closes on a click anywhere else, or Escape
  useEffect(() => {
    if (!picker) return;
    const onDown = (e: MouseEvent) => {
      if (pickerBox.current && !pickerBox.current.contains(e.target as Node)) setPicker(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicker(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [picker]);

  // Blank lines typed between paragraphs go when you leave the box (Jonathan, Nov 11, 2026: Aviel typed extra lines to space the
  // email, and "they should all be the same and uniform"). Every paragraph already stands one empty line from the next, here and in
  // Outlook (email-html.ts outlookBlankLines), so the email reads here the way it will go. The signature is never touched.
  // Dec 1, 2026: that only held for paragraphs the CRM wrote. Text pasted from Word or Outlook comes as paragraphs with "margin: 0",
  // so with the typed blank lines gone its lines closed up on screen the moment the box was left (clicking LAUNCH leaves it), while
  // the email that went out was spaced. The editor now spaces every paragraph itself (.send-email in globals.css), whatever it carries.
  const dropBlankLines = () => {
    const el = editor.current;
    if (!el) return;
    const sig = el.querySelector("[data-signature]");
    el.querySelectorAll("p, div").forEach((b) => {
      if (b === sig || sig?.contains(b) || (!sig && /line-height:\s*normal/i.test(b.getAttribute("style") ?? ""))) return; // an unmarked older signature's lines read line-height normal
      if (b.querySelector("img, table, ul, ol, p, div, [data-deal], [data-first-name]") || [...b.attributes].some((a) => a.name.startsWith("data-"))) return;
      if ((b.textContent ?? "").replace(/ /g, " ").trim() === "") b.remove();
    });
  };

  const commitEdit = () => {
    if (!editor.current) return;
    const html = editor.current.innerHTML;
    if (cur) {
      if (!general) return;
      const base = baseFor(cur);
      const baseBlocks = splitBlocks(base).blocks;
      const firmBlocks = splitBlocks(html).blocks;
      let edits = diffBlocks(baseBlocks, firmBlocks);
      // a first name typed into the greeting belongs to the primary person from now on; the greeting then comes from the General email
      const typed = greetingName(firmBlocks[0] ?? "");
      const ids = primariesFor(cur);
      if (typed && ids.length && typed !== greetingFor(cur) && edits.some((e) => e.base[0] === baseBlocks[0])) {
        const names = typed.split("/");
        if (names.length === ids.length) {
          const learnedNow: Record<string, string> = {};
          ids.forEach((id, k) => { learnedNow[id] = names[k]; learnFirstNameAction(id, names[k]).catch(() => null); });
          setLearned((s) => ({ ...s, ...learnedNow }));
          const after = withFirstName(general.html, names.join("/"));
          edits = diffBlocks(splitBlocks(after).blocks, firmBlocks);
          setNote(`${names.join(" and ")} saved as the first name${names.length > 1 ? "s" : ""} of ${ids.map((id) => cur.people.find((p) => p.id === id)?.email ?? "").filter(Boolean).join(" and ")}.`);
        }
      }
      setDrafts((s) => {
        const prev = s[cur.rowId];
        const keepSubject = prev?.subject != null && prev.subjectBase === general.subject ? { subject: prev.subject, subjectBase: prev.subjectBase } : {};
        if (!edits.length && !("subject" in keepSubject)) {
          if (!prev) return s;
          const n = { ...s };
          delete n[cur.rowId];
          return n;
        }
        return { ...s, [cur.rowId]: { edits, touched: true, ...keepSubject } };
      });
    } else {
      // before the General email has arrived there is nothing to edit: a click in the empty editor is not an edit
      setGeneral((g) => (!g || g.html === html ? g : { subject: g.subject, html, touched: true, fields: g.fields }));
    }
  };

  const togglePrimary = (rowId: string, pid: string) => {
    toTouched.current.add(rowId); // changed by hand here: the company page no longer decides for this firm
    greetTouched.current.add(rowId); // and on Follow ups the star set here stands over the greeting the email went out with
    setPrimary((s) => {
      const n = new Set(s[rowId] ?? []);
      if (n.has(pid)) n.delete(pid);
      else n.add(pid);
      return { ...s, [rowId]: n };
    });
    setVersion((v) => v + 1); // a star changes the greeting: the editor is told
  };

  // a group added right here: its usual person joins the report and a token appears
  const [addQ, setAddQ] = useState("");
  const [addOpts, setAddOpts] = useState<{ id: string; name: string }[]>([]);
  const addTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAdd = (v: string) => {
    setAddQ(v);
    if (addTimer.current) clearTimeout(addTimer.current);
    if (!v.trim()) return setAddOpts([]);
    addTimer.current = setTimeout(() => searchInvestorCompanies(v).then((r) => setAddOpts(r.filter((o) => !firms.some((f) => f.company === o.name)))), 200);
  };
  const addFirm = (o: { id: string; name: string }) => {
    setAddQ("");
    setAddOpts([]);
    start(async () => {
      const r = await addFirmAction(dealId, o.id);
      setNote(r.ok ? `${o.name} added; pick who gets it (▾) and send with its ➤, or include it in the launch.` : r.reason ?? "Could not add that firm.");
      router.refresh();
    });
  };

  // one firm, now: two clicks within ten seconds, like LAUNCH
  const [armedOne, setArmedOne] = useState<{ rowId: string; at: number } | null>(null);
  const sendOne = (f: Firm) => {
    commitEdit();
    const d = draftFor(f);
    const ids = [...(to[f.rowId] ?? [])].filter((id) => { const p = f.people.find((x) => x.id === id); return !p?.bounced && !p?.unsubscribed; });
    if (!ids.length) {
      setPicker(f.rowId);
      return setNote(`Pick who at ${f.company} gets it first (▾), then click ➤ again.`);
    }
    if (!armedOne || armedOne.rowId !== f.rowId || Date.now() - armedOne.at > 10_000) {
      setArmedOne({ rowId: f.rowId, at: Date.now() });
      return setNote(`Ready to send ${f.company}'s email to ${ids.map((id) => f.people.find((p) => p.id === id)?.name.split(" ")[0] ?? "").filter(Boolean).join(", ")}. Click ➤ on ${f.company} again to send it.`);
    }
    setArmedOne(null);
    start(async () => {
      const r = await launchAction(dealId, [{ rowId: f.rowId, toContactIds: ids, subject: d?.subject ?? "", html: d?.html ?? "", cc: ccList() }], [...chosenFiles], mode, round);
      if (!r.ok) return setNote(r.reason);
      applyStatus(r.status);
      if (goingNow(r.status)) setLaunching(true);
    });
  };

  /** The email reached someone at the firm (sent, or bounced for only some of the people). */
  const delivered = (rowId: string) => Boolean(results[rowId]?.ok || results[rowId]?.received?.length);
  const bouncedFor = (f: Firm, pid: string) => {
    const p = f.people.find((x) => x.id === pid) ?? results[f.rowId]?.to?.find((x) => x.id === pid);
    return Boolean(p && ((p as Person).bounced || (results[f.rowId]?.bounced ?? []).includes(p.email.toLowerCase())));
  };
  const departedIds = (f: Firm) => new Set((f.departures ?? []).map((d) => d.contactId));
  /** The people picked who have not had this email yet: who "send to" reaches after a bounce or a departure, so nobody gets it twice. */
  const freshFor = (f: Firm) => {
    const got = new Set(results[f.rowId]?.received ?? []);
    const gone = departedIds(f);
    return [...(to[f.rowId] ?? [])].filter((id) => !got.has(id) && !gone.has(id) && !bouncedFor(f, id));
  };
  /**
   * After a launch every firm is one of two things (Jonathan, Oct 27, 2026: "partial bounce" and "Parker left" were confusing):
   * "sent" when someone still at the firm has the email, "needs resend" when nobody does (it bounced for everyone, everyone it
   * reached has left, or it failed). Why sits in the hover text and in the struck-through names.
   */
  type RowResult = { ok: boolean; error?: string; pending?: boolean; bounced?: string[]; to?: { id: string; name: string; email: string }[]; received?: string[] };
  const stillHasRow = (f: Firm, r: RowResult | undefined) => {
    if (!r || r.pending) return false;
    if (r.ok && !r.to?.length) return true;
    const gone = departedIds(f);
    return (r.received ?? []).some((id) => !gone.has(id));
  };
  const needsResendRow = (f: Firm, r: RowResult | undefined) => Boolean(r && !r.pending && !stillHasRow(f, r));
  const resendWhy = (f: Firm, r: RowResult) => {
    const gone = new Map((f.departures ?? []).map((d) => [d.contactId, d]));
    const bits: string[] = [];
    if (r.bounced?.length) bits.push(`bounced for ${r.bounced.join(", ")}`);
    for (const p of r.to ?? []) {
      const d = gone.get(p.id);
      if (d && r.received?.includes(p.id)) bits.push(`${p.name} has left ${f.company}${d.replacements.length ? ` (${d.replacements.map((x) => f.people.find((q) => q.id === x)?.name).filter(Boolean).join(", ")} named in their place)` : ""}`);
    }
    if (!bits.length && r.error) bits.push(r.error);
    return bits.join("; ");
  };
  const needsResend = (f: Firm) => needsResendRow(f, results[f.rowId]);
  const togglePerson = (rowId: string, pid: string) => {
    toTouched.current.add(rowId); // changed by hand here: the company page no longer decides for this firm
    setTo((s) => {
      const n = new Set(s[rowId] ?? []);
      if (n.has(pid)) n.delete(pid);
      else n.add(pid);
      return { ...s, [rowId]: n };
    });
    setVersion((v) => v + 1); // the greeting follows the picks, so the editor is told (Oct 28, 2026: Joshua ticked, CFA still greeted)
  };

  const itemsToSend = () =>
    firms
      .filter((f) => include.has(f.rowId) && !delivered(f.rowId) && !results[f.rowId]?.pending) // sent or queued already in this session: never twice (Royce, Oct 1, 2026); one that bounced for only some of its people was delivered too
      .map((f) => {
        const d = draftFor(f);
        return { rowId: f.rowId, toContactIds: [...(to[f.rowId] ?? [])], subject: d?.subject ?? "", html: d?.html ?? "", cc: ccList() };
      });

  // first click arms the launch and says what will go; the second click within ten seconds sends. Browser confirm dialogs
  // are blocked in some windows and left the button doing nothing (Carderock, Sep 16), so every stop is a visible note.
  const [armed, setArmed] = useState<number | null>(null);
  const launch = () => {
    commitEdit();
    const items = itemsToSend();
    if (!items.length) return setNote("Nothing to send: no firm is ticked, or the ticked firms were already sent.");
    if (!general) return setNote("The General email is still rendering. Give it a moment, or click 'reset to template'.");
    const noPeople = items.filter((i) => !i.toContactIds.length);
    if (noPeople.length) {
      // name the firms and jump to the first one: "1 firm has nobody picked" with the firm off screen looked like a stuck button (Aurea, Oct 14, 2026)
      const names = noPeople.map((i) => firms.find((f) => f.rowId === i.rowId)?.company ?? "a firm");
      setCurrent(noPeople[0].rowId);
      setTimeout(() => document.getElementById(`firm-${noPeople[0].rowId}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 0);
      return setNote(`Nobody picked at ${names.join(", ")}: use the ▾ on the firm to pick who gets it, or x to leave it out.`);
    }
    const at = followup && sendAt ? fromNyInput(sendAt) : null;
    if (followup && sendAt && !at) return setNote("That send time could not be read. Pick the day and time again, or clear it to send now.");
    if (!armed || Date.now() - armed > 10_000) {
      setArmed(Date.now());
      if (at) {
        // a time that has passed is refused by the server on the second click, with the reason
        const mins = Math.max(1, Math.round((items.length * gapS) / 60));
        return setNote(`Ready: ${items.length} follow-up${items.length === 1 ? "" : "s"} set for ${nyWhen(at)}, New York time. The first goes then and the rest follow one every ${gapS} seconds, about ${mins} minute${mins === 1 ? "" : "s"} for all of them. A firm that answers before then gets none. Click SCHEDULE again to confirm.`);
      }
      const chosenMb = files.filter((f) => chosenFiles.has(f.key)).reduce((t, f) => t + (f.size || 0), 0) / 1_000_000;
      const heavy = chosenMb >= 8 || files.some((f) => chosenFiles.has(f.key) && /\.xlsm$/i.test(f.name)) ? ` Heads up: ${chosenMb.toFixed(1)} MB of attachments${files.some((f) => chosenFiles.has(f.key) && /\.xlsm$/i.test(f.name)) ? " including a macro-enabled workbook" : ""}; recipient spam filters refuse heavy sends more often (one did on Oct 19, 2026). A refused email goes again on its own without attachments.` : "";
      setNote(`Ready: ${items.length} individual email${items.length === 1 ? "" : "s"}, one at a time (every ${gapS} seconds or longer, set by the attachments' size), ${chosenFiles.size} attachment${chosenFiles.size === 1 ? "" : "s"} each. Click LAUNCH again to send.${heavy}`);
      return;
    }
    setArmed(null);
    setNote(at ? `Scheduling ${items.length} for ${nyWhen(at)}…` : `Sending the first of ${items.length}${chosenFiles.size ? ", uploading its attachments" : ""}…`);
    setResults((s) => ({ ...s, ...Object.fromEntries(items.map((i) => [i.rowId, { ok: false, pending: true }])) }));
    start(async () => {
      try {
        const r = await launchAction(dealId, items, [...chosenFiles], mode, round, at ? at.toISOString() : null);
        if (!r.ok) {
          setResults((s) => Object.fromEntries(Object.entries(s).filter(([k, v]) => !(v.pending && items.some((i) => i.rowId === k)))));
          return setNote(r.reason);
        }
        applyStatus(r.status);
        if (r.status.scheduledFor) setSendAt("");
        else if (goingNow(r.status)) setLaunching(true);
        else router.refresh();
      } catch (e) {
        setNote(`Launch did not start: ${e instanceof Error ? e.message : String(e)}. Nothing was sent. Try again, or tell Claude what this says.`);
      }
    });
  };

  /** The launch as it stands: which firms are sent, queued or failed, and when the next one goes. */
  const applyStatus = (st: LaunchStatus) => {
    setResults(Object.fromEntries(st.rows.map((x) => [x.rowId, { ok: x.status === "SENT", error: x.status === "FAILED" || x.status === "BOUNCED" ? x.error ?? "failed" : undefined, pending: x.status === "QUEUED" || x.status === "SENDING", bounced: x.bounced, to: x.to, received: x.received }])));
    // a firm that went out (or is queued, or bounced for only some of its people) is unticked, so a later LAUNCH never sends it again
    const done = st.rows.filter((x) => x.status === "SENT" || x.status === "QUEUED" || x.status === "SENDING" || (x.status === "BOUNCED" && (x.received?.length ?? 0) > 0)).map((x) => x.rowId);
    if (done.length) setInclude((s) => { const n = new Set(s); for (const id of done) n.delete(id); return n.size === s.size ? s : n; });
    // people whose address bounced come off the firm's picks, so "send again" goes to someone else there
    const bouncedIds = new Set(firms.flatMap((f) => f.people.filter((p) => p.bounced || (st.rows.find((x) => x.rowId === f.rowId)?.bounced ?? []).includes(p.email.toLowerCase())).map((p) => p.id)));
    if (bouncedIds.size) setTo((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, new Set([...v].filter((id) => !bouncedIds.has(id)))])));
    const firmName = (rowId: string) => firms.find((f) => f.rowId === rowId)?.company ?? "a firm";
    // the firms nobody still there has the email at: bounced for everyone, everyone it reached has left, or failed
    const trouble = firms.filter((f) => { const r = st.rows.find((x) => x.rowId === f.rowId); return r && r.status !== "QUEUED" && r.status !== "SENDING" && needsResendRow(f, { ok: r.status === "SENT", error: r.error ?? undefined, bounced: r.bounced, to: r.to, received: r.received }); }).map((f) => { const r = st.rows.find((x) => x.rowId === f.rowId)!; return `${f.company} (${resendWhy(f, { ok: r.status === "SENT", error: r.error ?? undefined, bounced: r.bounced, to: r.to, received: r.received }) || r.status.toLowerCase()})`; });
    const held = st.heldUntil ? new Date(st.heldUntil) : null;
    // the server says when the next email goes (its clock); shown on this clock by the difference between the two
    const skew = Date.now() - new Date(st.serverNow).getTime();
    // another campaign from this mailbox goes first: no seconds countdown, the note says when this one starts
    const ahead = st.queued > 0 && !held ? st.ahead ?? null : null;
    const later = st.queued > 0 ? st.scheduledFor ?? null : null;
    setScheduledFor(later);
    setNextAt(st.queued > 0 && !held && !ahead && !later && st.nextAt ? new Date(st.nextAt).getTime() + skew : null);
    setGapS(Math.round(st.gapMs / 1000));
    setNote(
      later
        ? `${st.queued} follow-up${st.queued === 1 ? "" : "s"} set for ${nyWhen(later)}, New York time. ${st.queued === 1 ? "It goes" : "They go"} on ${st.queued === 1 ? "its" : "their"} own then, one every ${Math.round(st.gapMs / 1000)} seconds, whether or not this page is open. A firm that answers before then gets none. "Cancel scheduled follow-ups" takes ${st.queued === 1 ? "it" : "them"} back.`
        : st.queued > 0
        ? held
          ? `${st.sent} of ${st.total} sent · ${st.queued} waiting. Microsoft paused attachment uploads from your mailbox for a few minutes (too many megabytes in a short time); sending resumes on its own at ${held.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}. Nothing is lost; the server keeps going whether or not this page is open.`
          : ahead
            ? `${st.sent} of ${st.total} sent · ${st.queued} waiting their turn. Your mailbox sends one campaign at a time, so two never go out on top of each other: ${ahead.emails} email${ahead.emails === 1 ? "" : "s"} from ${ahead.name}${ahead.campaigns > 1 ? ` and ${ahead.campaigns - 1} other send${ahead.campaigns === 2 ? "" : "s"}` : ""} go first, and this one starts on its own at about ${new Date(new Date(ahead.startsAt).getTime() + skew).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}. The server keeps going if you leave or your laptop sleeps.`
          : `${st.sent} of ${st.total} sent · ${st.queued} to go. One email every ${Math.round(st.gapMs / 1000)} seconds (set by the attachments' size: Microsoft limits the megabytes a mailbox may upload per minute), so each lands as an individually sent email. The server keeps going if you leave or your laptop sleeps.`
        : `${st.sent} of ${st.total} sent.${trouble.length ? ` Needs resend, nobody still at the firm has it: ${trouble.join("; ")}. Click the red button on the firm (pick someone there with ▾ first if nobody is ticked).` : " Every firm has it."}`,
    );
  };
  const [nextAt, setNextAt] = useState<number | null>(null);
  const [gapS, setGapS] = useState<number>(12);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (nextAt == null) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [nextAt]);
  const countdown = nextAt != null ? Math.max(0, Math.ceil((nextAt - Date.now()) / 1000)) : null;
  void tick;
  // a launch that already ran (with something failed or bounced) shows its results when the page opens
  useEffect(() => {
    if (initialLaunch) applyStatus(initialLaunch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** One firm again: the email as it stands now, to the people picked for it (after a bounce, or a failure). */
  const sendAgain = (f: Firm) => {
    commitEdit();
    const d = draftFor(f);
    // only the people picked who have not had it: the colleague of someone who left, or someone else after a bounce (never twice to the rest)
    const ids = freshFor(f);
    if (!ids.length) {
      setPicker(f.rowId);
      return setNote(`Pick who at ${f.company} gets it first (▾), then click send again. Everyone ticked there already has it, bounced or left.`);
    }
    start(async () => {
      const r = await launchAction(dealId, [{ rowId: f.rowId, toContactIds: ids, subject: d?.subject ?? "", html: d?.html ?? "", cc: ccList() }], [...chosenFiles], mode, round);
      if (!r.ok) return setNote(r.reason);
      applyStatus(r.status);
      if (goingNow(r.status)) setLaunching(true);
    });
  };
  useEffect(() => {
    if (!launching) return;
    let live = true;
    const tick = async () => {
      const st = await pumpLaunchAction(dealId, mode).catch(() => null);
      if (!live || !st) return;
      applyStatus(st);
      if (!goingNow(st)) {
        setLaunching(false); // done, or all that is left waits for its set time
        if (st.queued === 0) router.refresh();
      }
    };
    const t = setInterval(tick, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launching, dealId]);

  const previewToMe = () => {
    commitEdit();
    const d = cur ? draftFor(cur) : general;
    if (!d?.html) return;
    const html = cur ? d.html : withoutName(d.html);
    start(async () => {
      const r = await previewToMeAction(dealId, { rowId: cur?.rowId ?? GENERAL, toContactIds: cur ? [...(to[cur.rowId] ?? [])] : [], subject: d.subject, html }, [...chosenFiles]);
      setNote(r.ok ? `Preview of the ${cur ? `${cur.company} email` : "General email (no name in the greeting)"} sent to your inbox.` : r.error ?? "Could not send the preview.");
    });
  };

  const revise = () => {
    commitEdit();
    const html = editor.current?.innerHTML ?? general?.html ?? "";
    if (!general || !html || !ask.trim()) return;
    start(async () => {
      const r = await reviseGeneralEmailAction(dealId, general.subject, html, ask, followup ? null : templateId, general.fields ?? null);
      if ("error" in r) return setNote(r.error);
      setGeneral((g) => ({ subject: r.subject, html: r.html, touched: true, fields: r.fields ?? g?.fields })); // a refreshed email brings its new baseline; otherwise the baseline stays so the revision is kept on refresh
      setVersion((v) => v + 1); // every firm follows the revised General email; a firm's own edits stay only where their blocks still match
      setAsk("");
      const moved = r.changes.length ? `Ticket updated: ${r.changes.join("; ")}. ` : "";
      setNote(hasMarker(r.html) ? `${moved}Revised. Every firm's email now follows this version.` : `${moved}Revised, but the greeting lost its name slot: each email will open with 'Hi there'. Reset to template if that is not what you want.`);
    });
  };

  const setSubject = (value: string) => {
    if (cur) {
      if (!general) return;
      setDrafts((s) => {
        const prev = s[cur.rowId];
        if (value === general.subject) {
          if (!prev) return s;
          const rest = { edits: prev.edits, touched: true as const };
          if (!prev.edits.length) { const n = { ...s }; delete n[cur.rowId]; return n; }
          return { ...s, [cur.rowId]: rest };
        }
        return { ...s, [cur.rowId]: { edits: prev?.edits ?? [], touched: true, subject: value, subjectBase: general.subject } };
      });
    } else setGeneral((g) => (g ? { subject: value, html: g.html, touched: true, fields: g.fields } : g));
  };

  // the newest model goes into the ticket, then the emails re-flow from it around the edits (Jonathan, Oct 26, 2026)
  const refreshLatest = () => {
    commitEdit();
    start(async () => {
      setNote("Reading the latest model into the ticket. A large workbook takes a minute or two...");
      const r = await refreshFromLatestAction(dealId);
      if ("error" in r) return setNote(r.error ?? "Could not refresh.");
      pendingNote.current = !r.model ? "No spreadsheet is on this deal, so nothing was re-read." : r.already ? `The ticket already took in ${r.model} (the latest model).` : r.changes.length ? `Ticket updated from ${r.model}: ${r.changes.join("; ")}.` : `Read ${r.model}: the ticket already had its figures.`;
      // a subject carrying the old ask takes the new one (the rest of the subject, edited or not, stays)
      if (r.askFrom && r.askTo && r.askFrom !== r.askTo) {
        const swap = (s: string) => s.split(r.askFrom!).join(r.askTo!);
        setGeneral((g) => (g && g.subject.includes(r.askFrom!) ? { ...g, subject: swap(g.subject) } : g));
        setDrafts((s) => Object.fromEntries(Object.entries(s).map(([k, d]) => [k, d.subject?.includes(r.askFrom!) ? { ...d, subject: swap(d.subject) } : d])));
      }
      setRefresh((n) => n + 1);
    });
  };

  const resetShown = () => {
    if (cur) {
      setDrafts((s) => {
        const n = { ...s };
        delete n[cur.rowId];
        return n;
      });
      setVersion((v) => v + 1);
    } else {
      setDrafts({});
      setReload((n) => n + 1);
    }
  };

  // font and size for the selected words (or what you type next). Size goes in as a span with a pt value, which Outlook honors; the browser's own size command only knows 1 to 7.
  const FONTS = ["Calibri", "Arial", "Georgia", "Tahoma", "Times New Roman", "Verdana"];
  const SIZES = ["9", "10", "11", "12", "14", "16", "18"];
  const [fontName, setFontName] = useState("Calibri");
  const [fontSize, setFontSize] = useState("11");
  // the paragraphs and bullets the selection touches (the one at the caret when nothing is selected); styling those
  // leaves the bold lead-ins and the rest of the inline markup exactly as the template had them
  const blocksInSelection = (): HTMLElement[] => {
    const root = editor.current;
    const sel = window.getSelection();
    if (!root || !sel || sel.rangeCount === 0) return [];
    const range = sel.getRangeAt(0);
    const blocks = [...root.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, h4")].filter((el) => range.intersectsNode(el) && !el.querySelector("p, li"));
    if (blocks.length) return blocks;
    let node: Node | null = range.startContainer;
    while (node && node !== root) {
      if (node instanceof HTMLElement && /^(P|LI|DIV|H[1-6])$/.test(node.tagName)) return [node];
      node = node.parentNode;
    }
    return root ? [root] : [];
  };
  const applyFontName = (name: string) => {
    setFontName(name);
    editor.current?.focus();
    for (const el of blocksInSelection()) el.style.fontFamily = `${name}, Arial, sans-serif`;
    commitEdit();
  };
  const applyFontSize = (pt: string) => {
    setFontSize(pt);
    editor.current?.focus();
    for (const el of blocksInSelection()) el.style.fontSize = `${pt}pt`;
    commitEdit();
  };
  // the toolbar shows the font and size at the caret
  const readCaretFont = () => {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    const el = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
    if (!el || !editor.current?.contains(el)) return;
    const cs = window.getComputedStyle(el);
    const fam = cs.fontFamily.split(",")[0].replace(/["']/g, "").trim();
    setFontName(FONTS.includes(fam) ? fam : "Calibri");
    const pt = Math.round((parseFloat(cs.fontSize) * 72) / 96).toString();
    setFontSize(SIZES.includes(pt) ? pt : "11");
  };

  // a firm's token: a straight tile, the same size as every other, in even columns (design cleanup, Dec 30, 2026: "straighter").
  // One fixed height, two lines, and neither line wraps: a long list of people is cut with "..." and shown whole on hover
  // (Jonathan, Dec 30, 2026: "make the boxes all the same height (narrower) and don't let them enlarge").
  const pill = (selected: boolean, on = true) => `flex h-[46px] items-start gap-0.5 overflow-hidden rounded-md border px-2 py-1 text-sm ${selected ? "border-sky-600 bg-sky" : on ? "border-line bg-paper" : "border-line bg-cream-50 opacity-60"}`;
  const tokenBtn = "flex h-6 min-w-6 shrink-0 items-center justify-center whitespace-nowrap rounded px-1 text-xs hover:bg-black/5";
  const saveLabel = saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "dirty" ? "Unsaved changes" : saved?.savedAt ? `Saved ${new Date(saved.savedAt).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "";

  // the order of the tokens is worked out here, after every piece of state it reads exists (it crashed the Follow ups page when it ran above the results state, Oct 1, 2026)
  const ordered = [...firms].sort((a, b) => (followup ? bucket(a) - bucket(b) : sendBucket(a) - sendBucket(b)));
  return (
    <div className="space-y-3 px-6 py-4">
      {/* recipients */}
      <div className="card">
        <div className="card-head">
          <span className="shrink-0">Recipients</span>
          <span className="min-w-0 flex-1 text-xs font-normal text-muted">
            Sending individually to {include.size} firm{include.size === 1 ? "" : "s"}. General is everyone&apos;s starting point; click a firm to see and tweak its own email; the arrow picks people; x leaves it out.
          </span>
          {saveLabel && <span className={`shrink-0 text-xs font-normal ${saveState === "dirty" ? "text-amber-700" : "text-muted"}`}>{saveLabel}</span>}
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-1.5 p-3">
          <div className={`${pill(current === GENERAL)} col-span-full !h-9 !items-center`}>
            <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setCurrent(GENERAL)} title="The email everyone gets, with no name in the greeting. Edit it once here.">
              <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-ink text-white">
                <PenLine className="h-3 w-3" />
              </span>
              <span className="font-medium">General</span>
              <span className="text-xs text-muted">{general?.touched ? "edited here, so every firm's email follows" : "the one email everyone gets; edit it once here"}</span>
            </button>
          </div>
          {ordered.map((f) => {
            const on = include.has(f.rowId);
            const chosen = f.people.filter((p) => (to[f.rowId] ?? new Set()).has(p.id));
            const res = results[f.rowId];
            const selected = current === f.rowId;
            return (
              <div key={f.rowId} id={`firm-${f.rowId}`} className="relative">
                <div style={tone(f, selected)} className={`${pill(selected, on)} ${res?.ok ? "border-emerald-500" : ""} ${shaded(f) && !on && !selected ? "opacity-60" : ""} ${selected ? "ring-2 ring-sky-600 ring-offset-1" : ""}`} title={shaded(f) ? (f.followupTo ? "Answered, passed or already followed up: left out unless you turn it on with +" : "No sent deal email on record for this firm: a follow-up cannot reply to it") : undefined}>
                  <button type="button" className="flex min-w-0 flex-1 items-start gap-2 text-left" onClick={() => setCurrent(f.rowId)} title={f.status >= 2 ? "Sent earlier; the + sends it again with the current email" : "Show this firm's email"}>
                    <span className="mt-0.5 shrink-0"><CompanyLogo domain={f.domain} name={f.company} size={18} /></span>
                    <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium leading-5" title={f.company}>{f.company}</span>
                    <span className="flex items-baseline gap-x-1.5 overflow-hidden whitespace-nowrap leading-4">
                    {res?.to?.length && !res.pending ? (
                      // who the email went to, the ones it bounced for struck through, and anyone picked since who has not had it (+ Colin)
                      <span className="min-w-0 truncate text-xs text-muted">
                        {res.to.map((p, i) => (
                          <span key={p.id}>
                            {i ? ", " : ""}
                            {f.people.find((x) => x.id === p.id)?.unsubscribed ? <span className="text-red-700 line-through" title={`${p.name} asked off our emails; the CRM never writes to them again`}>{p.name.split(" ")[0]}</span> : bouncedFor(f, p.id) ? <span className="text-red-700 line-through" title={`Bounced: ${p.email} did not get it`}>{p.name.split(" ")[0]}</span> : departedIds(f).has(p.id) ? <span className="text-red-700 line-through" title={`${p.name} got it, but has left ${f.company} (their firm wrote back saying so)`}>{p.name.split(" ")[0]}</span> : <span title={`Got it: ${p.email}`}>{p.name.split(" ")[0]}</span>}
                          </span>
                        ))}
                        {freshFor(f).map((id) => <span key={id} className="text-sky-700" title="Ticked; has not had this email yet">{` + ${f.people.find((x) => x.id === id)?.name.split(" ")[0] ?? ""}`}</span>)}
                      </span>
                    ) : (
                      <span className={`min-w-0 truncate text-xs ${chosen.length || !on ? "text-muted" : "text-red-700"}`} title={chosen.length > 2 ? chosen.map((p) => p.name).join(", ") : undefined}>{chosen.length ? chosen.map((p) => p.name.split(" ")[0]).join(", ") : f.unreached ? "" : "nobody picked"}</span>
                    )}
                    {draftFor(f)?.touched && !res && <span className="shrink-0 text-xs text-sky-700" title="This firm's email has its own edits on top of the General email">edited</span>}
                    {res && !res.pending && !needsResend(f) && <span className="shrink-0 text-xs text-emerald-700" title={res.bounced?.length || (res.to ?? []).some((p) => departedIds(f).has(p.id)) ? `Sent; someone still at ${f.company} has it. Struck through: ${resendWhy(f, res)}` : "Sent"}>sent</span>}
                    {res?.pending && <span className="shrink-0 text-xs text-sky-700">queued</span>}
                    {needsResend(f) && <span className="shrink-0 text-xs font-medium text-red-700" title={`Nobody still at ${f.company} has this email: ${resendWhy(f, res!)}`}>needs resend</span>}
                    {!followup && f.status >= 2 && !res && <span className="shrink-0 text-xs text-muted">{on ? "sending again" : "sent earlier"}</span>}
                    {followup && !res && <span className={`text-xs text-muted ${f.unreached || !f.followupTo ? "min-w-0 truncate" : "shrink-0"}`} title={f.unreached ? "Nobody there has it (bounced or left): send it again from Send deal" : undefined}>{f.unreached ? "nobody there has it (bounced or left): send it again from Send deal" : !f.followupTo ? "no sent email on record" : f.status === 2 ? `sent ${f.sentOn ? new Date(f.sentOn).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }) : "earlier"}, quiet` : f.status === 3 ? `followed up${(f.followups ?? 0) > 1 ? ` ${f.followups}x` : ""}, quiet` : f.status >= 7 ? (f.defaultContactIds.some((id) => f.people.find((p) => p.id === id)?.unsubscribed) ? "unsubscribed" : "passed") : "answered"}</span>}
                    {followup && res?.ok && <span className="shrink-0 text-xs text-muted">{round > 1 ? `follow-up ${round} sent` : "followed up"}</span>}
                    </span>
                    </span>
                  </button>
                  {(
                    <>
                      <button type="button" className={`${tokenBtn} text-muted`} onClick={() => setPicker(picker === f.rowId ? null : f.rowId)} title="Pick who at this firm gets it">
                        ▾
                      </button>
                      <button type="button" className={`${tokenBtn} text-muted`} onClick={() => setInclude((s) => { const n = new Set(s); if (n.has(f.rowId)) n.delete(f.rowId); else n.add(f.rowId); return n; })} title={on ? "Leave this firm out" : "Include this firm"}>
                        {on ? "×" : "+"}
                      </button>
                      {needsResend(f) && !launching && (
                        <button type="button" className={`${tokenBtn} font-medium text-red-700`} disabled={pending} onClick={() => sendAgain(f)} title={freshFor(f).length ? `Send this email to ${freshFor(f).map((id) => f.people.find((x) => x.id === id)?.name).join(", ")}` : `Pick someone at ${f.company} with ▾, then click here`}>
                          {freshFor(f).length ? `send to ${freshFor(f).map((id) => f.people.find((x) => x.id === id)?.name.split(" ")[0]).join(", ")}` : "send again"}
                        </button>
                      )}
                      {res && !res.pending && !launching && !needsResend(f) && freshFor(f).length > 0 && (
                        <button type="button" className={`${tokenBtn} text-sky-700`} disabled={pending} onClick={() => sendAgain(f)} title={`Send this email to ${freshFor(f).map((id) => f.people.find((x) => x.id === id)?.name).join(", ")} only; the people who got it are not sent it again`}>
                          {`send to ${freshFor(f).map((id) => f.people.find((x) => x.id === id)?.name.split(" ")[0]).join(", ")}`}
                        </button>
                      )}
                      {!launching && !(res && !res.pending && (needsResend(f) || freshFor(f).length > 0 || !res.ok && !delivered(f.rowId))) && (
                        <button type="button" className={`${tokenBtn} ${armedOne?.rowId === f.rowId ? "text-red-700" : "text-muted"}`} disabled={pending} onClick={() => sendOne(f)} title={`Send ${f.company} its email now, on its own (two clicks)`}>
                          <Send className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </>
                  )}
                </div>
                {picker === f.rowId && (
                  <div ref={pickerBox} className="absolute left-0 top-full z-20 mt-1 w-72 rounded-md border border-line bg-paper p-2 shadow-lg">
                    <div className="mb-1 text-xs text-muted">Who at {f.company} gets it; the star says who the greeting addresses (click anywhere else to close)</div>
                    {f.people.map((p) => (
                      <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-cream">
                        <input type="checkbox" className="accent-ink" checked={(to[f.rowId] ?? new Set()).has(p.id)} onChange={() => togglePerson(f.rowId, p.id)} />
                        <button type="button" className={`shrink-0 ${primariesFor(f).includes(p.id) ? "text-amber-500" : "text-line hover:text-amber-400"}`} title={primariesFor(f).includes(p.id) ? "Addressed to this person (click to unstar)" : "Address the greeting to this person too (several: Hi Dave/Jon)"} onClick={(e) => { e.preventDefault(); if (!(to[f.rowId] ?? new Set()).has(p.id)) togglePerson(f.rowId, p.id); togglePrimary(f.rowId, p.id); }}>
                          <Star className="h-3.5 w-3.5" fill={primariesFor(f).includes(p.id) ? "currentColor" : "none"} />
                        </button>
                        <span className="min-w-0 flex-1 truncate">
                          {p.name} <span className="text-xs text-muted">{p.title ?? p.email}</span>
                          {(p.bounced || (results[f.rowId]?.bounced ?? []).includes(p.email.toLowerCase())) && <span className="ml-1 text-xs text-red-700" title="The deal email to this address bounced; they have probably left">bounced</span>}
                          {p.unsubscribed && <span className="ml-1 text-xs text-red-700" title="They asked off our emails; the CRM never writes to them again">unsubscribed</span>}
                          {departedIds(f).has(p.id) && <span className="ml-1 text-xs text-amber-700" title="Their firm wrote that they have left">left</span>}
                        </span>
                      </label>
                    ))}
                    {f.people.length === 0 && <div className="text-xs text-red-700">Nobody with an email at this firm.</div>}
                  </div>
                )}
              </div>
            );
          })}
          {firms.length === 0 && <span className="col-span-full text-sm text-muted">No groups on this deal yet. Finalize the engagement letter first.</span>}
          <div className="col-span-full flex flex-wrap items-center gap-2 pt-1.5">
          <button type="button" className={`btn-secondary px-2.5 py-1 text-xs ${whoOpen ? "ring-1 ring-sky-600" : ""}`} onClick={() => setWhoOpen((o) => !o)} title="The people ticked across every firm, with what we hold on them; type a first name to save it on the contact">
            {whoOpen ? "Hide the recipients" : "Who is receiving this?"}
          </button>
          <div className="relative">
            <input value={addQ} onChange={(e) => searchAdd(e.target.value)} placeholder="Add a group…" className="input w-56 py-1 text-[13px]" title="Add a firm to this deal: it joins the progress report and gets a token here" />
            {addOpts.length > 0 && (
              <ul className="absolute left-0 z-20 mt-1 w-64 overflow-hidden rounded-md border border-line bg-paper shadow-lg">
                {addOpts.map((o) => (
                  <li key={o.id}>
                    <button type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-cream" onClick={() => addFirm(o)}>
                      {o.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          </div>
          {whoOpen && (
            <div className="col-span-full rounded-md border border-line bg-cream-50 px-3 py-2 text-sm">
              {(() => {
                const list = firms.filter((f) => include.has(f.rowId)).map((f) => ({ f, people: f.people.filter((p) => (to[f.rowId] ?? new Set<string>()).has(p.id)) })).filter((x) => x.people.length);
                const people = list.reduce((n, x) => n + x.people.length, 0);
                const noFirst = list.flatMap((x) => x.people).filter((p) => !firstNameOf(p)).length;
                const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }) : null);
                return (
                  <>
                    <div className="mb-1.5 flex flex-wrap items-baseline gap-x-3 text-xs text-muted">
                      <span className="font-semibold text-ink">{people} {people === 1 ? "person" : "people"} at {list.length} {list.length === 1 ? "firm" : "firms"}</span>
                      {noFirst > 0 && <span className="text-amber-700">{noFirst} with no first name on file: look them up and type it in, it is saved on the contact for every send after this</span>}
                    </div>
                    {list.length === 0 && <span className="text-xs text-muted">Nobody ticked yet.</span>}
                    <div className="grid gap-x-6 gap-y-1 md:grid-cols-2">
                      {list.map(({ f, people }) =>
                        people.map((p) => {
                          const first = firstNameOf(p);
                          const q = encodeURIComponent(`${p.name !== p.email ? p.name : p.email.split("@")[0]} ${f.company}`);
                          return (
                            <div key={p.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-line/60 py-1 leading-tight">
                              <span className="w-36 shrink-0 truncate text-xs text-muted" title={f.company}>{f.company}</span>
                              <input value={nameDraft[p.id] ?? first} onChange={(e) => { setNameDraft((s) => ({ ...s, [p.id]: e.target.value })); setNameSaved((s) => ({ ...s, [p.id]: false })); }} onBlur={(e) => saveFirstName(p, e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} placeholder="first name" className={`input w-28 py-0.5 text-sm ${first ? "" : "border-amber-400"}`} title="The first name the greeting uses; saved on the contact when you leave the box" />
                              <span className="font-medium">{p.lastName ?? (p.name !== p.email ? p.name : "")}</span>
                              {nameSaved[p.id] && <span className="text-[11px] text-emerald-700">saved</span>}
                              {p.title && <span className="text-xs text-muted">{p.title}</span>}
                              {/* the email opens a Google search of the address in a new tab, to find the person's name (Jonathan, Oct 29, 2026) */}
                              {/* the links in a row are out of the Tab order, so Tab goes from one first name to the next (Jonathan, Dec 8, 2026); they still click */}
                              <a tabIndex={-1} href={`https://www.google.com/search?q=${encodeURIComponent(p.email)}`} target="_blank" rel="noreferrer" className="text-xs text-sky-700 hover:underline" title="Search Google for this email address">{p.email}</a>
                              {p.phone && <span className="text-xs text-muted">{p.phone}</span>}
                              {p.linkedin ? (
                                <a tabIndex={-1} href={p.linkedin} target="_blank" rel="noreferrer" className="text-xs text-sky-700 hover:underline">LinkedIn</a>
                              ) : (
                                <a tabIndex={-1} href={`https://www.linkedin.com/search/results/people/?keywords=${q}`} target="_blank" rel="noreferrer" className="text-xs text-sky-700 hover:underline" title="Search LinkedIn for this person">look up</a>
                              )}
                              {when(p.lastActivityAt) && <span className="text-[11px] text-muted">last touch {when(p.lastActivityAt)}</span>}
                              {/* the rotation's turn (reach-rotation.ts, Dec 8, 2026): this person is next at a firm with no criteria that stayed quiet */}
                              {f.rotated?.contactId === p.id && f.rotated.quiet.length > 0 && (
                                <span className="text-[11px] text-violet-700" title="No criteria on file for this firm and no answer to an earlier reach out, so this reach out goes to the next person there. Tick someone else with the arrow on the firm's token if you prefer.">
                                  {f.rotated.quiet.some((q) => q.name === p.name) ? "back to them" : "next in line"}: no answer from {f.rotated.quiet.slice(0, 2).map((q) => `${q.name} (${when(q.at)})`).join(", ")}{f.rotated.quiet.length > 2 ? ` and ${f.rotated.quiet.length - 2} more` : ""}
                                </span>
                              )}
                              {(p.bounced || (results[f.rowId]?.bounced ?? []).includes(p.email.toLowerCase())) && <span className="text-xs text-red-700">bounced</span>}
                              {p.unsubscribed && <span className="text-xs text-red-700" title="They asked off our emails; the CRM never writes to them again">unsubscribed</span>}
                            </div>
                          );
                        }),
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      {/* attachments: only what the sponsor sent us on this deal, in three columns (PDFs, Excel, other; Jonathan, Oct 13, 2026),
          each column scrolling past five files so the window stays the same height */}
      <div className="card flex gap-4 px-4 py-2.5 text-sm">
        <div className="label mb-0 w-24 shrink-0 pt-0.5">Attachments</div>
        <div className="min-w-0 flex-1">
        {files.length === 0 && <span className="text-xs text-muted">{filesEmptyNote ?? "No files from the sponsor on this deal yet (they arrive through deals@)."}</span>}
        {files.length > 0 && (
          <div className="grid grid-cols-3 gap-x-5">
            {([["PDFs", (n: string) => /\.pdf$/i.test(n)], ["Excel", (n: string) => /\.(xlsx|xlsm|xls|csv)$/i.test(n)], ["Other", (n: string) => !/\.(pdf|xlsx|xlsm|xls|csv)$/i.test(n)]] as [string, (n: string) => boolean][]).map(([title, test]) => {
              const group = files.filter((f) => test(f.name));
              const ticked = group.filter((f) => chosenFiles.has(f.key)).length;
              return (
                <div key={title} className="min-w-0">
                  <div className="mb-1 text-xs font-medium text-ink-soft">
                    {title} <span className="font-normal text-muted">{group.length}{ticked ? ` · ${ticked} ticked` : ""}</span>
                  </div>
                  <div className="max-h-[7.25rem] space-y-0.5 overflow-y-auto pr-1">
                    {group.length === 0 && <div className="text-xs text-stone-400">none</div>}
                    {group.map((f) => (
                      <label key={f.key} className="flex cursor-pointer items-center gap-1.5 leading-tight" title={f.url ? `${f.name}\nTick it to attach it. Drag it to your desktop, a folder or an Outlook email.` : f.name} {...(f.url ? fileDrag(f.name, f.url) : {})}>
                        <input type="checkbox" className="shrink-0 accent-ink" checked={chosenFiles.has(f.key)} onChange={() => setChosenFiles((s) => { const n = new Set(s); if (n.has(f.key)) n.delete(f.key); else n.add(f.key); return n; })} />
                        <FileIcon name={f.name} />
                        <span className="min-w-0 truncate">{f.name}</span>
                        {f.url && (
                          <a href={f.url} target="_blank" rel="noreferrer" className="shrink-0 text-muted hover:text-ink" title="See this file before you send it (opens in a new tab)" onClick={(e) => e.stopPropagation()}>
                            <Eye className="h-3.5 w-3.5" />
                          </a>
                        )}
                        <span className="shrink-0 text-[11px] text-muted">{f.size >= 1_000_000 ? `${(f.size / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1000))} KB`}</span>
                        {addFilesTo && f.removeId && (
                          <button type="button" className="shrink-0 text-muted hover:text-red-700" title="Remove this file from this reach out (the brochure stays)" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void removeFile(f); }}>
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {/\.xlsm$/i.test(f.name) && <span className="shrink-0 text-[11px] text-amber-700" title="A macro-enabled workbook is what mail filters most often refuse as a virus (npreitcorp.com's Mimecast, Oct 19, 2026). Save the model as .xlsx, or leave it out and send it on request.">macros: filters often refuse</span>}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {addFilesTo && (
          <div className={files.length ? "mt-2 border-t border-line pt-2" : "mt-1.5"}>
            <ReachFileAdd dealId={addFilesTo} have={files.map((f) => f.name)} onAdded={(f) => { setFileNote(null); setAddedFiles((a) => [...a, f]); setChosenFiles((s) => new Set(s).add(f.key)); }} />
            {fileNote && <div className="mt-1 text-xs text-red-700">{fileNote}</div>}
          </div>
        )}
        </div>
      </div>

      {/* the template: the General email is that exact template with the deal's facts filled in (a follow-up has no template: one line above the quoted deal email) */}
      {!followup && <div className="card px-4 py-2.5 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <span className="label mb-0 w-24 shrink-0">Template</span>
          <span className="ml-1 font-medium">{templates.find((t) => t.id === templateId)?.name ?? "none chosen yet"}</span>
          <button type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setPickOpen((o) => !o)}>
            {pickOpen ? "Close" : "Change template"}
          </button>
          <span className="text-xs text-muted">The email below is this template with the deal filled in; every firm's copy follows it.</span>
          <a href="/templates" className="ml-auto text-xs text-sky-700 hover:underline">
            Edit templates
          </a>
        </div>
        {pickOpen && (
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTemplateId(t.id);
                  setDrafts({});
                  setPickOpen(false);
                }}
                className={`rounded-md border px-3 py-2 text-left text-sm ${t.id === templateId ? "border-sky-600 bg-sky font-medium" : "border-line bg-paper hover:bg-cream"}`}
              >
                {t.name}
              </button>
            ))}
            {templates.length === 0 && <div className="text-xs text-muted">No deal templates yet. Add one under Templates.</div>}
          </div>
        )}
      </div>}
      {followup && (
        <div className="card px-4 py-2.5 text-sm text-muted">
          {round > 1 ? <><b>Final follow-up (round {round}).</b> It goes to the firms still quiet after follow-up {round - 1}, as a <b>reply all</b> on that follow-up, so the whole thread sits quoted underneath. The line below is written above it, with the person&apos;s first name.</> : <>Each follow-up goes out as a <b>reply all</b> on the deal email that firm was sent, so the original sits quoted underneath and the thread stays one. The line below is written above it, with the person&apos;s first name. Firms with no sent email on record are shaded and cannot be followed up here.</>}
          {" "}A firm turned on with + gets the next round it has not had; never two follow-ups to one firm within two days.
        </div>
      )}

      {/* the email: General (with the ask-the-CRM box alongside), or the selected firm's */}
      <div className={cur ? "" : "grid grid-cols-[260px_1fr] gap-4"}>
        {!cur && (
          <div className="sticky top-4 self-start">
            <div className="card p-3">
              <div className="mb-1 flex items-start gap-1.5 text-sm font-semibold leading-5">
                <PenLine className="mt-0.5 h-4 w-4 shrink-0" /> Ask the CRM to change this email
              </div>
              <p className="mb-2 text-xs text-muted">Say what to change and Claude rewrites the General email. Every firm&apos;s email follows.</p>
              <textarea
                value={ask}
                onChange={(e) => setAsk(e.target.value)}
                rows={5}
                placeholder="e.g. emphasize the business plan more, shorten the sponsor background, lead with the yield on cost"
                className="input min-h-[110px] w-full resize-y py-1.5 text-sm"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    revise();
                  }
                }}
              />
              <button type="button" className="btn-primary mt-2 w-full justify-center" disabled={pending || !general || !ask.trim()} onClick={revise}>
                {pending ? "Working…" : "Revise"}
                <ClaudeMark />
              </button>
              <p className="mt-2 text-[11px] text-muted">Enter sends. Shift+Enter for a new line.</p>
            </div>
          </div>
        )}
        <div className="card min-w-0">
          {followup && cur && (
            <div className="border-b border-line bg-cream-50 px-4 py-2">
              <div className="mb-1 text-xs font-semibold text-muted">Replying all on this email, the deal email {cur.company} was sent</div>
              {cur.sentEmail ? (
                <ul className="divide-y divide-line rounded-md border border-line bg-paper">
                  <EmailRow e={cur.sentEmail} />
                </ul>
              ) : (
                <div className="text-xs text-red-700">No sent deal email on record for {cur.company}: a follow-up cannot be sent from here.</div>
              )}
            </div>
          )}
          <div className="card-head font-normal">
            <div className="flex min-w-0 items-center gap-2">
              {cur ? <CompanyLogo domain={cur.domain} name={cur.company} size={18} /> : <PenLine className="h-4 w-4" />}
              <span className="shrink-0 font-semibold">{cur ? `${followup ? "Follow-up to" : "Email to"} ${cur.company}` : followup ? "General follow-up" : "General email"}</span>
              {cur ? (
                <span className="text-xs text-muted">to {cur.people.filter((p) => (to[cur.rowId] ?? new Set()).has(p.id)).map((p) => p.email).join(", ") || "nobody picked"}</span>
              ) : (
                <span className="text-xs text-muted">no name in the greeting; each firm gets this with its starred people&apos;s first names, and every edit here reaches every firm</span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-3 whitespace-nowrap">
              {!cur && (
                <button type="button" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline disabled:opacity-50" onClick={refreshLatest} disabled={pending || rendering} title="Read the newest model on the deal into the ticket, then update the figures in this email. Paragraphs you edited keep your wording; any whose figures changed are named so you can check them.">
                  refresh from latest info
                  <ClaudeMark />
                </button>
              )}
              {shown?.touched && (
                <button type="button" className="text-xs text-muted hover:underline" onClick={resetShown}>
                  {cur ? "back to the General email" : "reset to template"}
                </button>
              )}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center gap-2 text-sm">
              <span className="w-14 shrink-0 text-xs font-medium text-muted">Cc</span>
              <input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Copied on every firm's email, e.g. aviel@rjlcapadvisors.com" className="input py-1" />
              {team.filter((t) => !ccList().some((x) => x.toLowerCase() === t.email.toLowerCase())).map((t) => (
                <button key={t.email} type="button" className="chip shrink-0 border border-line bg-paper text-[11px] hover:bg-cream" onClick={() => setCc((v) => (v.trim() ? `${v.trim().replace(/[,;]$/, "")}, ${t.email}` : t.email))} title={`Copy ${t.name}`}>
                  + {t.name.split(" ")[0]}
                </button>
              ))}
            </div>
            <div className="mb-2 flex items-center gap-2 text-sm">
              <span className="w-14 shrink-0 text-xs font-medium text-muted">Subject</span>
              <input value={shown?.subject ?? ""} onChange={(e) => setSubject(e.target.value)} className="input py-1" />
            </div>
            <div className="overflow-hidden rounded-md border border-line-strong bg-white focus-within:border-sky-600">
              <div className="flex items-center gap-0.5 border-b border-line bg-cream-50 px-2 py-1">
                {(
                  [
                    ["bold", "Bold", Bold],
                    ["italic", "Italic", Italic],
                    ["underline", "Underline", Underline],
                    ["insertUnorderedList", "Bulleted list", List],
                    ["insertOrderedList", "Numbered list", ListOrdered],
                  ] as const
                ).map(([c, title, Icon]) => (
                  <button
                    key={c}
                    type="button"
                    title={title}
                    className="btn-ghost h-7 w-7 p-0"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      editor.current?.focus();
                      document.execCommand(c);
                      commitEdit();
                    }}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                ))}
                <select value={fontName} onChange={(e) => applyFontName(e.target.value)} onMouseDown={(e) => e.stopPropagation()} className="ml-2 h-7 rounded border border-line-strong bg-white px-1 text-xs" title="Font">
                  {FONTS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select value={fontSize} onChange={(e) => applyFontSize(e.target.value)} className="h-7 rounded border border-line-strong bg-white px-1 text-xs" title="Size (pt)">
                  {SIZES.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
                <span className="ml-auto text-[11px] text-muted">Calibri 11 unless you change it here</span>
              </div>
              <div
                ref={editor}
                contentEditable
                suppressContentEditableWarning
                onBlur={() => {
                  dropBlankLines();
                  commitEdit();
                }}
                onInput={commitEdit}
                onKeyUp={readCaretFont}
                onMouseUp={readCaretFont}
                className="send-email min-h-[420px] p-4 text-[11pt] outline-none [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mb-[10pt] [&_p]:mt-0 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-[10pt] [&_li]:mb-0 [&_li_p]:m-0"
                style={{ fontFamily: "Calibri, Arial, sans-serif" }}
              />
            </div>
            {rendering && <div className="mt-1 text-xs text-muted">Rendering…</div>}
          </div>
        </div>
      </div>

      {/* actions */}
      <div className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 text-sm text-muted">
          {note ?? `${itemsToSend().length} ${followup ? "follow-up" : "email"}${itemsToSend().length === 1 ? "" : "s"} ready. Each firm gets the General ${followup ? "follow-up as a reply all on its deal email" : "email with its person's name"}, the ${chosenFiles.size} attachment${chosenFiles.size === 1 ? "" : "s"} ticked above and your signature.`}
          {countdown != null && launching && <span className="ml-2 tabular-nums text-ink">{countdown > 0 ? `next in ${countdown}s` : "sending now…"}</span>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 [&_.btn-primary]:whitespace-nowrap [&_.btn-secondary]:whitespace-nowrap">
          {followup && !launching && !scheduledFor && (
            <label className="flex items-center gap-1.5 text-xs text-muted" title="Leave empty to send now. With a day and time, the follow-ups wait and go on their own then, the first at that minute and the rest one after another. The time is New York time wherever you are.">
              Send at
              <input type="datetime-local" value={sendAt} onChange={(e) => { setSendAt(e.target.value); setArmed(null); }} className="input w-52 py-1 text-xs" />
              <span>New York time</span>
            </label>
          )}
          {(launching || scheduledFor) && (
            <button
              type="button"
              className="btn-secondary border-red-600 text-red-700"
              disabled={pending}
              title={scheduledFor ? "Takes the scheduled follow-ups back: none of them goes out." : "Nothing more goes out of this launch; what was sent stays sent. Use it when an old launch is stuck or no longer wanted."}
              onClick={() =>
                start(async () => {
                  const wasSet = Boolean(scheduledFor) && !launching;
                  const r = await cancelLaunchAction(dealId, mode);
                  applyStatus(r.status);
                  setLaunching(false);
                  if (wasSet) return setNote(`Scheduled follow-ups cancelled: ${r.ended} will not go out. Nothing was sent.`);
                  setNote(`Launch ended: ${r.ended} email${r.ended === 1 ? "" : "s"} that had not gone out ${r.ended === 1 ? "was" : "were"} cancelled. ${r.status.sent} of ${r.status.total} had been sent.`);
                })
              }
            >
              {scheduledFor ? "Cancel scheduled follow-ups" : "End this launch"}
            </button>
          )}
          {!launching && Object.values(results).some((r) => !r.ok && !r.pending) && (
            <button
              type="button"
              className="btn-secondary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await retryFailedAction(dealId, mode);
                  if (!r.ok) return setNote(r.reason);
                  applyStatus(r.status);
                  if (goingNow(r.status)) setLaunching(true);
                })
              }
            >
              Retry failed ({Object.values(results).filter((r) => !r.ok && !r.pending).length})
            </button>
          )}
          <button type="button" className="btn-secondary" disabled={pending || !shown?.html} onClick={previewToMe} title={cur ? "Emails you the exact message this firm would get" : "Emails you the General email, with no name in the greeting"}>
            Send preview email to me
          </button>
          <button type="button" className={`btn-secondary ${cur && armedOne?.rowId === cur.rowId ? "border-red-600 text-red-700" : ""}`} disabled={pending || launching || !cur} onClick={() => cur && sendOne(cur)} title={cur ? `Send ${cur.company} its ${followup ? "follow-up" : "email"} now, on its own (two clicks); try a few this way before the launch` : "Click a firm's token first"}>
            {cur && armedOne?.rowId === cur.rowId ? `Send this one: click again (${cur.company})` : "Send this one"}
          </button>
          <button type="button" className="btn-primary px-5" disabled={pending || launching} onClick={launch}>
            {pending ? "Working…" : launching ? "Sending…" : armed && Date.now() - armed <= 10_000 ? (followup ? (sendAt ? "SCHEDULE FOLLOW-UPS: click again" : "SEND FOLLOW-UPS: click again") : "LAUNCH: click again to send") : followup ? (sendAt ? "SCHEDULE FOLLOW-UPS" : "SEND FOLLOW-UPS") : "LAUNCH"}
          </button>
        </div>
      </div>
    </div>
  );
}
