"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/current-user";
import { createSendDrafts, finalizeEngagement, renderDealEmail, renderGeneralDealEmail, reviseDealEmail, sendPreviewToSelf, type LaunchItem, type SendItem } from "@/lib/send-deal";
import { cancelLaunch, kickPump, launchStatus, pumpLaunches, queueDealEmails, retryFailed, scheduleTime, type LaunchStatus } from "@/lib/launch-queue";

type Mode = "send" | "followup";
const KIND = (mode: Mode) => (mode === "followup" ? "FOLLOWUP" : "SEND") as "SEND" | "FOLLOWUP";
const STATE_KEY = (mode: Mode, round = 1) => (mode === "followup" ? (round > 1 ? `followupState${round}` : "followupState") : "sendState");
/**
 * A reach out someone else started: the first name of its owner, else null (Jonathan, Nov 23, 2026). Each person sends and follows up
 * on their own reach outs; a follow-up replies to the original email, which sits in the owner's mailbox. Deals are not affected.
 */
async function reachOutOwnedByOther(dealId: string, meId: string): Promise<string | null> {
  const d = await prisma.deal.findUnique({ where: { id: dealId }, select: { stage: true, ownerId: true, owner: { select: { name: true } } } });
  if (!d || d.stage !== "Outreach" || !d.ownerId || d.ownerId === meId) return null;
  return d.owner?.name?.split(" ")[0] ?? "a colleague";
}
/** The pump runs on the server from here on; when it cannot be reached (no CRON_SECRET locally), this request pumps for a while itself. */
async function drive(mailbox: string) {
  if (!(await kickPump())) after(() => pumpLaunches(mailbox, 270_000).catch(() => null));
}

/** A group added on the Send deal page: its usual person joins the progress report as Deal Not Sent, so the firm has a token to send (Jonathan, Oct 1, 2026). */
export async function addFirmAction(dealId: string, companyId: string): Promise<{ ok: boolean; reason?: string }> {
  const { bestContactForCompany } = await import("@/lib/engagement");
  const { isSponsorSide } = await import("@/lib/report-guard");
  const c = await bestContactForCompany(companyId);
  if (!c) return { ok: false, reason: "Nobody with an email at that firm yet; add a contact first." };
  if (await isSponsorSide(dealId, c.id)) return { ok: false, reason: "That firm is on the sponsor's side of this deal." };
  const exists = await prisma.dealInvestor.findFirst({ where: { dealId, contact: { companyId } } });
  if (!exists) await prisma.dealInvestor.create({ data: { dealId, contactId: c.id, status: 1 } });
  revalidatePath(`/deals/${dealId}/send`);
  revalidatePath(`/deals/${dealId}`);
  revalidatePath(`/deals/${dealId}/tracker`);
  return { ok: true };
}

/** A first name typed into a firm's greeting is that person's first name from now on (Jonathan, Oct 1, 2026). */
export async function learnFirstNameAction(contactId: string, firstName: string): Promise<{ ok: boolean }> {
  const name = firstName.trim().replace(/[^A-Za-z'’.-]/g, "").slice(0, 40);
  if (!name) return { ok: false };
  await prisma.contact.update({ where: { id: contactId }, data: { firstName: name } }).catch(() => null);
  return { ok: true };
}

export async function finalizeEngagementAction(dealId: string, keepCompanyIds: string[], addCompanyIds: string[]) {
  const r = await finalizeEngagement(dealId, keepCompanyIds, addCompanyIds);
  revalidatePath(`/deals/${dealId}`);
  revalidatePath(`/deals/${dealId}/tracker`);
  revalidatePath("/deals");
  return r;
}

export async function searchInvestorCompanies(q: string) {
  if (!q.trim()) return [];
  const rows = await prisma.company.findMany({ where: { roles: { contains: "Investor" }, name: { contains: q, mode: "insensitive" } }, select: { id: true, name: true }, take: 8, orderBy: { name: "asc" } });
  return rows;
}

/** Live preview of one recipient's email as it will be drafted. */
export async function previewDealEmail(dealId: string, templateId: string, contactId: string, openingLine: string | null, bodyOverride: string | null) {
  const me = await currentUser();
  const { withChildren } = await import("@/lib/portfolio");
  const deal = await withChildren(await prisma.deal.findUniqueOrThrow({ where: { id: dealId } }));
  const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId }, include: { company: true } });
  const r = await renderDealEmail({ templateId, deal: deal as unknown as Record<string, unknown>, contact, company: contact.company, openingLine, bodyOverride, senderName: me?.name ?? "RJL Capital Advisors", mailbox: me?.email ?? "jonathan@rjlcapadvisors.com" });
  return { subject: r.subject, html: r.html };
}

