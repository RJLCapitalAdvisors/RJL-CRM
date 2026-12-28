import { prisma } from "@/lib/db";
import { AWAITING_RESPONSE } from "@/lib/tracker";
import { ccFor, withSenderSignature } from "@/lib/sender";
import { graph, graphConfigured } from "@/lib/graph";
import { logActivity } from "@/lib/activity";
import { toJson } from "@/lib/taxonomy";
import { advance, chosenFiles, dealFiles, FAQ_KEY, sendMessage, sendReplyAll, type LaunchItem } from "@/lib/send-deal";

/**
 * LAUNCH, paced like a person: one deal email every LAUNCH_GAP_MS from a mailbox, so thirty firms get thirty
 * individually sent emails over fifteen minutes instead of a burst that spam filters flag. The emails sit in a
 * queue (DealLaunch); a pump sends whatever is due. The database's minute scheduler (pg_cron on Supabase) calls the pump
 * route every minute and each run lasts under a minute, so a launch goes on by itself with the page closed and the
 * laptop shut, and two minute runs never overlap. The Send deal page's poll sends what is due while it is open, so the
 * countdown and the send agree to the second. Any number of pumps cannot burst: the claim checks the pacing in the database.
 */
export const LAUNCH_GAP_MS = 12_000; // Oct 1, 2026: twelve seconds (Microsoft allows thirty a minute); heavy attachments still pace by size below
/**
 * Microsoft throttles attachment uploads per mailbox ("Application is over its IncomingBytes limit", HTTP 429): on
 * Sep 16 the Gateway launch carried 9.9 MB per email and 13 of 28 failed after the first fifteen went out. So the gap
 * between two emails also grows with what they carry (about 40 MB of attachments per five minutes), and a throttled
 * email goes back in the queue with a wait instead of failing.
 */
const BYTES_PER_WINDOW = 40 * 1024 * 1024;
const WINDOW_MS = 5 * 60_000;
const MAX_ATTEMPTS = 8;
export const gapForBytes = (bytes: number) => Math.max(LAUNCH_GAP_MS, Math.ceil((bytes / BYTES_PER_WINDOW) * WINDOW_MS));
const isThrottle = (msg: string) => /\b429\b|throttl|IncomingBytes|TooManyRequests|MailboxConcurrency/i.test(msg);
// Exchange sometimes loses the draft between creating it and uploading a file ("ErrorItemNotFound", Leste on Mila + Alma, Sep 28, 2026): worth another go
const isPassing = (msg: string) => /ErrorItemNotFound|\b50[234]\b|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up|ServiceUnavailable|InternalServerError/i.test(msg);
// Oct 26, 2026 (Millerville, 9.3 MB per email): five minutes was not enough for the upload allowance to come back; ten per attempt, half an hour at most
const backoffMs = (attempt: number) => Math.min(30, 10 * attempt) * 60_000;
const bytesOf = (src: Awaited<ReturnType<typeof chosenFiles>>) => (src ? src.atts.reduce((t, a) => t + ((a as { size?: number }).size ?? (a as { _bytes?: Uint8Array })._bytes?.byteLength ?? 0), 0) : 0);

export type LaunchStatus = { total: number; sent: number; failed: number; bounced: number; queued: number; nextInMs: number; nextAt: string | null; serverNow: string; gapMs: number; heldUntil: string | null; scheduledFor?: string | null; ahead?: LaunchAhead | null; rows: LaunchRowStatus[] };
/**
 * A send set for a later time (Jonathan, Dec 18, 2026: "send follow ups that hit the mailbox on Monday at 11"). The rows are
 * queued at once with `scheduledFor`; until that moment they are in nobody's line: the pump does not see them, they hold up no
 * other campaign from the mailbox, and the minute scheduler stays quiet. From that moment they are ordinary queued emails.
 */
export const dueNow = () => ({ OR: [{ scheduledFor: null }, { scheduledFor: { lte: new Date() } }] });
/** The soonest and the furthest a send may be set for. */
export const SCHEDULE_MIN_MS = 2 * 60_000;
export const SCHEDULE_MAX_MS = 30 * 86_400_000;
/** The time asked for, when it can be kept: at least two minutes out, at most thirty days. Otherwise why not. */
export function scheduleTime(iso: string | null | undefined, now = Date.now()): { at: Date } | { error: string } | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { error: "That send time could not be read. Pick the day and time again." };
  if (at.getTime() < now + SCHEDULE_MIN_MS) return { error: "That send time has passed or is a minute away. Pick a later time, or clear the time to send now." };
  if (at.getTime() > now + SCHEDULE_MAX_MS) return { error: "That send time is more than thirty days out. Pick a nearer one." };
  return { at };
}
/** Another campaign on the same mailbox goes first: how many of its emails are left, what it is, and about when this one starts. */
export type LaunchAhead = { emails: number; campaigns: number; name: string; startsAt: string };
/**
 * One firm's launch: the latest attempt's status, and across this week's sends to it who it went to and who it bounced for
 * (Jonathan, Oct 27, 2026: "it only bounced to one of the people. Could we specify in the list of recipients which one bounced?").
 * received: the people it reached (sent to, not bounced); empty when it bounced for everyone.
 */
export type LaunchRowStatus = { rowId: string; status: string; error: string | null; bounced?: string[]; to?: { id: string; name: string; email: string }[]; received?: string[] };

/** The attachment bytes an email will carry, from the files' recorded sizes (no download): the pacing gap is set from this when the email is queued. */
export async function attachmentBytes(dealId: string, keys: string[] | undefined): Promise<number> {
  const files = await dealFiles(dealId).catch(() => []);
  const picked = keys ? files.filter((f) => keys.includes(f.key)) : files.filter((f) => f.key !== FAQ_KEY);
  return picked.reduce((t, f) => t + (f.key === FAQ_KEY ? 150_000 : f.size || 0), 0);
}

