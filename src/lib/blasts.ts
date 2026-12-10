import { prisma } from "@/lib/db";
import { parseList } from "@/lib/taxonomy";
import { listSent, mailConfigured, sendBatch, sendEmail } from "@/lib/mailer";
import { AUTO_REPLY, BLAST_RUN_MS, NOT_LIVE, UNSUBSCRIBED_NOTE, batchFailure, sendsFromLiveSite, statusAfterRun } from "@/lib/blast-run";
import { renderForRecipient } from "@/lib/campaign-render";
import { unsubscribeUrl } from "@/lib/tokens";
import { logActivity } from "@/lib/activity";

/**
 * Email blasts: the Mailchimp / HubSpot marketing replacement. Pick a segment (investors, sponsors or everyone,
 * optionally by asset class), a template, a send time, and a follow-up cadence. Emails go out from Jonathan's
 * address through Resend (so his mailbox never sends bulk mail), replies land in his inbox, every email carries
 * a one-click unsubscribe, and anyone who has not replied gets the same email again after N days until they do.
 */

import { audienceRoles, inClasses, type BlastAudience } from "@/lib/blast-audience";
export { BLAST_AUDIENCES, audienceRoles, type BlastAudience } from "@/lib/blast-audience";
/** `exclude`: contact ids kept off this one blast (Dec 9, 2026); they stay on the lists for every other blast. */
export type Segment = { audience: BlastAudience; assetClasses: string[]; exclude?: string[] };
export type SegmentRow = { id: string; email: string; name: string; company: string | null; companyId: string | null };

const INTERNAL = /@(rjlcapadvisors|rjlequities)\.com$/i;
const NO_PERSON = /^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster)@/i; // addresses nobody reads; a firm's info@ or ir@ is a contact like any other (every contact is included, Dec 8, 2026)
const VALID = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const JUNK = /\.(com|net|org)\.(com|net|org)$/i; // jon@x.com.com and the like
/**
 * May a blast go to this address? A real person's address at another firm. Until Dec 8, 2026 the two checks above had lost their
 * backslashes ("[^s@]" for "[^\s@]"): any address with a letter s before the last dot was thrown out, which left two thirds of
 * the list off every blast (8,928 of 13,635 people on the day it was found). tests/blasts.test.ts holds it now.
 */
export const blastAddressOk = (email: string) => { const e = email.trim().toLowerCase(); return VALID.test(e) && !JUNK.test(e) && !INTERNAL.test(e) && !NO_PERSON.test(e); };

/** Who a blast goes to. One row per person with an email; nobody unsubscribed, departed, bounced or internal. */
export async function segmentContacts(seg: Segment): Promise<SegmentRow[]> {
  const want = audienceRoles(seg.audience);
  const roleFilter = want.length ? { OR: want.flatMap((role) => [{ company: { roles: { contains: `"${role}"` } } }, { roles: { contains: `"${role}"` } }]) } : {};
  const contacts = await prisma.contact.findMany({
    where: { email: { not: null }, unsubscribed: false, departedAt: null, bounceReason: null, ...roleFilter },
    select: { id: true, firstName: true, lastName: true, email: true, companyId: true, company: { select: { name: true, roles: true, criteria: { select: { assetClasses: true } } } } },
    orderBy: [{ company: { name: "asc" } }, { lastName: "asc" }],
  });
  const seen = new Set<string>();
  const keptOff = new Set(seg.exclude ?? []);
  // the same address on a second contact record is kept off too
  const keptOffEmails = new Set(contacts.filter((c) => keptOff.has(c.id)).map((c) => c.email!.toLowerCase()));
  const out: SegmentRow[] = [];
  for (const c of contacts) {
    const email = c.email!.toLowerCase();
    if (keptOff.has(c.id) || keptOffEmails.has(email)) continue;
    if (!blastAddressOk(email) || seen.has(email)) continue;
    // asset classes live on the company criteria for investors and sponsors alike (sponsors get theirs from their website); a firm
    // with none on file is in only when Undefined is picked (until Dec 8, 2026 investors with none were always in and sponsors never)
    if (!inClasses(parseList(c.company?.criteria?.assetClasses), seg.assetClasses)) continue;
    seen.add(email);
    out.push({ id: c.id, email, name: [c.firstName, c.lastName].filter(Boolean).join(" ") || email, company: c.company?.name ?? null, companyId: c.companyId });
  }
  return out;
}