export async function createSendDraftsAction(dealId: string, templateId: string, items: SendItem[]) {
  const me = await currentUser();
  if (!me) return { ok: false as const, reason: "Sign in with Microsoft (bottom of the sidebar) so the drafts are created in your own mailbox." };
  const results = await createSendDrafts(dealId, templateId, items, me.email, me.name);
  revalidatePath(`/deals/${dealId}`);
  revalidatePath(`/deals/${dealId}/tracker`);
  revalidatePath(`/deals/${dealId}/send`);
  return { ok: true as const, results };
}

/** LAUNCH: queue one email per firm, send the first now, the rest one every 30 seconds while the page keeps pumping. */
export async function launchAction(dealId: string, items: LaunchItem[], fileKeys?: string[], mode: Mode = "send", round = 1, sendAt?: string | null) {
  const me = await currentUser();
  if (!me) return { ok: false as const, reason: "Sign in with Microsoft (bottom of the sidebar) so the emails go from your own mailbox." };
  const other = await reachOutOwnedByOther(dealId, me.id);
  if (other) return { ok: false as const, reason: `This is ${other}'s reach out: its emails and follow-ups go from ${other}'s mailbox, so ${other} launches them. Start your own from Sponsor search or Investor search.` };
  // follow-ups set for a later time (Dec 18, 2026): queued now, sent by the minute scheduler from that moment on
  const when = mode === "followup" ? scheduleTime(sendAt) : null;
  if (when && "error" in when) return { ok: false as const, reason: when.error };
  await queueDealEmails(dealId, items, me.email, fileKeys, { followup: mode === "followup", round, sendAt: when?.at ?? null });
  if (!when) {
    await pumpLaunches(me.email, 5_000);
    // the server keeps sending on its own from here (the pump route calls itself while anything is queued)
    await drive(me.email);
  }
  revalidatePath(`/deals/${dealId}`);
  revalidatePath(`/deals/${dealId}/tracker`);
  revalidatePath(`/deals/${dealId}/send`);
  revalidatePath("/");
  return { ok: true as const, status: await launchStatus(dealId, KIND(mode)) };
}

/** Called by the Send deal page every few seconds while a launch is running: send the next email if 30 seconds have passed. */
export async function pumpLaunchAction(dealId: string, mode: Mode = "send"): Promise<LaunchStatus> {
  const me = await currentUser();
  if (me) await pumpLaunches(me.email, 4_000).catch(() => null);
  const st = await launchStatus(dealId, KIND(mode)); // bounces are matched by the minute pump run, not here (a 27 s inbox read on every poll)
  // a long pump in the background only when nobody is pacing this mailbox right now (no send in the last gap)
  // the database's minute scheduler drives the pump; the page's own poll only sends what is due right now
  if (st.queued === 0) {
    revalidatePath(`/deals/${dealId}`);
    revalidatePath(`/deals/${dealId}/tracker`);
  }
  return st;
}

export async function previewToMeAction(dealId: string, item: LaunchItem, fileKeys?: string[]) {
  const me = await currentUser();
  if (!me) return { ok: false, error: "Sign in with Microsoft first." };
  return sendPreviewToSelf(dealId, item, me.email, fileKeys);
}