const BOUNCE_PREFIX = /^(?:(?:re|fw|fwd)\s*:\s*)?(?:undeliverable|undelivered(?: mail returned to sender)?|delivery (?:status notification|has failed|failure)|mail delivery failed|returned mail|failure notice)\s*[:(]?\s*/i;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
/** A bounce that is the recipient's filter refusing the email as spam or a virus (Mimecast's 550 5.7.352), not a dead address. */
const SPAM_REJECT = /suspects your message is spam|contains a virus|spam or virus detected|5\.7\.35[0-9]\b|message rejected due to content|rejected for policy reasons|blocked by .{0,40}(?:spam|content) filter/i;
const RESENT_NOTE = `<p style="margin:0 0 10pt 0;font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#6b716e;">Resent without attachments: your mail system held back the files on my earlier email. Reply and I will send them another way.</p>`;
/**
 * The addresses a bounce names as undeliverable, minus mail systems and us. Only the recipients section counts ("Delivery has
 * failed to these recipients or groups: ..."), never the quoted original below it, whose To line names everyone the email went
 * to (Oct 22, 2026: Royce Hadden was flagged for Kenneth Quach's bounce).
 */
const ours = (e: string) => /rjlcapadvisors|rjlequities|postmaster|mailer-daemon|noreply|no-reply|microsoft\.com|outlook\.com/i.test(e);
const addressesIn = (t: string) => [...new Set((t.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase().replace(/[.,;:)]+$/, "")).filter((e) => !ours(e)))];
const bouncedAddressesIn = (text: string) => {
  const m = text.match(/(?:couldn'?t be delivered to|couldn'?t deliver the message to|delivery has failed to these recipients|failed to deliver to|undeliverable to|the following recipients?|rejected your message to|was not delivered to)[^\n]*/i);
  if (m && m.index != null) {
    const window = text.slice(m.index, m.index + 1500).split(/\n\s*(?:your message|the original message|diagnostic|-{3,}|from:|subject:|sent:)/i)[0];
    const found = addressesIn(window);
    if (found.length) return found;
  }
  // no recipients section: whatever sits above the quoted original
  return addressesIn(text.split(/\n\s*(?:from:|-{3,}\s*original message|sent:)/i)[0]);
};

/**
 * A bounce ("Undeliverable: <subject>") in the sending mailbox names the addresses that did not get the email. Matched to
 * the launch rows with that subject, the row becomes BOUNCED with the addresses in its error, so the Send deal page
 * shows the firm as bounced and lets Jonathan pick other people there and send again (Fortress on Mila + Alma, Sep 28,
 * 2026: both people had left). Each bounced person is proposed for removal in Data updates as before.
 */
export async function noteLaunchBounce(opts: { mailbox: string; subject: string | null; text: string; messageId?: string | null }): Promise<number> {
  const subject = (opts.subject ?? "").trim();
  if (!BOUNCE_PREFIX.test(subject)) return 0;
  const strip = (s: string) => s.replace(/\{[^}]*\}|\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim().toLowerCase(); // "{EXTERNAL}", "[EXT]" tags that mail systems add
  const original = strip(subject.replace(BOUNCE_PREFIX, ""));
  if (!original) return 0;
  const addresses = bouncedAddressesIn(opts.text);
  if (!addresses.length) return 0;
  const since = new Date(Date.now() - 14 * 86_400_000);
  const rows = (await prisma.dealLaunch.findMany({ where: { mailbox: { equals: opts.mailbox, mode: "insensitive" }, status: { in: ["SENT", "BOUNCED"] }, createdAt: { gte: since } } })).filter((r) => strip(r.subject) === original);
  let n = 0;
  for (const r of rows) {
    const people = await prisma.contact.findMany({ where: { id: { in: JSON.parse(r.toContactIds) as string[] } }, select: { id: true, email: true } });
    const hit = people.filter((p) => p.email && addresses.includes(p.email.toLowerCase()));
    if (!hit.length) continue;
    const already = new Set((r.error?.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()));
    const all = [...new Set([...already, ...hit.map((p) => p.email!.toLowerCase())])];
    if (r.status === "BOUNCED" && all.length === already.size) continue; // this bounce was seen
    if (SPAM_REJECT.test(opts.text)) {
      // the recipient's filter refused the email (Oct 19, 2026: npreitcorp.com's Mimecast, 9.6 MB of attachments with a macro-enabled
      // model): nobody left, so no removal is proposed; the same email goes again once, to the refused people, without the attachments
      const domain = addresses[0]?.split("@")[1] ?? "the recipient";
      const resentBefore = /resent without attachments/.test(r.error ?? "");
      await prisma.dealLaunch.update({ where: { id: r.id }, data: { status: "BOUNCED", error: `rejected by ${domain}'s spam filter: ${all.join(", ")}${resentBefore || !r.fileKeys && r.kind !== "SEND" ? "" : "; resent without attachments"}` } });
      if (!resentBefore) {
        await prisma.dealLaunch.create({ data: { dealId: r.dealId, rowId: r.rowId, mailbox: r.mailbox, kind: r.kind, round: r.round, replyToMessageId: r.replyToMessageId, toContactIds: JSON.stringify(hit.map((p) => p.id)), cc: r.cc, subject: r.subject, html: r.html.includes(RESENT_NOTE) ? r.html : RESENT_NOTE + r.html, fileKeys: "[]", bytes: 0, status: "QUEUED", error: null } });
        const { logActivity } = await import("@/lib/activity");
        for (const p of hit) await logActivity({ type: "NOTE", body: `The deal email was refused by ${domain}'s spam filter (attachments suspected); sent again without attachments.`, dealId: r.dealId, contactId: p.id }).catch(() => null);
      }
      n++;
      continue;
    }
    await prisma.dealLaunch.update({ where: { id: r.id }, data: { status: "BOUNCED", error: `bounced: ${all.join(", ")}${all.length < people.length ? " (the others got it)" : ""}` } });
    // a bounce is not a departure (Jonathan, Oct 22, 2026: "Royce Hadden definitely has not left"): the row shows the bounce, the
    // contact gets a note, and nobody is proposed for removal; a person who left is read from what people write, not from a mail system
    const { logActivity } = await import("@/lib/activity");
    for (const p of hit) if (!already.has(p.email!.toLowerCase())) await logActivity({ type: "NOTE", body: `Bounced on the deal email "${original}": ${opts.text.replace(/\s+/g, " ").slice(0, 160)}. Check the address before the next send.`, contactId: p.id, dealId: r.dealId }).catch(() => null);
    // when the bounce says the address does not exist, it also stays off email blasts until it is corrected (Dec 28, 2026)
    const { deadAddressBounce, keepOffForBounce } = await import("@/lib/departures");
    if (deadAddressBounce(opts.text)) for (const p of hit) await keepOffForBounce(p.id, `address not found on the deal email "${original}"`).catch(() => null);
    n++;
  }
  return n;
}