export const parseSegment = (s: string | null | undefined): Segment => {
  try {
    const j = JSON.parse(s ?? "{}") as Partial<Segment>;
    return { audience: j.audience === "Investor" || j.audience === "Sponsor" || j.audience === "Both" ? j.audience : "All", assetClasses: Array.isArray(j.assetClasses) ? j.assetClasses : [], exclude: Array.isArray(j.exclude) ? j.exclude.filter((x): x is string => typeof x === "string") : [] };
  } catch {
    return { audience: "All", assetClasses: [] };
  }
};
export const parseDays = (s: string | null | undefined) => (s ?? "").split(/[,\s]+/).map((x) => Number(x)).filter((n) => n > 0);

/** A new blast: template snapshot, segment, schedule and cadence; recipients from the segment. */
export async function createBlast(input: { name: string; templateId: string; segment: Segment; scheduledAt: Date | null; followUpDays: number[]; fromName?: string | null; replyTo?: string | null; copy?: { subject: string; bodyHtml: string } | null }): Promise<string> {
  const template = await prisma.emailTemplate.findUniqueOrThrow({ where: { id: input.templateId } });
  const rows = await segmentContacts(input.segment);
  const campaign = await prisma.campaign.create({
    data: {
      name: input.name,
      mode: "BLAST",
      status: input.scheduledAt ? "SCHEDULED" : "DRAFT",
      templateId: template.id,
      subject: input.copy?.subject?.trim() || template.subject,
      bodyHtml: input.copy?.bodyHtml?.trim() || template.bodyHtml,
      roleFilter: input.segment.audience === "All" ? null : input.segment.audience === "Both" ? "Sponsors and investors" : input.segment.audience,
      segment: JSON.stringify(input.segment),
      scheduledAt: input.scheduledAt,
      followUpDays: input.followUpDays.join(","),
      fromName: input.fromName ?? null,
      replyTo: input.replyTo ?? null,
    },
  });
  for (let i = 0; i < rows.length; i += 500) {
    await prisma.campaignRecipient.createMany({ data: rows.slice(i, i + 500).map((r) => ({ campaignId: campaign.id, contactId: r.id })), skipDuplicates: true });
  }
  return campaign.id;
}

const LOCKED = "This blast has already gone out, so its email and its list can no longer be changed.";
/** May a blast's email and list still be changed? Only while it is a draft or scheduled, before anything has gone out. */
export const blastEditable = (c: { mode: string; status: string }) => c.mode === "BLAST" && (c.status === "DRAFT" || c.status === "SCHEDULED");

/**
 * The build page saved over a blast that has not gone out (Jonathan, Dec 9, 2026: "a back button on the email send page... so I
 * could edit the do not send"). The email, the audience, who is kept off, the schedule and the follow-ups are replaced, and the
 * recipients are brought in line with the new audience: people no longer in it come off, new ones are added, the rest are untouched.
 */