/** The General email: the deal email with nobody's name, which every firm's email derives from. */
export async function previewGeneralEmail(dealId: string, templateId: string) {
  const me = await currentUser();
  const r = await renderGeneralDealEmail({ templateId, dealId, senderName: me?.name ?? "RJL Capital Advisors", mailbox: me?.email ?? "jonathan@rjlcapadvisors.com" });
  return { subject: r.subject, html: r.html };
}

/** The follow-up's General email: a line asking for a read, with the name slot, above the quoted deal email (Jonathan, Oct 1, 2026). */
/** End this launch (Jonathan, Oct 8, 2026): nothing more goes out of it; what was sent stays sent. */
export async function cancelLaunchAction(dealId: string, mode: Mode = "send"): Promise<{ ok: true; ended: number; status: LaunchStatus }> {
  const ended = await cancelLaunch(dealId, KIND(mode));
  revalidatePath(`/deals/${dealId}`);
  revalidatePath(`/deals/${dealId}/send`);
  revalidatePath(`/deals/${dealId}/followup`);
  return { ok: true, ended, status: await launchStatus(dealId, KIND(mode)) };
}

/** The follow-up line: round 1 asks for confirmation of receipt; the final round (2) says it is the last note (Jonathan, Oct 8, 2026). */
export async function previewFollowupEmail(dealId: string, round = 1) {
  const { FIRST_NAME_MARKER } = await import("@/lib/first-name-marker");
  const { signatureFor } = await import("@/lib/followup");
  const me = await currentUser();
  const signature = me ? await signatureFor(me.email).catch(() => "") : "";
  const deal = await prisma.deal.findUnique({ where: { id: dealId } });
  const first = await prisma.dealLaunch.findFirst({ where: { dealId, kind: "SEND", status: { in: ["SENT", "BOUNCED"] } }, orderBy: { createdAt: "asc" }, select: { subject: true } });
  // a reach out's first follow-up starts from its own template when there is one (outreach.ts, Dec 7, 2026); the subject stays the reply's
  if (deal && round === 1) {
    const { isOutreach, outreachAudience, outreachFollowupTemplate } = await import("@/lib/outreach");
    const tpl = isOutreach(deal) ? await outreachFollowupTemplate(outreachAudience(deal.details)).catch(() => null) : null;
    if (tpl) {
      const r = await renderDealEmail({ templateId: tpl.id, deal: deal as unknown as Record<string, unknown>, contact: { firstName: FIRST_NAME_MARKER, lastName: "", email: "", id: "" }, company: null, openingLine: "hope you are well.", bodyOverride: null, senderName: me?.name ?? "RJL Capital Advisors", mailbox: me?.email ?? "jonathan@rjlcapadvisors.com" });
      return { subject: first ? `RE: ${first.subject}` : `RE: ${deal.name}`, html: r.html };
    }
  }
  const F = "font-family:Calibri,Arial,sans-serif;font-size:11pt;";
  const line = round > 1
    ? `Hi ${FIRST_NAME_MARKER} - following up one last time on ${deal?.propertyName ?? "the below"}. If it is not a fit for you right now, no problem at all; a quick note either way would be appreciated so I can close the loop with the sponsor.`
    : `Hi ${FIRST_NAME_MARKER} - please confirm receipt of the below, and let me know if ${deal?.propertyName ?? "this"} is something you would like to take a closer look at.`;
  return { subject: first ? `RE: ${first.subject}` : `RE: ${deal?.propertyName ?? deal?.name ?? "the deal"}`, html: `<div style="${F}"><p style="margin:0 0 10pt 0;${F}">${line}</p>${signature ? `<div data-signature="1">${signature}</div>` : ""}</div>` };
}

/** "Emphasize the business plan more": Claude edits the General email as asked. */
export async function reviseGeneralEmailAction(dealId: string, subject: string, html: string, instruction: string, templateId?: string | null, fields?: Record<string, string> | null) {
  if (!instruction.trim()) return { error: "Say what to change." };
  const me = await currentUser();
  try {
    const r = await reviseDealEmail({ dealId, subject, html, instruction, templateId, fields, senderName: me?.name ?? undefined, mailbox: me?.email ?? undefined });
    if (!("error" in r) && r.changes.length) { revalidatePath(`/deals/${dealId}`); revalidatePath(`/deals/${dealId}/send`); }
    return r;
  } catch (e) {
    return { error: `That did not go through: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` };
  }
}