/** Bounces in a mailbox's inbox since its recent launches, matched to their rows. Runs when a launch ends and when the Send deal page opens. */
export async function scanLaunchBounces(mailbox: string): Promise<number> {
  if (!graphConfigured()) return 0;
  const first = await prisma.dealLaunch.findFirst({ where: { mailbox: { equals: mailbox, mode: "insensitive" }, status: { in: ["SENT", "BOUNCED"] }, createdAt: { gte: new Date(Date.now() - 14 * 86_400_000) } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  if (!first) return 0;
  // only what arrived since the last pass: a full read of the inbox took 27 seconds and ran on every page open (Oct 1, 2026)
  const key = `bounceScan:${mailbox.toLowerCase()}`;
  const mark = await prisma.setting.findUnique({ where: { key } }).catch(() => null);
  const from = Math.max(first.createdAt.getTime() - 60_000, mark?.value ? new Date(mark.value).getTime() - 5 * 60_000 : 0);
  const since = new Date(from).toISOString();
  const r = await graph<{ value: { id: string; subject?: string; internetMessageId?: string; receivedDateTime?: string; body?: { content: string } }[] }>(`/users/${encodeURIComponent(mailbox)}/mailFolders/inbox/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since} and startswith(subject,'Undeliverable')`)}&$orderby=receivedDateTime desc&$select=id,subject,internetMessageId,receivedDateTime,body&$top=50`).catch(() => ({ value: [] }));
  let n = 0;
  for (const m of r.value) {
    const text = (m.body?.content ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    n += await noteLaunchBounce({ mailbox, subject: m.subject ?? null, text, messageId: m.internetMessageId ?? null }).catch(() => 0);
  }
  await prisma.setting.upsert({ where: { key }, create: { key, value: new Date().toISOString() }, update: { value: new Date().toISOString() } }).catch(() => null);
  return n;
}

export type SentEmail = { messageId: string; sentAt: Date; reached: string[] };

/**
 * Per row, the deal email a follow-up replies on and who got it: the latest send that reached someone still at the firm (not
 * bounced for them, not since departed), with those people as `reached`; else the first send on record with nobody reached
 * (Jonathan, Oct 28, 2026: the Follow ups page said "nobody picked" for CBRE, whose first send went to Parker Woods, since
 * departed, while a second send had reached Colin Rosenbaum; and for Macquarie, where every send bounced).
 */
async function reachedSends(dealId: string, rowId?: string): Promise<Map<string, SentEmail>> {
  const sends = await prisma.dealLaunch.findMany({ where: { dealId, ...(rowId ? { rowId } : {}), kind: "SEND", status: { in: ["SENT", "BOUNCED"] }, sentMessageId: { not: null } }, orderBy: { sentAt: "asc" }, select: { rowId: true, sentMessageId: true, sentAt: true, toContactIds: true, error: true, status: true } });
  const ids = [...new Set(sends.flatMap((s) => { try { return JSON.parse(s.toContactIds) as string[]; } catch { return []; } }))];
  const people = new Map((ids.length ? await prisma.contact.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, departedAt: true } }) : []).map((p) => [p.id, p]));
  const out = new Map<string, SentEmail>();
  for (const s of sends) {
    const bounced = new Set((s.status === "BOUNCED" ? s.error?.match(EMAIL_RE) ?? [] : []).map((e) => e.toLowerCase()));
    const to = (() => { try { return JSON.parse(s.toContactIds) as string[]; } catch { return []; } })();
    const reached = to.filter((id) => { const p = people.get(id); return p && !p.departedAt && !(p.email && bounced.has(p.email.toLowerCase())); });
    const had = out.get(s.rowId);
    if (!had || (reached.length && (!had.reached.length || (s.sentAt ?? new Date()) >= had.sentAt))) out.set(s.rowId, { messageId: s.sentMessageId!, sentAt: s.sentAt ?? new Date(), reached });
  }
  return out;
}

/** Every row's sent deal email at once (the Follow ups page asked one row at a time: seven seconds for seventy firms). */
export async function firstSentMessageIds(dealId: string): Promise<Map<string, SentEmail>> {
  const out = await reachedSends(dealId);
  const rows = await prisma.dealInvestor.findMany({ where: { dealId }, select: { id: true, contactId: true, extraContactIds: true } });
  const missing = rows.filter((r) => !out.has(r.id));
  if (!missing.length) return out;
  const ids = [...new Set(missing.flatMap((r) => [r.contactId, ...(r.extraContactIds ? (JSON.parse(r.extraContactIds) as string[]) : [])]))];
  const acts = await prisma.activity.findMany({ where: { dealId, type: "EMAIL", direction: "OUTBOUND", contactId: { in: ids }, externalId: { not: null }, NOT: { subject: { startsWith: "RE:", mode: "insensitive" } } }, orderBy: { occurredAt: "asc" }, select: { contactId: true, externalId: true, occurredAt: true } });
  for (const r of missing) {
    const mine = new Set([r.contactId, ...(r.extraContactIds ? (JSON.parse(r.extraContactIds) as string[]) : [])]);
    const a = acts.find((x) => x.contactId && mine.has(x.contactId));
    if (a?.externalId) out.set(r.id, { messageId: a.externalId, sentAt: a.occurredAt, reached: [] });
  }
  return out;
}

/** Each firm's latest follow-up that went out: how many rounds it has had, and the message the next round replies to (so the thread quotes the latest). */
export async function lastFollowups(dealId: string): Promise<Map<string, { round: number; messageId: string | null; sentAt: Date }>> {
  const out = new Map<string, { round: number; messageId: string | null; sentAt: Date }>();
  const sent = await prisma.dealLaunch.findMany({ where: { dealId, kind: "FOLLOWUP", status: { in: ["SENT", "BOUNCED"] } }, orderBy: { sentAt: "asc" }, select: { rowId: true, round: true, sentMessageId: true, sentAt: true } });
  for (const s of sent) {
    const prev = out.get(s.rowId);
    out.set(s.rowId, { round: Math.max(prev?.round ?? 0, s.round, (prev?.round ?? 0) + 1), messageId: s.sentMessageId ?? prev?.messageId ?? null, sentAt: s.sentAt ?? prev?.sentAt ?? new Date() });
  }
  return out;
}

/**
 * End a launch (Jonathan, Oct 8, 2026): whatever is still queued, or stuck mid-send, is cancelled so a new launch can start.
 * Park Station's first follow-up had two rows left in SENDING since Oct 1 (the server stopped mid-send; both went out by hand
 * the next day), and the page took them for a launch still running.
 */
export async function cancelLaunch(dealId: string, kind: "SEND" | "FOLLOWUP" = "SEND"): Promise<number> {
  const r = await prisma.dealLaunch.updateMany({ where: { dealId, kind, status: { in: ["QUEUED", "SENDING"] } }, data: { status: "CANCELLED", error: "ended by hand before it went out", claimedAt: null, notBefore: null } });
  return r.count;
}

/** A row left in SENDING for twenty minutes did not finish (the server stopped mid-send): it fails rather than hold a launch open forever. */
async function sweepStale(): Promise<void> {
  await prisma.dealLaunch.updateMany({ where: { status: "SENDING", claimedAt: { lt: new Date(Date.now() - 20 * 60_000) } }, data: { status: "FAILED", error: "did not finish: the server stopped mid-send; check Sent Items before sending it again" } }).catch(() => null);
}

/** Put a deal's failed emails back in the queue (fresh attempts, no hold). Returns how many. */
export async function retryFailed(dealId: string, kind: "SEND" | "FOLLOWUP" = "SEND"): Promise<number> {
  const since = new Date(Date.now() - 24 * 3_600_000);
  const r = await prisma.dealLaunch.updateMany({ where: { dealId, kind, status: "FAILED", createdAt: { gte: since }, NOT: { OR: [{ error: { contains: "no sent deal email" } }, { error: { contains: "already followed up" } }] } }, data: { status: "QUEUED", attempts: 0, notBefore: null, error: null, claimedAt: null } });
  return r.count;
}

/**
 * The deal email a firm was first sent, for a follow-up to reply to: the Internet Message-ID the launch recorded, else the
 * outbound email the log holds for that deal and that firm's people (the launches before Oct 1, 2026 did not record it).
 * Null when nothing on record: a follow-up then never goes out, because a reply on the wrong thread would be worse than none.
 */
export async function firstSentMessageId(dealId: string, rowId: string): Promise<{ messageId: string; sentAt: Date } | null> {
  // the send that reached someone still there, else the first send (reachedSends)
  const sent = (await reachedSends(dealId, rowId)).get(rowId);
  if (sent?.messageId) return { messageId: sent.messageId, sentAt: sent.sentAt };
  const row = await prisma.dealInvestor.findUnique({ where: { id: rowId }, select: { contactId: true, extraContactIds: true } });
  if (!row) return null;
  const ids = [row.contactId, ...(row.extraContactIds ? (JSON.parse(row.extraContactIds) as string[]) : [])];
  const act = await prisma.activity.findFirst({ where: { dealId, type: "EMAIL", direction: "OUTBOUND", contactId: { in: ids }, externalId: { not: null }, NOT: { subject: { startsWith: "RE:", mode: "insensitive" } } }, orderBy: { occurredAt: "asc" }, select: { externalId: true, occurredAt: true } });
  return act?.externalId ? { messageId: act.externalId, sentAt: act.occurredAt } : null;
}

/** Put every firm's email in the queue. Nothing is sent here; the first goes out on the first pump. A follow-up replies all on the deal email that firm was sent. */
export async function queueDealEmails(dealId: string, items: LaunchItem[], mailbox: string, fileKeys?: string[], opts: { followup?: boolean; round?: number; sendAt?: Date | null } = {}): Promise<void> {
  const goesAt = opts.sendAt?.getTime() ?? Date.now(); // the two day rule is measured to the moment it goes, not the moment it is queued
  const kind = opts.followup ? "FOLLOWUP" : "SEND";
  const pageRound = opts.followup ? Math.max(1, opts.round ?? 1) : 1;
  const bytes = await attachmentBytes(dealId, fileKeys);
  // each firm gets the next round it has not had (Jonathan sent a final note from the first follow-up page on Oct 8 and every
  // row failed as "already had follow-up 1"); a later round replies on the latest follow-up the firm got, so the thread sits quoted underneath
  const last = opts.followup ? await lastFollowups(dealId) : new Map<string, { round: number; messageId: string | null; sentAt: Date }>();
  for (const item of items) {
    const row = await prisma.dealInvestor.findUnique({ where: { id: item.rowId }, select: { id: true, contactId: true, status: true } });
    if (!row) continue;
    const picked = await prisma.contact.findMany({ where: { id: { in: item.toContactIds.length ? item.toContactIds : [row.contactId] }, email: { not: null } }, select: { id: true, unsubscribed: true } });
    const people = picked.filter((p) => !p.unsubscribed); // someone who asked off our emails is never written to again (Oct 29, 2026)
    // one live entry per row and kind: a second LAUNCH click while the first is still going does not double-send
    const open = await prisma.dealLaunch.findFirst({ where: { rowId: row.id, kind, status: { in: ["QUEUED", "SENDING"] } } });
    if (open) continue;
    const first = opts.followup ? await firstSentMessageId(dealId, row.id) : null;
    const had = last.get(row.id);
    const round = opts.followup ? Math.max(pageRound, (had?.round ?? 0) + 1) : 1;
    const replyTo = had?.messageId ? { messageId: had.messageId, sentAt: had.sentAt } : first;
    // never two follow-ups to one firm within two days (Jonathan, Oct 1, 2026: Royce got a second one after a single send and the launch)
    const recent = had && goesAt - had.sentAt.getTime() < 2 * 86_400_000 ? had : null;
    const error = !people.length ? (picked.length ? "unsubscribed: they asked off our emails; nobody else picked" : "nobody with an email picked") : opts.followup && recent ? `followed up ${recent.sentAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}; a firm gets at most one follow-up every two days` : opts.followup && !replyTo ? "no sent deal email on record to reply to" : null;
    await prisma.dealLaunch.create({
      // the sender's own signature and CC list, whoever rendered the email (Oct 27, 2026: Aviel sent Jonathan's signature and copied himself)
      data: { dealId, rowId: row.id, mailbox, kind, round, replyToMessageId: replyTo?.messageId ?? null, toContactIds: toJson(people.map((p) => p.id)), cc: toJson(ccFor(mailbox, item.cc ?? [])), subject: item.subject, html: await withSenderSignature(item.html, mailbox), fileKeys: fileKeys ? toJson(fileKeys) : null, bytes, status: error ? "FAILED" : "QUEUED", error, scheduledFor: error ? null : opts.sendAt ?? null, rowStatus: opts.followup ? row.status : null },
    });
  }
}

/**
 * The pump drives itself from the server (Oct 1, 2026: a launch used to stop when Jonathan's laptop went to sleep,
 * because only the open page and the next page load pumped it). After queueing, the Send deal page calls this once;
 * the pump route answers at once, sends for up to four and a half minutes in the background, and calls itself again
 * while anything is queued. Needs APP_URL and CRON_SECRET; without them the caller falls back to pumping in place.
 */
export async function kickPump(): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const base = (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://rjl-crm.vercel.app").replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/api/launch/pump?key=${encodeURIComponent(secret)}&quick=1`, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(20_000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** When the mailbox last started or finished sending (0 when never). The gap is measured from here: Microsoft counts the upload, which starts at the claim. */
async function lastSendMark(mailbox: string): Promise<number> {
  const last = await prisma.dealLaunch.findFirst({ where: { mailbox, OR: [{ status: { in: ["SENT", "SENDING"] } }, { status: "QUEUED", claimedAt: { not: null } }] }, orderBy: [{ claimedAt: "desc" }], select: { claimedAt: true, sentAt: true } });
  return Math.max(last?.claimedAt?.getTime() ?? 0, last?.sentAt?.getTime() ?? 0);
}
/** Milliseconds until the mailbox may send again (0 when it may send now); the gap grows with the attachments the next email carries. */
async function waitFor(mailbox: string, gapMs = LAUNCH_GAP_MS): Promise<number> {
  return Math.max(0, (await lastSendMark(mailbox)) + gapMs - Date.now());
}
/** Queued emails that may go now (none held back by a throttle wait). */
const ready = (mailbox: string) => ({ mailbox, status: "QUEUED", AND: [{ OR: [{ notBefore: null }, { notBefore: { lte: new Date() } }] }, dueNow()] });
/**
 * One campaign at a time from a mailbox (Jonathan, Nov 25, 2026: a new reach out started while another is still going out
 * "only starts sending once the first one finishes"). A campaign is one deal's send or its follow-ups (dealId and kind). The
 * campaign whose oldest waiting email was queued first goes first, whole; the next starts when none of it is left waiting.
 * Before this the queue was simply oldest email first, which kept campaigns apart except when two were queued in the same
 * minute (their emails interleaved) or an email of the first sat out a retry (the second campaign's went out meanwhile).
 */
export type Waiting = { dealId: string; kind: string; createdAt: Date; bytes: number; notBefore?: Date | null };
export const campaignKey = (r: { dealId: string; kind: string }) => `${r.dealId}:${r.kind}`;
/** The campaigns waiting on one mailbox in the order they send: by each one's oldest waiting email. */
export function campaignLine<T extends Waiting>(waiting: T[]): { key: string; dealId: string; kind: string; rows: T[] }[] {
  const by = new Map<string, { key: string; dealId: string; kind: string; first: number; rows: T[] }>();
  for (const r of waiting) {
    const key = campaignKey(r);
    const c = by.get(key) ?? { key, dealId: r.dealId, kind: r.kind, first: Infinity, rows: [] };
    c.first = Math.min(c.first, r.createdAt.getTime());
    c.rows.push(r);
    by.set(key, c);
  }
  return [...by.values()].sort((a, b) => a.first - b.first || a.key.localeCompare(b.key)).map(({ key, dealId, kind, rows }) => ({ key, dealId, kind, rows }));
}
/** What stands between a campaign and its turn: the waiting emails of the campaigns ahead of it, and the milliseconds they take at the mailbox's pace. */
export function aheadOf<T extends Waiting>(waiting: T[], mine: { dealId: string; kind: string }): { campaigns: number; first: { dealId: string; kind: string } | null; rows: T[]; gapsMs: number; holdUntil: number } {
  const line = campaignLine(waiting);
  const before = line.slice(0, Math.max(0, line.findIndex((c) => c.key === campaignKey(mine))));
  const rows = before.flatMap((c) => c.rows);
  return { campaigns: before.length, first: before[0] ? { dealId: before[0].dealId, kind: before[0].kind } : null, rows, gapsMs: rows.reduce((t, r) => t + gapForBytes(r.bytes), 0), holdUntil: Math.max(0, ...rows.map((r) => r.notBefore?.getTime() ?? 0)) };
}
/** The next email a mailbox sends: the oldest ready one of the campaign at the head of its line (none while that campaign sits out a hold). */
async function nextInLine(mailbox: string) {
  const head = await prisma.dealLaunch.findFirst({ where: { mailbox, status: "QUEUED", ...dueNow() }, orderBy: { createdAt: "asc" }, select: { dealId: true, kind: true } });
  if (!head) return null;
  return prisma.dealLaunch.findFirst({ where: { ...ready(mailbox), dealId: head.dealId, kind: head.kind }, orderBy: { createdAt: "asc" } });
}
/**
 * Claim one email, in one statement that also checks the pacing: the claim fails when another pump sent (or started
 * sending) from this mailbox inside the gap. Oct 7, 2026: three pumps that had each slept through the same gap woke
 * together and each claimed a different email, so three went out within three seconds; a check before the sleep is not
 * a check at the claim. The database decides, so any number of pumps cannot burst.
 */
async function claim(id: string, mailbox: string, gapMs: number): Promise<boolean> {
  const n = await prisma.$executeRaw`UPDATE "DealLaunch" SET status = 'SENDING', "claimedAt" = (now() at time zone 'utc')
    WHERE id = ${id} AND status = 'QUEUED'
    AND NOT EXISTS (SELECT 1 FROM "DealLaunch" l WHERE l.mailbox = ${mailbox} AND (l.status IN ('SENT', 'SENDING') OR (l.status = 'QUEUED' AND l."claimedAt" IS NOT NULL))
      AND GREATEST(COALESCE(l."claimedAt", 'epoch'::timestamp), COALESCE(l."sentAt", 'epoch'::timestamp)) > (now() at time zone 'utc') - (${gapMs} * interval '1 millisecond'))`;
  return n > 0;
}

/**
 * Send what is due from one mailbox, one email per gap, for as long as the time budget allows. Two pumps at once
 * cannot send the same email: a row is claimed (QUEUED -> SENDING) before it is sent, and the claim counts for pacing.
 */
export async function pumpLaunches(mailbox: string, budgetMs = 8_000): Promise<{ sent: number; remaining: number }> {
  const started = Date.now();
  let sent = 0;
  const cache = new Map<string, Awaited<ReturnType<typeof chosenFiles>>>();
  if (!graphConfigured()) return { sent: 0, remaining: await prisma.dealLaunch.count({ where: { mailbox, status: "QUEUED", ...dueNow() } }) };
  await sweepStale();
  for (;;) {
    const next = await nextInLine(mailbox); // one campaign at a time: the head campaign's emails, oldest first
    if (!next) break;
    const gap = gapForBytes(next.bytes);
    const wait = await waitFor(mailbox, gap);
    if (wait > 0) {
      if (Date.now() + wait - started > budgetMs) break; // the gap does not fit in this run: the next run takes it
      await new Promise((r) => setTimeout(r, wait));
    }
    if (!(await claim(next.id, mailbox, gap))) {
      // another pump sent inside the gap (or took this email): look again, and if the new wait does not fit, stop
      if (Date.now() - started > budgetMs) break;
      continue;
    }
    try {
      const followup = next.kind === "FOLLOWUP";
      if (followup) {
        // a reply that came in since this follow-up was queued (Jonathan, Oct 29, 2026: Aceana answered the reach out and was a
        // follow-up away): the sender's mailbox is read if it has not been in ten minutes, a reach out's replies are read into its
        // rows, and a row that is no longer quiet gets no follow-up
        const u = await prisma.user.findFirst({ where: { email: { equals: mailbox, mode: "insensitive" } }, select: { mailSyncedAt: true } });
        if (!u?.mailSyncedAt || Date.now() - u.mailSyncedAt.getTime() > 10 * 60_000) await (await import("@/lib/mail-sync")).syncMailbox(mailbox).catch(() => null);
        await (await import("@/lib/outreach")).syncOutreachReplies(next.dealId, { rowIds: [next.rowId] }).catch(() => null); // this firm's row only: the whole reach out was read again for every email
      }
      const row = await prisma.dealInvestor.findUniqueOrThrow({ where: { id: next.rowId }, include: { contact: { select: { companyId: true } } } });
      // only a change AFTER the launch stops it (Nov 12, 2026: Jonathan's pref follow-up on Waters at Millerville went to firms that had
      // passed or answered weeks before, on purpose, and every one was cancelled): a firm already past quiet when it was picked was picked on purpose
      // quiet when it was picked and not quiet now = they answered, and it does not matter when: a reply read into the row is dated the
      // day they wrote, which can be before the follow-up was queued (the answer came in minutes before the click, or over a weekend
      // for one set for Monday), and going by the row's date alone let that follow-up out (Dec 21, 2026)
      const wasQuiet = next.rowStatus != null && AWAITING_RESPONSE.includes(next.rowStatus);
      if (followup && !AWAITING_RESPONSE.includes(row.status) && (wasQuiet || row.updatedAt > next.createdAt)) {
        await prisma.dealLaunch.update({ where: { id: next.id }, data: { status: "CANCELLED", claimedAt: null, error: row.status >= 7 ? "passed or unsubscribed since this was queued: no follow-up" : "answered since this was queued: no follow-up" } });
        continue;
      }
      const ids = JSON.parse(next.toContactIds) as string[];
      const picked = await prisma.contact.findMany({ where: { id: { in: ids }, email: { not: null } } });
      const people = picked.filter((p) => !p.unsubscribed); // someone who asked off our emails is never written to again
      const to = people.map((p) => p.email!);
      if (!to.length) throw new Error(picked.length ? "unsubscribed: they asked off our emails" : "nobody with an email picked");
      const keys = next.fileKeys ? (JSON.parse(next.fileKeys) as string[]) : undefined;
      const cacheKey = `${next.dealId}:${next.fileKeys ?? ""}`;
      if (!cache.has(cacheKey)) cache.set(cacheKey, await chosenFiles(next.dealId, keys));
      if (followup && !next.replyToMessageId) throw new Error("no sent deal email on record to reply to");
      if (followup && (await prisma.dealLaunch.findFirst({ where: { dealId: next.dealId, rowId: next.rowId, kind: "FOLLOWUP", status: { in: ["SENT", "BOUNCED"] }, sentAt: { gte: new Date(Date.now() - 2 * 86_400_000) }, NOT: { id: next.id } }, select: { id: true } }))) throw new Error("followed up in the last two days; a firm gets at most one follow-up every two days");
      const messageId = followup
        ? await sendReplyAll(mailbox, next.replyToMessageId!, to, next.html, cache.get(cacheKey)!, JSON.parse(next.cc) as string[])
        : await sendMessage(mailbox, to, next.subject, next.html, cache.get(cacheKey)!, JSON.parse(next.cc) as string[]);
      const now = new Date();
      const meta = JSON.stringify({ from: { address: mailbox }, to: people.map((p) => ({ name: [p.firstName, p.lastName].filter(Boolean).join(" ") || undefined, address: p.email! })), cc: (JSON.parse(next.cc) as string[]).map((address) => ({ address })), mailbox, hasAttachments: Boolean(cache.get(cacheKey)?.atts.length) });
      if (followup) {
        // a follow-up after no response: the row reads Followed Up, nothing else moves
        await prisma.dealInvestor.update({ where: { id: row.id }, data: { ...(row.status === 2 ? { status: 3 } : {}), updatedAt: now } });
        for (const p of people) await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: next.subject, body: `Follow-up ${next.round} sent (Follow ups): reply-all on the ${next.round > 1 ? "thread" : "deal email"}`, externalId: p.id === people[0].id ? messageId : null, contactId: p.id, companyId: row.contact.companyId, dealId: next.dealId, occurredAt: now, meta }).catch(() => {});
      } else {
        await prisma.dealInvestor.update({ where: { id: row.id }, data: { status: Math.max(row.status, 2), bodyOverride: next.html, extraContactIds: toJson(people.map((p) => p.id).filter((id) => id !== row.contactId)), sendDraftId: null, sendMailbox: null, sendDraftAt: null, updatedAt: now } });
        const outreach = (await prisma.deal.findUnique({ where: { id: next.dealId }, select: { stage: true } }))?.stage === "Outreach";
        for (const p of people) await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: next.subject, body: outreach ? "Reach-out email sent with the brochure (Reach out)" : "Deal email sent (Send deal)", externalId: p.id === people[0].id ? messageId : null, contactId: p.id, companyId: row.contact.companyId, dealId: next.dealId, occurredAt: now, meta }).catch(() => {});
      }
      await prisma.dealLaunch.update({ where: { id: next.id }, data: { status: "SENT", sentAt: now, sentMessageId: messageId } });
      if (!followup) await advance(next.dealId, "Deal Taken To Market").catch(() => {});
      sent++;
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e).slice(0, 300);
      if ((isThrottle(msg) || isPassing(msg)) && next.attempts + 1 < MAX_ATTEMPTS) {
        // Microsoft said slow down (or hiccuped): back in the queue with a wait; a throttle also stops this pump hammering
        const attempt = next.attempts + 1;
        const hold = new Date(Date.now() + (isThrottle(msg) ? backoffMs(attempt) : 60_000 * attempt));
        // claimedAt stays: a failed attempt that uploaded files counts for pacing like a send (27 rows uploaded a workbook each inside a minute on Oct 26, 2026, each then failing on the next file)
        await prisma.dealLaunch.update({ where: { id: next.id }, data: { status: "QUEUED", attempts: attempt, notBefore: hold, error: msg } });
        if (isThrottle(msg)) {
          // the limit is on the mailbox's uploads as a whole, so every queued email on it waits: otherwise the next pump (the page's,
          // the cron's, the kick's) takes another row and uploads into the same wall (Millerville, Oct 26, 2026: all 46 emails burned
          // an attempt inside seven minutes, each one re-uploading 9 MB that Microsoft then counted against the next)
          await prisma.dealLaunch.updateMany({ where: { mailbox, status: "QUEUED", OR: [{ notBefore: null }, { notBefore: { lt: hold } }] }, data: { notBefore: hold } });
          break;
        }
        continue;
      }
      await prisma.dealLaunch.update({ where: { id: next.id }, data: { status: "FAILED", attempts: next.attempts + 1, error: msg } });
    }
    if (Date.now() - started > budgetMs) break;
  }
  void bytesOf;
  return { sent, remaining: await prisma.dealLaunch.count({ where: { mailbox, status: "QUEUED", ...dueNow() } }) };
}

