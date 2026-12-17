"use client";

import { useState, useTransition } from "react";
import { fromNyInput, nyInput } from "@/lib/format";
import { useRouter } from "next/navigation";
import { cancelScheduleAction, scheduleBlastAction, sendBlastNowAction, sendTestBlastAction, settleHeldBlastAction } from "../actions";

type Stats = { total: number; pending: number; held: number; sent: number; opened: number; replied: number; unsubscribed: number; bounced: number; failed: number; skipped: number; followUps: number };

/**
 * The blast's controls: numbers at a glance, schedule or send now, a test to yourself. A big blast goes out in runs of a few
 * minutes (the live site ends a request at five): Send now keeps asking for the next run until nobody is left, and a blast
 * left part way (the page was closed) offers "Keep sending". People held mid-send are checked against Resend, never resent blind.
 */
export function BlastPanel({ campaignId, status, scheduledAt, followUpDays, stats, myEmail }: { campaignId: string; status: string; scheduledAt: string | null; followUpDays: string | null; stats: Stats; myEmail: string | null }) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [at, setAt] = useState(() => (scheduledAt ? nyInput(scheduledAt) : ""));
  const router = useRouter();
  const done = () => {
    router.refresh();
  };
  const sendAll = () =>
    start(async () => {
      // one run after another; forty runs is far more than any list needs and stops a loop that is getting nowhere
      for (let run = 0; run < 40; run++) {
        const r = await sendBlastNowAction(campaignId);
        setNote(r.note);
        setLeft(r.more ? r.left : null);
        router.refresh();
        if (!r.more) break;
      }
    });
  const tile = (label: string, n: number, tone = "") => (
    <div className={`rounded-md border border-line px-3 py-2 ${tone}`}>
      <div className="text-lg font-semibold leading-tight">{n.toLocaleString()}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </div>
  );
  const localAt = scheduledAt ? new Date(scheduledAt).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
  const working = pending && left !== null ? `Sending… ${left.toLocaleString()} to go. Keep this page open.` : pending ? "Working…" : null;
  return (
    <div className="mx-8 mt-6 space-y-3">
      <div className="grid grid-cols-4 gap-2 md:grid-cols-8">
        {tile("recipients", stats.total)}
        {tile("pending", stats.pending)}
        {tile("sent", stats.sent, "bg-sky-50")}
        {tile("opened", stats.opened)}
        {tile("replied", stats.replied, "bg-emerald-50")}
        {tile("follow-ups", stats.followUps)}
        {tile("unsubscribed", stats.unsubscribed)}
        {tile("bounced / failed", stats.bounced + stats.failed)}
      </div>
      <div className="card flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
        {status === "SCHEDULED" && localAt ? (
          <>
            <span>
              Scheduled for <b>{localAt}</b>
            </span>
            <button type="button" className="btn-secondary" disabled={pending} onClick={() => start(async () => { await cancelScheduleAction(campaignId); setNote("Schedule cancelled; the blast is a draft again."); done(); })}>
              Cancel schedule
            </button>
          </>
        ) : status === "DRAFT" || status === "PARTIAL" ? (
          <>
            <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="input w-56 py-1" />
            <button type="button" className="btn-secondary" disabled={pending || !at} onClick={() => start(async () => { const moment = fromNyInput(at); if (!moment) return; await scheduleBlastAction(campaignId, moment.toISOString()); setNote("Scheduled."); done(); })}>
              Schedule
            </button>
            <button type="button" className="btn-primary" disabled={pending || stats.pending === 0} onClick={() => { if (window.confirm(`Send now to ${stats.pending.toLocaleString()} people?`)) sendAll(); }}>
              {working ?? `Send now to ${stats.pending.toLocaleString()}`}
            </button>
          </>
        ) : status === "SENDING" && stats.pending > 0 ? (
          <>
            <span className="text-muted">{pending ? "" : `Part way: ${stats.pending.toLocaleString()} people are still in line.`}</span>
            <button type="button" className="btn-primary" disabled={pending} onClick={sendAll}>
              {working ?? `Keep sending to ${stats.pending.toLocaleString()}`}
            </button>
          </>
        ) : (
          <span className="text-muted">{status === "SENDING" ? "Sending…" : "Sent."}</span>
        )}
        <span className="ml-auto text-xs text-muted">Follow-ups: {followUpDays ? `day ${followUpDays.split(",").map((x) => x.trim()).join(" and day ")} to anyone who has not replied` : "none"}</span>
        {myEmail && (
          <button type="button" className="btn-soft" disabled={pending} onClick={() => start(async () => { await sendTestBlastAction(campaignId); setNote(`Test sent to ${myEmail}.`); })}>
            Send a test to me
          </button>
        )}
      </div>
      {stats.held > 0 && !(pending && left !== null) && !(status === "SENDING" && stats.pending > 0) && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>
            <b>{stats.held.toLocaleString()} held.</b> A send to them was interrupted, so it is not known whether their email went. They are not emailed again until checked.
          </span>
          <button type="button" className="btn-secondary" disabled={pending} onClick={() => start(async () => { setNote(await settleHeldBlastAction(campaignId)); done(); })}>
            Check them with Resend
          </button>
        </div>
      )}
      {note && <div className="text-sm text-muted">{note}</div>}
    </div>
  );
}