/** "Refresh from latest info": the newest model on the deal is read into the ticket; the page then re-flows the email around the edits. */
export async function refreshFromLatestAction(dealId: string) {
  const me = await currentUser();
  try {
    const r = await (await import("@/lib/send-deal")).refreshTicketFromLatest(dealId, me?.name ?? undefined);
    if (r.changes.length) { revalidatePath(`/deals/${dealId}`); revalidatePath(`/deals/${dealId}/send`); }
    return r;
  } catch (e) {
    return { error: `Could not read the latest model: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` };
  }
}

/**
 * The Send deal and Follow ups pages ask this once a minute while they are open: which tracker rows moved since `since` (the `at`
 * of the last answer), so a firm's token changes colour and place when its answer comes in. Without `since`, every row. Two
 * columns and, after the first ask, only the rows that changed: it costs next to nothing to leave a page open all day.
 */
export async function rowStagesAction(dealId: string, since: string | null): Promise<{ at: string; rows: [string, number][] }> {
  const at = new Date();
  const from = since ? new Date(since) : null;
  // two minutes of overlap: the rows are stamped by whichever server wrote them, and the clocks need not agree to the second
  const after = from && !Number.isNaN(from.getTime()) ? new Date(from.getTime() - 120_000) : null;
  const rows = await prisma.dealInvestor.findMany({ where: { dealId, ...(after ? { updatedAt: { gt: after } } : {}) }, select: { id: true, status: true } });
  return { at: at.toISOString(), rows: rows.map((r) => [r.id, r.status]) };
}

/** Autosave for the Send deal page: the General email, per-firm edits, who gets what, files, template. Kept on the deal. */
export async function saveSendStateAction(dealId: string, state: Record<string, unknown>, mode: Mode = "send", round = 1) {
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { details: true } });
  if (!deal) return { ok: false as const };
  // looking at a colleague's reach out saves nothing onto it: the page autosaves on open, and Jonathan's visit had put his signature in Aviel's General follow-up (Nov 23, 2026)
  const me = await currentUser();
  if (!me) return { ok: false as const }; // nobody signed in (the local preview, which reads the live database): look only, so opening a Send page there never writes over the saved state of a deal someone is sending (Nov 25, 2026)
  if (await reachOutOwnedByOther(dealId, me.id)) return { ok: false as const };
  const details = JSON.parse(deal.details || "{}") as Record<string, unknown>;
  details[STATE_KEY(mode, round)] = state;
  await prisma.deal.update({ where: { id: dealId }, data: { details: JSON.stringify(details) } });
  return { ok: true as const };
}

/** After the letter is signed the sponsor can still strike or add a group: the agreed list and the progress report follow, the stage stays. */
export async function updateAgreedGroupsAction(dealId: string, keepCompanyIds: string[], addCompanyIds: string[]) {
  const r = await finalizeEngagement(dealId, keepCompanyIds, addCompanyIds, { markSigned: false });
  revalidatePath(`/deals/${dealId}`);
  return r;
}

/** Failed emails go back in the queue and the sending resumes at the paced rate. */
export async function retryFailedAction(dealId: string, mode: Mode = "send"): Promise<{ ok: true; requeued: number; status: LaunchStatus } | { ok: false; reason: string }> {
  const me = await currentUser();
  if (!me) return { ok: false, reason: "Sign in with Microsoft (bottom of the sidebar) so the emails go from your own mailbox." };
  const requeued = await retryFailed(dealId, KIND(mode));
  await pumpLaunches(me.email, 5_000);
  await drive(me.email);
  revalidatePath(`/deals/${dealId}/send`);
  return { ok: true, requeued, status: await launchStatus(dealId, KIND(mode)) };
}