export async function updateBlast(id: string, input: { name: string; templateId: string; segment: Segment; scheduledAt: Date | null; followUpDays: number[]; copy?: { subject: string; bodyHtml: string } | null }): Promise<void> {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id }, select: { mode: true, status: true, subject: true, bodyHtml: true, templateId: true } });
  if (!blastEditable(campaign)) throw new Error(LOCKED);
  if (await prisma.campaignRecipient.count({ where: { campaignId: id, status: { not: "PENDING" } } })) throw new Error(LOCKED);
  const template = await prisma.emailTemplate.findUnique({ where: { id: input.templateId }, select: { id: true } });
  const rows = await segmentContacts(input.segment);
  const have = new Set((await prisma.campaignRecipient.findMany({ where: { campaignId: id }, select: { contactId: true } })).map((r) => r.contactId));
  const want = new Set(rows.map((r) => r.id));
  const off = [...have].filter((c) => !want.has(c));
  const on = rows.filter((r) => !have.has(r.id));
  await prisma.campaign.update({
    where: { id },
    data: {
      name: input.name,
      templateId: template?.id ?? campaign.templateId,
      subject: input.copy?.subject?.trim() || campaign.subject,
      bodyHtml: input.copy?.bodyHtml?.trim() || campaign.bodyHtml,
      roleFilter: input.segment.audience === "All" ? null : input.segment.audience === "Both" ? "Sponsors and investors" : input.segment.audience,
      segment: JSON.stringify(input.segment),
      scheduledAt: input.scheduledAt,
      status: input.scheduledAt ? "SCHEDULED" : "DRAFT",
      followUpDays: input.followUpDays.join(","),
    },
  });
  for (let i = 0; i < off.length; i += 500) await prisma.campaignRecipient.deleteMany({ where: { campaignId: id, status: "PENDING", contactId: { in: off.slice(i, i + 500) } } });
  for (let i = 0; i < on.length; i += 500) await prisma.campaignRecipient.createMany({ data: on.slice(i, i + 500).map((r) => ({ campaignId: id, contactId: r.id })), skipDuplicates: true });
}