/** Every mailbox with something queued gets a pump. Called from page loads and the cron so a closed tab does not strand a launch. */
export async function pumpAllLaunches(budgetMs = 45_000): Promise<number> {
  const boxes = await prisma.dealLaunch.findMany({ where: { status: "QUEUED", ...dueNow() }, distinct: ["mailbox"], select: { mailbox: true } });
  let sent = 0;
  const started = Date.now();
  for (const b of boxes) sent += (await pumpLaunches(b.mailbox, Math.max(2_000, budgetMs - (Date.now() - started))).catch(() => ({ sent: 0 }))).sent;
  // bounces on recent launches, so a firm whose people left shows as bounced without anyone opening the page
  const recent = await prisma.dealLaunch.findMany({ where: { status: "SENT", createdAt: { gte: new Date(Date.now() - 3 * 86_400_000) } }, distinct: ["mailbox"], select: { mailbox: true } });
  for (const b of recent) await scanLaunchBounces(b.mailbox).catch(() => 0);
  return sent;
}

/** Where a deal's launch stands, for the progress note on the Send deal page. */
export async function launchStatus(dealId: string, kind: "SEND" | "FOLLOWUP" = "SEND"): Promise<LaunchStatus> {
  await sweepStale();
  const since = new Date(Date.now() - 7 * 86_400_000); // a bounce can arrive a day later; the firm still has to show as bounced
  const rows = await prisma.dealLaunch.findMany({ where: { dealId, kind, OR: [{ createdAt: { gte: since } }, { scheduledFor: { gte: since } }], NOT: { status: "CANCELLED" } }, orderBy: { createdAt: "asc" }, select: { rowId: true, status: true, error: true, mailbox: true, notBefore: true, scheduledFor: true, bytes: true, toContactIds: true } });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) latest.set(r.rowId, r);
  // who each firm's email went to, and who it bounced for, across every send to it this week (a send to the replacement after a bounce adds to it)
  const delivered = rows.filter((r) => r.status === "SENT" || r.status === "BOUNCED");
  const ids = [...new Set(delivered.flatMap((r) => { try { return JSON.parse(r.toContactIds) as string[]; } catch { return []; } }))];
  const people = new Map((ids.length ? await prisma.contact.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, email: true } }) : []).map((c) => [c.id, c]));
  const reach = new Map<string, { to: Map<string, { id: string; name: string; email: string }>; bounced: Set<string> }>();
  for (const r of delivered) {
    const e = reach.get(r.rowId) ?? { to: new Map(), bounced: new Set<string>() };
    for (const id of (() => { try { return JSON.parse(r.toContactIds) as string[]; } catch { return []; } })()) {
      const c = people.get(id);
      if (c?.email) e.to.set(id, { id, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email, email: c.email.toLowerCase() });
    }
    if (r.status === "BOUNCED") for (const b of r.error?.match(EMAIL_RE) ?? []) e.bounced.add(b.toLowerCase());
    reach.set(r.rowId, e);
  }
  const reachOf = (rowId: string) => {
    const e = reach.get(rowId);
    if (!e) return {};
    const to = [...e.to.values()];
    const bounced = [...e.bounced];
    return { to, received: to.filter((p) => !e.bounced.has(p.email)).map((p) => p.id), ...(bounced.length ? { bounced } : {}) };
  };
  const list = [...latest.values()];
  const n = (s: string[]) => list.filter((r) => s.includes(r.status)).length;
  const mailbox = list[0]?.mailbox;
  const holds = list.filter((r) => r.status === "QUEUED" && r.notBefore && r.notBefore.getTime() > Date.now()).map((r) => r.notBefore!.getTime());
  const allHeld = holds.length > 0 && holds.length === n(["QUEUED"]);
  const heldUntil = allHeld ? new Date(Math.min(...holds)).toISOString() : null;
  // everything still waiting is set for a later time: the page says when, and nothing counts down
  const later = list.filter((r) => r.status === "QUEUED" && r.scheduledFor && r.scheduledFor.getTime() > Date.now()).map((r) => r.scheduledFor!.getTime());
  const scheduledFor = later.length > 0 && later.length === n(["QUEUED", "SENDING"]) ? new Date(Math.min(...later)).toISOString() : null;
  // the next email in line for this mailbox (any deal) sets the gap; the countdown on the page is this moment, not a guess
  const nextRow = mailbox ? await nextInLine(mailbox) : null;
  const gapMs = gapForBytes(nextRow?.bytes ?? list.find((r) => r.status === "QUEUED")?.bytes ?? 0);
  const now = Date.now();
  const mark = mailbox ? await lastSendMark(mailbox) : 0;
  // another campaign on this mailbox goes first (one at a time): say whose, how many emails are left of it, and about when this one starts
  let ahead: LaunchAhead | null = null;
  if (mailbox && n(["QUEUED"]) > 0) {
    const a = aheadOf(await prisma.dealLaunch.findMany({ where: { mailbox, status: "QUEUED", ...dueNow() }, select: { dealId: true, kind: true, createdAt: true, bytes: true, notBefore: true } }), { dealId, kind });
    if (a.first) {
      const name = (await prisma.deal.findUnique({ where: { id: a.first.dealId }, select: { name: true } }))?.name ?? "another send";
      ahead = { emails: a.rows.length, campaigns: a.campaigns, name: a.first.kind === "FOLLOWUP" ? `${name} (follow-ups)` : name, startsAt: new Date(Math.max(mark, now, a.holdUntil) + a.gapsMs).toISOString() };
    }
  }
  const due = ahead ? new Date(ahead.startsAt).getTime() : Math.max(mark + gapMs, heldUntil ? Math.min(...holds) : 0, now);
  const sendingNow = list.some((r) => r.status === "SENDING");
  return { total: list.length, sent: n(["SENT"]), failed: n(["FAILED"]), bounced: n(["BOUNCED"]), queued: n(["QUEUED", "SENDING"]), nextInMs: due - now, nextAt: scheduledFor ?? (n(["QUEUED", "SENDING"]) > 0 ? new Date(sendingNow ? now : due).toISOString() : null), serverNow: new Date(now).toISOString(), gapMs, heldUntil, scheduledFor, ahead: scheduledFor ? null : ahead, rows: list.map((r) => ({ rowId: r.rowId, status: r.status, error: r.error, ...reachOf(r.rowId) })) };
}
