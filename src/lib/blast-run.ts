/**
 * A blast goes out in runs (Dec 9, 2026). The first blast was 5,303 people: Resend's free plan refused all but none of it
 * ("daily_quota_exceeded") and 3,100 people were marked failed batch after batch; then the live site ended the request at its
 * five-minute limit part way through the rest, leaving the blast "sending" with nobody sending it. So:
 *   - a run works for BLAST_RUN_MS and then stops cleanly; the send page asks for the next run until nobody is left;
 *   - a refusal that the next batch would meet too (a quota, the key, the domain) stops the run and leaves people waiting;
 *   - when it is not known whether Resend took a batch (their server failed, the line dropped), those people are held, not
 *     sent again, until Resend's own list says whether it has their email.
 * Pure, so it is tested without a database.
 */
export const BLAST_RUN_MS = 200_000;

export type BatchFailure =
  | { kind: "refused"; why: string } // nothing was sent; the same would happen to the next batch: stop, people stay waiting
  | { kind: "busy" } // too many requests this second: wait and try the same batch once more
  | { kind: "unsure"; why: string } // Resend may or may not have taken it: hold these people, stop
  | { kind: "bad" }; // something in this batch itself: send its people one at a time

/** What a failed batch call means, from the error sendBatch throws ("Resend batch 429: {...}"). */
export function batchFailure(message: string): BatchFailure {
  const status = Number(/Resend(?: batch)? (\d{3})/.exec(message)?.[1] ?? 0);
  if (status === 429) {
    if (/daily_quota/.test(message)) return { kind: "refused", why: "Resend's daily sending limit was reached. Nobody in line was emailed; send again tomorrow or once the Resend plan allows more." };
    if (/monthly_quota/.test(message)) return { kind: "refused", why: "Resend's monthly sending limit was reached. Nobody in line was emailed; send again once the Resend plan allows more." };
    return { kind: "busy" };
  }
  if (status === 401 || status === 403) return { kind: "refused", why: "Resend would not accept the send (the key or the sending domain). Nobody in line was emailed." };
  if (status >= 500 || status === 0) return { kind: "unsure", why: "Resend did not answer, so it is not known whether it took the last batch. Those people are held and are not emailed again until checked." };
  return { kind: "bad" };
}

/** Where the blast stands after a run. Out of time with people still in line: still sending, the next run carries on. */
export function statusAfterRun(x: { left: number; held: number; failed: number; stopped: boolean }): "SENDING" | "PARTIAL" | "SENT" {
  if (x.left > 0) return x.stopped ? "PARTIAL" : "SENDING";
  return x.held > 0 || x.failed > 0 ? "PARTIAL" : "SENT";
}

/** One line for the send page after a run. */
export function runNote(r: { sent: number; failed: number; skipped: number; left: number; held: number; stopped: string | null }): string {
  const n = (x: number) => x.toLocaleString("en-US");
  const parts = [`Sent ${n(r.sent)}`];
  if (r.failed) parts.push(`${n(r.failed)} failed`);
  if (r.skipped) parts.push(`${n(r.skipped)} skipped`);
  if (r.left) parts.push(`${n(r.left)} still to go`);
  if (r.held) parts.push(`${n(r.held)} held`);
  return `${parts.join(", ")}.${r.stopped ? ` ${r.stopped}` : ""}`;
}

/**
 * Is this server the live site? A blast's pictures and its unsubscribe link point back at the CRM by APP_URL. On Dec 9, 2026
 * a preview server on the laptop (APP_URL http://localhost:3000) picked up the live blast from a dashboard load and sent a
 * batch of 100 whose pictures and unsubscribe link were dead. A server that is not the live site never sends a blast or a
 * follow-up, whatever asks it to.
 */
export function sendsFromLiveSite(appUrl: string | undefined): boolean {
  try {
    const u = new URL(appUrl ?? "");
    return u.protocol === "https:" && !/^(localhost$|127\.|0\.0\.0\.0$|\[)/.test(u.hostname) && !u.hostname.endsWith(".local");
  } catch {
    return false;
  }
}

export const NOT_LIVE = "This server is not the live site (its APP_URL is not the site's address), so the pictures and the unsubscribe link in the email would be dead. Blasts are sent from the live site only.";

/** The note logged on a contact who unsubscribes by the link. The blast numbers count it, so the words live in one place. */
export const UNSUBSCRIBED_NOTE = "Unsubscribed from email via link";

/** Subjects of automatic replies (out of office): mail from the person's mailbox, not from the person. Matched without regard to case. */
export const AUTO_REPLY = "^\\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office)";

/**
 * Follow-ups go out on weekdays, 9 AM to 5 PM in New York, never on a holiday (Jonathan, Dec 28, 2026). Before, they went
 * whenever a run happened: 400 at 8 AM, more whenever a page was opened, which on one blast put them at 11 PM on Dec 24 and
 * 8 AM on Christmas Day, two to seven days after the day they were due. Now every follow-up due is sent the day it is due,
 * in business hours; one that falls due in the evening or on a weekend goes at 9 the next working morning.
 */
export function followUpWindowOpen(at: Date): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(at).map((x) => [x.type, x.value]));
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  const hour = Number(p.hour);
  if (hour < 9 || hour >= 17) return false;
  return !usHoliday(Number(p.year), Number(p.month), Number(p.day));
}

/** The six days nobody reads a follow-up: New Year's Day, Memorial Day, July 4, Labor Day, Thanksgiving, Christmas Day. */
export function usHoliday(year: number, month: number, day: number): boolean {
  if ((month === 1 && day === 1) || (month === 7 && day === 4) || (month === 12 && day === 25)) return true;
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 Sunday
  if (month === 5 && dow === 1 && day > 24) return true; // the last Monday of May
  if (month === 9 && dow === 1 && day <= 7) return true; // the first Monday of September
  return month === 11 && dow === 4 && day >= 22 && day <= 28; // the fourth Thursday of November
}

/** The line a follow-up opens with, above the email it follows. */
export const followUpNudge = (step: number) => (step === 1 ? "Following up on my note below in case it got buried." : "Circling back once more on the note below.");