const headersFor = (contactId: string) => ({ "List-Unsubscribe": `<${unsubscribeUrl(contactId)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });

export type BlastRun = { sent: number; failed: number; skipped: number; left: number; held: number; stopped: string | null; more: boolean };

/**
 * One run of a blast: people in line, 100 at a time through Resend's batch endpoint, for at most `budgetMs` (see blast-run.ts
 * for why). A batch is claimed before it is sent (PENDING -> SENDING in one statement), so two runs at once, or a second
 * press of Send, can never email the same person. `more` says the run ended only because its time was up.
 */
export async function sendBlast(id: string, opts?: { budgetMs?: number }): Promise<BlastRun> {
  if (!mailConfigured()) throw new Error("Email sending is not configured (RESEND_API_KEY / MAIL_FROM).");
  if (!sendsFromLiveSite(process.env.APP_URL)) throw new Error(NOT_LIVE);
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id }, include: { deal: true } });
  await prisma.campaign.update({ where: { id }, data: { status: "SENDING" } });
  const days = parseDays(campaign.followUpDays);
  const until = Date.now() + (opts?.budgetMs ?? BLAST_RUN_MS);
  let sent = 0, failed = 0, skipped = 0;
  let stopped: string | null = null;
  const ctx = { ...campaign, deal: campaign.deal as unknown as Record<string, unknown> | null };
  const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));
  type Ready = { r: { id: string; contactId: string; contact: { email: string | null; companyId: string | null } }; subject: string; html: string };
  const markSent = async (rows: Ready[], ids: (string | undefined)[]) => {
    const now = new Date();
    const next = days[0] ? new Date(now.getTime() + days[0] * 86_400_000) : null;
    // everyone at once first: if the request ends here, nobody who was emailed is left looking unsent
    await prisma.campaignRecipient.updateMany({ where: { id: { in: rows.map((x) => x.r.id) } }, data: { status: "SENT", sentVia: "resend", sentAt: now, lastSentAt: now, nextFollowUpAt: next, error: null } });
    for (const [i, x] of rows.entries()) {
      if (ids[i]) await prisma.campaignRecipient.update({ where: { id: x.r.id }, data: { providerId: ids[i] } });
      await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: x.subject, body: `Email blast: ${campaign.name}`, contactId: x.r.contactId, companyId: x.r.contact.companyId, occurredAt: now }).catch(() => null);
    }
    sent += rows.length;
  };
  while (Date.now() < until) {
    const claimed = await prisma.$queryRaw<{ id: string }[]>`UPDATE "CampaignRecipient" SET status = 'SENDING' WHERE id IN (SELECT id FROM "CampaignRecipient" WHERE "campaignId" = ${id} AND status = 'PENDING' ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED) RETURNING id`;
    if (!claimed.length) break;
    const batch = await prisma.campaignRecipient.findMany({ where: { id: { in: claimed.map((c) => c.id) } }, include: { contact: { include: { company: true } } } });
    const ready: Ready[] = [];
    for (const r of batch) {
      if (!r.contact.email || r.contact.unsubscribed || r.contact.departedAt || r.contact.bounceReason) {
        await prisma.campaignRecipient.update({ where: { id: r.id }, data: { status: r.contact.unsubscribed ? "UNSUBSCRIBED" : "SKIPPED", error: r.contact.bounceReason ? "bounced before" : r.contact.departedAt ? "left the firm" : null } });
        skipped++;
        continue;
      }
      const { subject, html } = renderForRecipient(ctx, r);
      ready.push({ r, subject, html });
    }
    if (!ready.length) continue;
    const message = (x: Ready) => ({ to: x.r.contact.email!, subject: x.subject, html: x.html, replyTo: campaign.replyTo ?? undefined, headers: headersFor(x.r.contactId) });
    const readyIds = ready.map((x) => x.r.id);
    let error: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await markSent(ready, await sendBatch(ready.map(message)));
        error = null;
        break;
      } catch (e) {
        error = String(e instanceof Error ? e.message : e).slice(0, 500);
        if (batchFailure(error).kind !== "busy") break;
        await pause(2000);
      }
    }
    if (error) {
      const why = batchFailure(error);
      if (why.kind === "refused" || why.kind === "busy") {
        // nothing was sent: back in line, and the run stops rather than meet the same refusal a batch at a time
        await prisma.campaignRecipient.updateMany({ where: { id: { in: readyIds } }, data: { status: "PENDING", error: null } });
        stopped = why.kind === "busy" ? "Resend is taking sends too slowly right now. Nobody in line was emailed; send again in a minute." : why.why;
        break;
      }
      if (why.kind === "unsure") {
        await prisma.campaignRecipient.updateMany({ where: { id: { in: readyIds } }, data: { error } }); // left SENDING: held
        stopped = why.why;
        break;
      }
      // something in this batch itself (one bad address refuses all hundred): one at a time, so only that person fails
      for (const x of ready) {
        try {
          const res = await sendEmail(message(x));
          await markSent([x], [res.id]);
        } catch (e) {
          await prisma.campaignRecipient.update({ where: { id: x.r.id }, data: { status: "FAILED", error: String(e instanceof Error ? e.message : e).slice(0, 500) } });
          failed++;
        }
        await pause(550);
      }
    }
    await pause(600);
  }
  const rows = await prisma.campaignRecipient.groupBy({ by: ["status"], where: { campaignId: id, status: { in: ["PENDING", "SENDING", "FAILED"] } }, _count: true });
  const n = (s: string) => rows.find((r) => r.status === s)?._count ?? 0;
  const status = statusAfterRun({ left: n("PENDING"), held: n("SENDING"), failed: n("FAILED"), stopped: Boolean(stopped) });
  await prisma.campaign.update({ where: { id }, data: { status, scheduledAt: null, ...(status === "SENDING" ? {} : { sentAt: new Date() }) } });
  return { sent, failed, skipped, left: n("PENDING"), held: n("SENDING"), stopped, more: status === "SENDING" };
}

/**
 * People held mid-send (it is not known whether Resend took their batch): look in Resend's own list of what it accepted since
 * the blast was made. There: they are sent. Not there: back in line. Never run while a send of this blast is working.
 */
export async function settleHeld(id: string): Promise<{ sent: number; back: number }> {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id }, select: { name: true, createdAt: true, followUpDays: true, subject: true } });
  const held = await prisma.campaignRecipient.findMany({ where: { campaignId: id, status: "SENDING" }, select: { id: true, contactId: true, contact: { select: { email: true, companyId: true } } } });
  if (!held.length) return { sent: 0, back: 0 };
  const want = new Map(held.map((h) => [(h.contact.email ?? "").toLowerCase(), h]));
  const found = new Map<string, { emailId: string; at: Date }>();
  let after: string | undefined;
  for (let page = 0; page < 80 && found.size < want.size; page++) {
    const list = await listSent(after);
    for (const e of list.rows) {
      const h = want.get((e.to[0] ?? "").toLowerCase());
      const at = new Date(e.createdAt);
      if (h && !found.has(h.id) && at >= campaign.createdAt && !e.subject.startsWith("[TEST]")) found.set(h.id, { emailId: e.id, at });
    }
    const last = list.rows[list.rows.length - 1];
    if (!list.more || !last || new Date(last.createdAt) < campaign.createdAt) break;
    after = last.id;
    await new Promise((res) => setTimeout(res, 600));
  }
  const days = parseDays(campaign.followUpDays);
  for (const h of held) {
    const f = found.get(h.id);
    if (!f) continue;
    await prisma.campaignRecipient.update({ where: { id: h.id }, data: { status: "SENT", sentVia: "resend", providerId: f.emailId, sentAt: f.at, lastSentAt: f.at, nextFollowUpAt: days[0] ? new Date(f.at.getTime() + days[0] * 86_400_000) : null, error: null } });
    await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: campaign.subject, body: `Email blast: ${campaign.name}`, contactId: h.contactId, companyId: h.contact.companyId, occurredAt: f.at }).catch(() => null);
  }
  const back = await prisma.campaignRecipient.updateMany({ where: { campaignId: id, status: "SENDING" }, data: { status: "PENDING", error: null } });
  const rows = await prisma.campaignRecipient.groupBy({ by: ["status"], where: { campaignId: id, status: { in: ["PENDING", "FAILED"] } }, _count: true });
  const n = (s: string) => rows.find((r) => r.status === s)?._count ?? 0;
  await prisma.campaign.update({ where: { id }, data: { status: statusAfterRun({ left: n("PENDING"), held: 0, failed: n("FAILED"), stopped: true }) } });
  return { sent: found.size, back: back.count };
}

/** Blasts whose time has come, and blasts left part way with people still in line (the page that was sending them was closed). */
export async function sendDueBlasts(): Promise<number> {
  const due = await prisma.campaign.findMany({ where: { OR: [{ status: "SCHEDULED", scheduledAt: { lte: new Date() } }, { mode: "BLAST", status: "SENDING", recipients: { some: { status: "PENDING" } } }] }, select: { id: true } });
  for (const c of due) await sendBlast(c.id).catch((e) => console.error("blast send failed", c.id, e));
  return due.length;
}

/** Nobody answered in N days: the same email again, as a reply on the same subject, until they answer or the steps run out. */
export async function runFollowUps(): Promise<{ followedUp: number; replied: number }> {
  if (!mailConfigured() || !sendsFromLiveSite(process.env.APP_URL)) return { followedUp: 0, replied: 0 };
  const due = await prisma.campaignRecipient.findMany({ where: { nextFollowUpAt: { lte: new Date() }, repliedAt: null, status: { in: ["SENT", "OPENED", "CLICKED"] } }, include: { contact: { include: { company: true } }, campaign: { include: { deal: true } } }, take: 400 });
  let followedUp = 0, replied = 0;
  for (const r of due) {
    // did they answer since the last send? (their reply lands in the sender's inbox and is logged by the mail sync)
    const reply = await prisma.activity.findFirst({ where: { type: "EMAIL", direction: "INBOUND", contactId: r.contactId, occurredAt: { gt: r.lastSentAt ?? r.sentAt ?? new Date(0) } }, select: { id: true } });
    if (reply || r.contact.unsubscribed || r.contact.departedAt) {
      await prisma.campaignRecipient.update({ where: { id: r.id }, data: { status: reply ? "REPLIED" : r.contact.unsubscribed ? "UNSUBSCRIBED" : "SKIPPED", repliedAt: reply ? new Date() : null, nextFollowUpAt: null } });
      if (reply) replied++;
      continue;
    }
    const days = parseDays(r.campaign.followUpDays);
    const step = r.followUpsSent + 1;
    if (step > days.length || !r.contact.email) {
      await prisma.campaignRecipient.update({ where: { id: r.id }, data: { nextFollowUpAt: null } });
      continue;
    }
    const ctx = { ...r.campaign, deal: r.campaign.deal as unknown as Record<string, unknown> | null };
    const { subject, html } = renderForRecipient(ctx, r);
    const nudge = `<p style="margin:0 0 16px;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#1a2321">${step === 1 ? "Following up on my note below in case it got buried." : "Circling back once more on the note below."}</p>`;
    try {
      const res = await sendEmail({ to: r.contact.email, subject: `Re: ${subject}`, html: nudge + html, replyTo: r.campaign.replyTo ?? undefined, headers: headersFor(r.contactId) });
      const now = new Date();
      const nextDays = days[step]; // the gap to the following step, if any
      await prisma.campaignRecipient.update({ where: { id: r.id }, data: { followUpsSent: step, lastSentAt: now, providerId: res.id, nextFollowUpAt: nextDays ? new Date(now.getTime() + nextDays * 86_400_000) : null } });
      await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: `Re: ${subject}`, body: `Email blast follow-up ${step}: ${r.campaign.name}`, contactId: r.contactId, companyId: r.contact.companyId, occurredAt: now }).catch(() => null);
      followedUp++;
    } catch (e) {
      await prisma.campaignRecipient.update({ where: { id: r.id }, data: { error: String(e instanceof Error ? e.message : e).slice(0, 300), nextFollowUpAt: null } });
    }
    await new Promise((res) => setTimeout(res, 400));
  }
  return { followedUp, replied };
}

/** One email to yourself with the blast exactly as the first recipient would get it. */
export async function sendTestBlast(id: string, toEmail: string): Promise<void> {
  if (!sendsFromLiveSite(process.env.APP_URL)) throw new Error(NOT_LIVE);
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id }, include: { deal: true, recipients: { take: 1, include: { contact: { include: { company: true } } } } } });
  const r = campaign.recipients[0];
  const fake = { contactId: r?.contactId ?? "test", openingLine: null, bodyOverride: null, contact: r?.contact ?? { firstName: "Test", lastName: "Recipient", email: toEmail, company: null } };
  const { subject, html } = renderForRecipient({ ...campaign, deal: campaign.deal as unknown as Record<string, unknown> | null }, fake);
  await sendEmail({ to: toEmail, subject: `[TEST] ${subject}`, html, replyTo: campaign.replyTo ?? undefined });
}

export type BlastStats = { total: number; pending: number; held: number; sent: number; opened: number; replied: number; autoReplies: number; unsubscribed: number; bounced: number; failed: number; skipped: number; followUps: number };

/**
 * The numbers for blasts, one row per blast (all of them, or the ones asked for). Counted from what is on file now, so a
 * blast's page and the Previous blasts list always agree (Dec 10, 2026):
 *   - sent: Resend took the email (bounces are counted apart);
 *   - replied: the person has written to us since their copy went out, read from the logged mail, so it is right on blasts
 *     with no follow-up too (the REPLIED status is only set when a follow-up comes due). Automatic replies (out of office)
 *     are counted apart and are not replies;
 *   - unsubscribed: asked off by the link since their copy went out, and still off.
 * Opens are not counted: open tracking is off at Resend.
 */
export async function blastSummaries(ids?: string[]): Promise<Map<string, BlastStats>> {
  const only = ids ?? [];
  const where = ids ? { campaignId: { in: ids } } : { campaign: { mode: "BLAST" } };
  const [byStatus, followUps, live] = await Promise.all([
    prisma.campaignRecipient.groupBy({ by: ["campaignId", "status"], where, _count: true }),
    prisma.campaignRecipient.groupBy({ by: ["campaignId"], where, _sum: { followUpsSent: true } }),
    prisma.$queryRaw<{ id: string; replied: bigint; auto: bigint; unsub: bigint }[]>`
      SELECT r."campaignId" AS id,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Activity" a WHERE a."contactId" = r."contactId" AND a.type = 'EMAIL' AND a.direction = 'INBOUND' AND a."occurredAt" > r."sentAt" AND coalesce(a.subject, '') !~* ${AUTO_REPLY})) AS replied,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Activity" a WHERE a."contactId" = r."contactId" AND a.type = 'EMAIL' AND a.direction = 'INBOUND' AND a."occurredAt" > r."sentAt" AND coalesce(a.subject, '') ~* ${AUTO_REPLY})) AS auto,
        count(*) FILTER (WHERE k.unsubscribed AND EXISTS (SELECT 1 FROM "Activity" a WHERE a."contactId" = r."contactId" AND a.type = 'NOTE' AND a.body = ${UNSUBSCRIBED_NOTE} AND a."occurredAt" > r."sentAt")) AS unsub
      FROM "CampaignRecipient" r JOIN "Campaign" c ON c.id = r."campaignId" JOIN "Contact" k ON k.id = r."contactId"
      WHERE c.mode = 'BLAST' AND r."sentAt" IS NOT NULL AND (cardinality(${only}::text[]) = 0 OR r."campaignId" = ANY(${only}::text[]))
      GROUP BY 1`,
  ]);
  const out = new Map<string, BlastStats>();
  const row = (id: string) => {
    if (!out.has(id)) out.set(id, { total: 0, pending: 0, held: 0, sent: 0, opened: 0, replied: 0, autoReplies: 0, unsubscribed: 0, bounced: 0, failed: 0, skipped: 0, followUps: 0 });
    return out.get(id)!;
  };
  for (const s of byStatus) {
    const r = row(s.campaignId);
    r.total += s._count;
    if (s.status === "PENDING") r.pending += s._count;
    else if (s.status === "SENDING") r.held += s._count;
    else if (["SENT", "OPENED", "CLICKED", "REPLIED"].includes(s.status)) r.sent += s._count;
    else if (s.status === "BOUNCED") r.bounced += s._count;
    else if (s.status === "FAILED") r.failed += s._count;
    else if (s.status === "SKIPPED") r.skipped += s._count;
    else if (s.status === "UNSUBSCRIBED") r.unsubscribed += s._count; // asked off before their copy went
    if (s.status === "OPENED" || s.status === "CLICKED") r.opened += s._count;
  }
  for (const f of followUps) row(f.campaignId).followUps = f._sum.followUpsSent ?? 0;
  for (const l of live) {
    const r = row(l.id);
    r.replied = Number(l.replied);
    r.autoReplies = Number(l.auto);
    r.unsubscribed += Number(l.unsub);
  }
  return out;
}

export async function blastStats(id: string): Promise<BlastStats> {
  return (await blastSummaries([id])).get(id) ?? { total: 0, pending: 0, held: 0, sent: 0, opened: 0, replied: 0, autoReplies: 0, unsubscribed: 0, bounced: 0, failed: 0, skipped: 0, followUps: 0 };
}

let lastKick = 0;
/** From page loads: anything due goes out; anyone quiet gets their follow-up. Cheap when nothing is due. */
export function kickBlasts(minMinutes = 5) {
  if (!mailConfigured() || !sendsFromLiveSite(process.env.APP_URL) || Date.now() - lastKick < minMinutes * 60_000) return;
  lastKick = Date.now();
  const run = async () => {
    await sendDueBlasts().catch(() => 0);
    await runFollowUps().catch(() => null);
  };
  void run();
}

export async function scheduleBlast(id: string, at: Date) {
  await prisma.campaign.update({ where: { id }, data: { scheduledAt: at, status: "SCHEDULED" } });
}
export async function cancelScheduleFor(id: string) {
  await prisma.campaign.update({ where: { id }, data: { scheduledAt: null, status: "DRAFT" } });
}
