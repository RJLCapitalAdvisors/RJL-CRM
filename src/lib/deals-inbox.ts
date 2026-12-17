import { prisma } from "@/lib/db";
import { addAttachment, copyAttachment, graph, graphConfigured, listAttachments, type GraphAttachment } from "@/lib/graph";
import { assembleDealText, attachmentToText, emailHtmlToText } from "@/lib/attachments";
import { missingFor, itemLabel } from "@/lib/checklist";
import { loadChecklist } from "@/lib/required-items";
import { intro, metricsHtml, subjectLine } from "@/lib/deal-copy";
import { renderDealTemplate, templateForDeal } from "@/lib/deal-template";
import { processIntake } from "@/app/intake/actions";
import { applyForwarderInstructions } from "@/lib/forwarder-notes";
import { detectMultipleDeals, extractDealFacts, matchExistingDeal, mergeIntoDeal, recordDealEmail, recordDealFiles, recordLinkFiles, showVal, type MergeResult } from "@/lib/deal-knowledge";
import { fetchCloudFiles, findCloudLinks } from "@/lib/cloud-links";
import { enrichFromCalls } from "@/lib/fireflies";

/**
 * The deals@ mailbox. Every new email there is a deal someone on the team forwarded:
 *   1. read the email plus its PDF / Excel attachments,
 *   2. run the extractor and create the deal ticket (Deal Received) with everything we could fill in,
 *   3. reply on the same thread with the deal written the way it would go to investors, followed by
 *      the checklist items (acquisitions or development) that are still missing.
 * Each message is processed once (DealIntake.messageId).
 */

const MAILBOX = () => process.env.DEALS_MAILBOX ?? "deals@rjlcapadvisors.com";
const INTERNAL = /@(rjlcapadvisors|rjlequities)\.com$/i;
const q = (s: string) => encodeURIComponent(s);

type Msg = { id: string; internetMessageId?: string; subject: string | null; receivedDateTime: string; hasAttachments?: boolean; isRead?: boolean; from?: { emailAddress: { address: string; name?: string } }; body?: { contentType: string; content: string } };
type Att = { "@odata.type": string; id: string; name: string; contentType: string | null; size: number; isInline: boolean };

/** "From: Jane Doe <jane@sponsor.com>" inside a forwarded email: the person who really sent the deal. */
function forwardedSender(text: string): { name: string | null; email: string | null } {
  const m = text.match(/^\s*From:\s*(.+?)\s*<([^>\s]+@[^>\s]+)>/im) ?? text.match(/^\s*From:\s*([^\n<]*?)\s*(?:mailto:)?([\w.+-]+@[\w.-]+\.\w+)/im);
  if (!m) return { name: null, email: null };
  const email = m[2].toLowerCase();
  return INTERNAL.test(email) ? { name: null, email: null } : { name: m[1].replace(/["']/g, "").trim() || null, email };
}

async function readAttachments(messageId: string): Promise<{ names: string[]; texts: { name: string; text: string }[] }> {
  const r = await graph<{ value: Att[] }>(`/users/${q(MAILBOX())}/messages/${q(messageId)}/attachments?$select=id,name,contentType,size,isInline`);
  const names: string[] = [];
  const texts: { name: string; text: string }[] = [];
  for (const a of r.value) {
    if (a.isInline || a["@odata.type"] !== "#microsoft.graph.fileAttachment") continue;
    names.push(a.name);
    if (a.size > 25 * 1024 * 1024) continue;
    const bytes = new Uint8Array(await graph<ArrayBuffer>(`/users/${q(MAILBOX())}/messages/${q(messageId)}/attachments/${q(a.id)}/$value`, { raw: true }));
    const text = await attachmentToText(a.name, a.contentType, bytes);
    if (text) texts.push({ name: a.name, text });
  }
  return { names, texts };
}

export async function replyHtml(deal: Record<string, unknown>, dealUrl: string, linkNotes: string[] = []): Promise<string> {
  await (await import("@/lib/index-rates")).ensureIndexRates().catch(() => ({}));
  const missing = missingFor(deal as never);
  const strategy = (deal.strategy as string | null) ?? null;
  const font = "font-family:Calibri,Arial,sans-serif;font-size:11pt;";
  // the deal as the fitting template would send it (Sep 23, 2026: a condo pref development reads from its own template); the house copy when none fits
  const tpl = await templateForDeal(deal as never).catch(() => null);
  const drafted = tpl ? renderDealTemplate(tpl, deal) : null;
  const list = missing.length
    ? `<ol style="margin:4pt 0 0 18pt;${font}">${missing.map((it) => `<li>${itemLabel(it, strategy)}</li>`).join("")}</ol>`
    : `<p style="${font}">Nothing. The ${strategy === "Development" ? "development" : "acquisitions"} checklist is complete.</p>`;
  return `<div style="${font}">
<p>Deal ticket created: <a href="${dealUrl}">${deal.propertyName ?? deal.name}</a> (Deal Received).</p>
<p><b>How it would read to investors</b></p>
<div style="border-left:3px solid #b7cfe8;padding:6pt 10pt;margin:0 0 12pt 0;">
${drafted ? `<p style="margin:0 0 8pt 0;"><b>Subject:</b> ${drafted.subject}</p>${drafted.html}<p style="margin:8pt 0 0 0;color:#6b716e;font-size:9pt;">Written with the template "${tpl!.name}". A blank is a placeholder the ticket could not fill yet.</p>` : `<p style="margin:0 0 8pt 0;"><b>Subject:</b> ${subjectLine(deal)}</p>
<p style="margin:0 0 8pt 0;white-space:pre-wrap;">${intro(deal)}</p>
${metricsHtml(deal)}`}
</div>
<p><b>Still missing${strategy ? ` (${strategy === "Development" ? "development" : "acquisitions"} checklist)` : ""}</b></p>
${list}
${linkNotes.length ? `<p><b>Links I could not open</b></p><ul style="margin:0 0 10pt 18pt;">${linkNotes.map((n) => `<li>${n}</li>`).join("")}</ul>` : ""}
<p style="color:#6b716e;font-size:9pt;">Reply to the sponsor for the missing items; when their answers come back to this mailbox the ticket updates itself. Edit anything on the ticket in the CRM.</p>
</div>`;
}

/**
 * The summary goes back on the same thread with the deal files on it: whatever was attached to the forward, plus
 * the documents pulled from Dropbox / Drive / OneDrive links (stashed on a "CRM Files" message), so the reply is
 * the one email that carries the parsed deal and its documents together.
 */
export async function replyOnThread(msg: Msg, html: string, fileSources: { mailbox: string; messageId: string }[] = []) {
  const draft = await graph<{ id: string }>(`/users/${q(MAILBOX())}/messages/${q(msg.id)}/createReply`, { method: "POST", body: JSON.stringify({}) });
  const to = msg.from?.emailAddress.address ? [{ emailAddress: { address: msg.from.emailAddress.address } }] : [];
  await graph(`/users/${q(MAILBOX())}/messages/${q(draft.id)}`, { method: "PATCH", body: JSON.stringify({ body: { contentType: "html", content: html }, toRecipients: to }) });
  const seen = new Set<string>();
  for (const src of [{ mailbox: MAILBOX(), messageId: msg.id }, ...fileSources]) {
    const atts = await listAttachments(src.mailbox, src.messageId).catch(() => [] as GraphAttachment[]);
    for (const a of atts) {
      if (a.isInline || a["@odata.type"] !== "#microsoft.graph.fileAttachment" || /.(png|jpe?g|gif|bmp)$/i.test(a.name) || seen.has(a.name.toLowerCase())) continue;
      seen.add(a.name.toLowerCase());
      try {
        if (src.mailbox.toLowerCase() === MAILBOX().toLowerCase()) await copyAttachment(src.mailbox, src.messageId, a, draft.id);
        else {
          const bytes = new Uint8Array(await graph<ArrayBuffer>(`/users/${q(src.mailbox)}/messages/${q(src.messageId)}/attachments/${q(a.id)}/$value`, { raw: true }));
          await addAttachment(MAILBOX(), draft.id, { name: a.name, contentType: a.contentType ?? "application/octet-stream", bytes });
        }
      } catch (e) {
        console.error("deals@ reply attachment failed", a.name, e);
      }
    }
  }
  await graph(`/users/${q(MAILBOX())}/messages/${q(draft.id)}/send`, { method: "POST" });
}

/**
 * RJL's own outreach (our pipeline list sent to a capital source, or their reply to it) is not a sponsor submission: the
 * extractor names RJL as the sponsor. Oct 13, 2026: Aviel forwarded Caliber's reply to his "OZ Dealflow" email and the
 * several-deals path opened seven tickets with RJL as the sponsor, one per line of our own pipeline.
 */
async function isOwnSponsor(dealId: string): Promise<boolean> {
  const d = await prisma.deal.findUnique({ where: { id: dealId }, select: { sponsorName: true, sponsorCompany: { select: { domain: true, name: true } } } });
  if (!d) return false;
  const dom = (d.sponsorCompany?.domain ?? "").toLowerCase();
  return /^(rjlcapadvisors|rjlequities)\.com$/.test(dom) || /^rjl\b/i.test((d.sponsorName ?? d.sponsorCompany?.name ?? "").trim());
}
/** No ticket for our own outreach: the ticket just made is removed, the forwarder's "remember to..." still becomes a to-do, and deals@ says so. */
async function fileOwnOutreach(msg: Msg, ext: string, dealIds: string[], forwarder: string | null, bodyText: string, rawText: string): Promise<{ skipped: string }> {
  const notes = "RJL's own outreach (our pipeline sent to a capital source): no ticket opened";
  await prisma.dealIntake.updateMany({ where: { dealId: { in: dealIds } }, data: { dealId: null, status: "CONVERTED", notes } }).catch(() => null);
  for (const id of dealIds) await prisma.deal.delete({ where: { id } }).catch((e) => console.error("own-outreach ticket removal failed", id, e));
  let todoLine = "";
  if (forwarder) {
    const { looksLikeReminder, createTodoFromEmail } = await import("@/lib/todos");
    if (looksLikeReminder(bodyText, msg.subject)) {
      const todo = await createTodoFromEmail({ userEmail: forwarder, subject: msg.subject, bodyText, messageId: ext }).catch(() => null);
      if (todo) todoLine = `<p>Added to your To do list on the Dashboard: <b>${todo.text.replace(/</g, "&lt;")}</b></p>`;
    }
  }
  const row = { source: "WEBHOOK", fromEmail: forwarder ?? msg.from?.emailAddress.address ?? null, toEmail: MAILBOX(), subject: msg.subject, rawText: rawText.slice(0, 200_000), extracted: "{}", missing: "[]", status: "CONVERTED", notes };
  await prisma.dealIntake.upsert({ where: { messageId: ext }, create: { ...row, messageId: ext }, update: row }).catch(() => null);
  await replyOnThread(msg, `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt"><p>This reads as RJL's own outreach (our pipeline sent to a capital source), not a sponsor submission, so no ticket was opened.</p>${todoLine}</div>`).catch((e) => console.error("own-outreach reply failed", e));
  await graph(`/users/${q(MAILBOX())}/messages/${q(msg.id)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) }).catch(() => {});
  return { skipped: "own outreach" };
}

/**
 * After a follow-up lands on a ticket, the deal email as it now stands goes to whoever sent the follow-up in (or the deal's
 * owner when a sponsor wrote straight to deals@), so the latest numbers can be seen at once (Jonathan, Oct 20, 2026: "resend
 * the deal email as well so I could see it anew"). The template is the one the Send page last used for the deal, else the
 * fitting house template; no attachments, it is a look, not a send.
 */
export async function previewDealEmailAfterFollowup(dealId: string, to: string): Promise<boolean> {
  try {
    const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { id: true, name: true, propertyName: true, assetClass: true, strategy: true, executionType: true, requestType: true, details: true } });
    if (!deal) return false;
    const det = (() => { try { return JSON.parse(deal.details || "{}") as Record<string, unknown>; } catch { return {}; } })();
    const saved = (det.sendState as { templateId?: string } | undefined)?.templateId ?? null;
    const { templateForDeal } = await import("@/lib/deal-template");
    const templateId = (saved && (await prisma.emailTemplate.findUnique({ where: { id: saved }, select: { id: true } }))?.id) || (await templateForDeal(deal))?.id || null;
    if (!templateId) return false;
    const user = await prisma.user.findFirst({ where: { email: { equals: to, mode: "insensitive" } }, select: { name: true } });
    const { renderGeneralDealEmail, sendMessage } = await import("@/lib/send-deal");
    const r = await renderGeneralDealEmail({ templateId, dealId, senderName: user?.name ?? "RJL Capital Advisors", mailbox: to });
    const note = `<p style="margin:0 0 12pt 0;font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#6b716e;">The deal email as it now stands, after the follow-up just read into <b>${(deal.propertyName ?? deal.name).replace(/</g, "&lt;")}</b>. A look, not a send: nobody else got this and the attachments are left off. Launch from the Send deal page when it reads right.</p>`;
    await sendMessage(to, [to], `[PREVIEW] ${r.subject}`, note + r.html, null);
    return true;
  } catch (e) {
    console.error("deal email preview after follow-up failed", dealId, String(e).slice(0, 200));
    return false;
  }
}

export async function processDealsMessage(messageId: string): Promise<{ dealId: string; replied: boolean } | { skipped: string }> {
  await loadChecklist(); // the Required Items List as Jonathan last edited it
  const msg = await graph<Msg>(`/users/${q(MAILBOX())}/messages/${q(messageId)}?$select=id,internetMessageId,subject,receivedDateTime,hasAttachments,isRead,from,body,conversationId`);
  const ext = msg.internetMessageId ?? msg.id;
  const fromAddr = msg.from?.emailAddress.address?.toLowerCase() ?? "";
  if (fromAddr === MAILBOX().toLowerCase()) return { skipped: "our own reply" };
  // Sep 17 (Jordan Yarosh's three hotels): a five minute function limit ended the run after the third ticket, before the
  // reply and the mark-read, and a later sweep saw "already processed" and never replied. So: a claim row goes in first
  // (a second, parallel run skips), a claim older than eight minutes is a dead run and is resumed (tickets already
  // made are reused by their keys), and a processed message that is still unread gets its reply sent now.
  const existing = await prisma.dealIntake.findUnique({ where: { messageId: ext } });
  if (existing) {
    const ageMs = Date.now() - existing.createdAt.getTime();
    if (existing.status === "PROCESSING") {
      if (ageMs < 8 * 60_000) return { skipped: "in progress" };
      await prisma.dealIntake.delete({ where: { id: existing.id } }).catch(() => null); // a dead run: start again, reusing what it made
    } else if (msg.isRead === false && ageMs > 5 * 60_000) {
      return finishUnreplied(msg, ext);
    } else return { skipped: "already processed" };
  }
  const claimed = await prisma.dealIntake.create({ data: { messageId: ext, status: "PROCESSING", source: "WEBHOOK", subject: msg.subject, fromEmail: fromAddr || null, toEmail: MAILBOX(), rawText: "" } }).catch(() => null);
  if (!claimed) return { skipped: "in progress" };
  const releaseClaim = () => prisma.dealIntake.deleteMany({ where: { messageId: ext, status: "PROCESSING" } }).catch(() => null);

  const bodyText = msg.body?.contentType === "html" ? emailHtmlToText(msg.body.content) : (msg.body?.content ?? "");
  // a team member's "remind me to handle this" is a to-do for their dashboard, not a deal (Jonathan, Sep 22, 2026)
  if (INTERNAL.test(fromAddr)) {
    const { looksLikeReminder, createTodoFromEmail } = await import("@/lib/todos");
    if (looksLikeReminder(bodyText, msg.subject)) {
      const todo = await createTodoFromEmail({ userEmail: fromAddr, subject: msg.subject, bodyText, messageId: ext }).catch(() => null);
      await prisma.dealIntake.update({ where: { messageId: ext }, data: { status: "CONVERTED", rawText: bodyText.slice(0, 20_000), notes: `To-do for ${fromAddr}: ${todo?.text ?? ""}` } }).catch(() => null);
      const html = `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt"><p>Added to your To do list on the Dashboard:</p><p><b>${(todo?.text ?? msg.subject ?? "").replace(/</g, "&lt;")}</b>${todo?.people.length ? `<br><span style="color:#555">${todo.people.map((p) => p.replace(/</g, "&lt;")).join(", ")}</span>` : ""}</p><p style="color:#555">Dismiss it there once it is handled.</p></div>`;
      await replyOnThread(msg, html).catch((e) => console.error("to-do reply failed", e));
      await graph(`/users/${q(MAILBOX())}/messages/${q(msg.id)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) }).catch(() => {});
      return { skipped: "to-do" };
    }
  }
  const { names, texts } = msg.hasAttachments ? await readAttachments(msg.id) : { names: [], texts: [] };
  // Drive / Dropbox / OneDrive / Box links in the email: their documents count as attachments
  const cloud = await fetchCloudFiles(findCloudLinks(msg.body?.content, bodyText)).catch(() => ({ files: [], notes: [] as string[] }));
  for (const f of cloud.files) {
    if (names.some((n) => n.toLowerCase() === f.name.toLowerCase())) continue;
    names.push(f.name);
    const text = await attachmentToText(f.name, f.contentType, f.bytes).catch(() => null);
    if (text) texts.push({ name: f.name, text });
  }
  const linkFiles = cloud.files.map((f) => ({ name: f.name, contentType: f.contentType, size: f.size, url: f.url, source: f.source }));
  const rawText = assembleDealText(bodyText, texts);
  const fwd = forwardedSender(bodyText);
  const external = !INTERNAL.test(fromAddr);
  const cleanSubject = (msg.subject ?? "").replace(/^\s*((fw|fwd|re):\s*)+/i, "");
  const received = new Date(msg.receivedDateTime ?? Date.now());
  // keep the pulled documents on a message in deals@ ("CRM Files"), so they serve and send like any attachment
  const { stashFiles } = await import("@/lib/file-store");
  const stashes = cloud.files.length ? await stashFiles(cloud.files, cleanSubject || "deal files").catch((e) => { console.error("stash failed", e); return []; }) : [];
  const fileSources = stashes.map((st) => ({ mailbox: st.mailbox, messageId: st.graphId }));
  const recordPulled = async (dealId: string, messageKey: string, only?: string[]) => {
    const keep = (n: string) => !only || only.some((x) => x.toLowerCase() === n.toLowerCase());
    if (stashes.length) {
      let n = 0;
      for (const st of stashes) n += await recordDealFiles(dealId, st.mailbox, st.graphId, external ? fromAddr : fwd.email, received, st.atts.filter((a) => keep(a.name))).catch(() => 0);
      return n;
    }
    return recordLinkFiles(dealId, messageKey, linkFiles.filter((f) => keep(f.name)), external ? fromAddr : fwd.email, received).catch(() => 0);
  };

  // Several deals in one email (three models, two OMs)? Decide that first, so each joins or opens its own ticket.
  // a reply on a thread already filed under a deal is one deal unless it carries several files (Oct 14, 2026: one Claude read fewer per follow-up)
  const threadId = (msg as Msg & { conversationId?: string }).conversationId ?? null;
  const onKnownThread = !!threadId && !!(await prisma.dealEmail.findFirst({ where: { conversationId: threadId }, select: { id: true } }).catch(() => null));
  const splitFirst = names.length >= 2 || (bodyText.length > 400 && !onKnownThread) ? await detectMultipleDeals(bodyText, names, texts).catch(() => []) : [];

  // Is this about a deal we already have? Then it is a follow-up: files and answers join that ticket.
  const existingId = splitFirst.length > 1 ? null : await matchExistingDeal({ conversationId: (msg as Msg & { conversationId?: string }).conversationId ?? null, subject: cleanSubject, bodyText, senderEmail: external ? fromAddr : fwd.email, attachmentNames: names, attachmentText: texts.map((t) => `=== ${t.name} ===\n${t.text.slice(0, 1500)}`).join("\n") });
  if (existingId) {
    // the claim stays until the reply is sent: it used to be released here, so three runs that arrived together (the
    // mailbox notification, the minute job and a page load) each processed the follow-up and each replied (Cudjoe Key, Oct 8, 2026)
    // a file the ticket already holds (the OM resent with the sponsor's answers) was read when it first came; only what is new is read now (Oct 7, 2026)
    const known = new Set((await prisma.dealFile.findMany({ where: { dealId: existingId }, select: { name: true } })).map((f) => f.name.toLowerCase()));
    const fresh = texts.filter((t) => !known.has(t.name.toLowerCase()));
    const resent = texts.filter((t) => known.has(t.name.toLowerCase())).map((t) => t.name);
    const followText = assembleDealText(bodyText + (resent.length ? `\n\n[Attached again, already on the ticket and read before: ${resent.join(", ")}]` : ""), fresh);
    await recordDealEmail(existingId, { messageId: ext, graphId: msg.id, conversationId: (msg as Msg & { conversationId?: string }).conversationId ?? null, subject: msg.subject, fromEmail: external ? fromAddr : fwd.email, receivedAt: received, kind: "FOLLOWUP" });
    const files = (msg.hasAttachments ? await recordDealFiles(existingId, MAILBOX(), msg.id, external ? fromAddr : fwd.email, received).catch(() => 0) : 0) + (await recordPulled(existingId, ext));
    const facts = await extractDealFacts(existingId, followText, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`, { mayEnterFaq: true }).catch(() => 0);
    // a deal that was lost and comes back: the new documents overwrite the old figures (Jonathan, Sep 25, 2026); then every file is read again
    const wasLost = (await prisma.deal.findUniqueOrThrow({ where: { id: existingId }, select: { stage: true } })).stage === "Deal Lost";
    // the full Opus re-read of the ticket only when there is new material to read: a fresh file, a long write-up, or a deal coming back.
    // A short reply with no file is read by the two targeted Sonnet passes (facts, open asks), which fill the same blanks (Oct 14, 2026: cost)
    const fullRead = wasLost || fresh.length > 0 || bodyText.length > 6000;
    const merged = fullRead ? await mergeIntoDeal(existingId, wasLost ? rawText : followText, cleanSubject, { modelAttached: (wasLost ? names : fresh.map((t) => t.name)).some((n) => /\.(xlsx|xlsm|xls)$/i.test(n)), attachments: wasLost ? names : fresh.map((t) => t.name), overwrite: wasLost }).catch(() => ({ filled: 0, changes: [], model: null })) : { filled: 0, changes: [], model: null };
    // then the open asks are put to the email one by one, so a written answer (a closing date, how the land was sourced, "not in an OZ") lands on the ticket (Oct 8, 2026)
    const { fillMissingFromText } = await import("@/lib/deal-knowledge");
    const asksFilled = await fillMissingFromText(existingId, followText, cleanSubject).catch(() => ({ filled: 0, keys: [] }));
    const filled = merged.filled + asksFilled.filled;
    // the narratives take in what the new material adds (a sponsor deck, a write-up, the sponsor's answers); a few lines with no file carry none
    if (fresh.length > 0 || bodyText.length > 1500) await (await import("@/lib/enrich-narratives")).improveNarratives(existingId, followText, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`).catch(() => null);
    if (!external) await applyForwarderInstructions(existingId, bodyText).catch(() => null);
    let deal = await prisma.deal.findUniqueOrThrow({ where: { id: existingId } });
    const wasMentioned = deal.stage === "Deal Mentioned";
    if (wasMentioned || wasLost) deal = await prisma.deal.update({ where: { id: existingId }, data: { stage: "Deal Received" } }); // the deal we only heard about has arrived; the deal we lost is back
    if (wasLost) await prisma.activity.create({ data: { type: "NOTE", body: `The deal came back (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}): brought back to Deal Received and the ticket re-read from the new email, ${filled} field${filled === 1 ? "" : "s"} updated.`, dealId: existingId, occurredAt: received } }).catch(() => null);
    const base = (process.env.APP_URL ?? "https://rjl-crm.vercel.app").replace(/\/$/, "");
    const still = missingFor(deal).map((it) => itemLabel(it, deal.strategy));
    let replied = false;
    try {
      await replyOnThread(msg, wasMentioned || wasLost ? await replyHtml(deal as unknown as Record<string, unknown>, `${base}/deals/${deal.id}`, cloud.notes) : followUpReplyHtml(deal.propertyName ?? deal.name, `${base}/deals/${deal.id}`, files, facts, filled, still, cloud.notes, merged), fileSources);
      replied = true;
    } catch (e) {
      console.error("deals@ follow-up reply failed", e);
    }
    // the deal email as it now stands, to the person who sent the follow-up in (a sponsor writing straight to deals@: to the deal's owner)
    {
      const owner = deal.ownerId ? await prisma.user.findUnique({ where: { id: deal.ownerId }, select: { email: true } }) : null;
      const previewTo = INTERNAL.test(fromAddr) ? fromAddr : owner?.email ?? "jonathan@rjlcapadvisors.com";
      await previewDealEmailAfterFollowup(existingId, previewTo);
    }
    const done = { source: "WEBHOOK", fromEmail: external ? fromAddr : fwd.email, fromName: external ? msg.from?.emailAddress.name ?? null : fwd.name, toEmail: MAILBOX(), subject: msg.subject, rawText: rawText.slice(0, 200_000), attachments: JSON.stringify(names), extracted: "{}", missing: "[]", notes: `Follow-up on existing deal ${existingId}`, status: "CONVERTED" };
    await prisma.dealIntake.upsert({ where: { messageId: ext }, create: { ...done, messageId: ext }, update: done }).catch(() => null);
    await graph(`/users/${q(MAILBOX())}/messages/${q(msg.id)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) }).catch(() => {});
    return { dealId: existingId, replied };
  }

  // Several deals in one email? One ticket each, with only its own files.
  const parts = splitFirst;
  if (parts.length > 1) {
    const created: { id: string; name: string }[] = [];
    // "take these out together as a portfolio": the forwarder's own words above the forwarded email decide
    const forwarderNote = external ? "" : bodyText.split(/\n\s*(?:From:|-----Original Message-----|On .{5,80} wrote:)/i)[0];
    const wantsPortfolio = /\b(portfolio|together|as (?:one|a single) (?:deal|ticket|raise)|one ticket|one deal|combine[d]?)\b/i.test(forwarderNote);
    const portfolioName = forwarderNote.match(/(?:call it|name it|named?|portfolio name[:\s]+|the)\s+["“]([^"”\n]{3,80})["”]/i)?.[1] ?? null;
    const { findSameDeal } = await import("@/lib/deal-knowledge");
    for (const [i, part] of parts.entries()) {
      const own = texts.filter((t) => part.attachments.some((n) => n.toLowerCase() === t.name.toLowerCase()));
      const text = assembleDealText(`THIS EMAIL CONTAINS ${parts.length} DEALS. Extract ONLY the deal "${part.name}" (${part.hint}). Ignore the others.\n\n${bodyText}`, own.length ? own : []);
      const key = i === 0 ? ext : `${ext}#${i + 1}`;
      // the claim stays until this part's own intake row takes its place (Oct 14, 2026: it was released here, before any work, so a
      // second trigger processed the two-deal St Rose email in parallel and Jonathan got two replies)
      // a resumed run: this part already has its ticket
      const donePart = await prisma.dealIntake.findFirst({ where: { messageId: key, dealId: { not: null } }, select: { dealId: true } });
      if (donePart?.dealId) {
        const dl = await prisma.deal.findUnique({ where: { id: donePart.dealId }, select: { id: true, name: true, propertyName: true } });
        if (dl) { created.push({ id: dl.id, name: dl.propertyName ?? dl.name }); continue; }
      }
      // a part that is already a ticket (often one we only heard about) gets this email as its follow-up
      const same = await findSameDeal(part.name, undefined, { sponsorName: fwd.name, text: `${part.hint}
${text.slice(0, 2000)}` });
      if (same) {
        const before = await prisma.deal.findUniqueOrThrow({ where: { id: same.id } });
        await recordDealEmail(same.id, { messageId: key, graphId: msg.id, conversationId: (msg as Msg & { conversationId?: string }).conversationId ?? null, subject: msg.subject, fromEmail: external ? fromAddr : fwd.email, receivedAt: received, kind: "FOLLOWUP" }).catch(() => null);
        if (msg.hasAttachments) {
          const all = await graph<{ value: Att[] }>(`/users/${q(MAILBOX())}/messages/${q(msg.id)}/attachments?$select=id,name,contentType,size,isInline`).catch(() => ({ value: [] as Att[] }));
          await recordDealFiles(same.id, MAILBOX(), msg.id, external ? fromAddr : fwd.email, received, all.value.filter((x) => part.attachments.some((n) => n.toLowerCase() === x.name.toLowerCase())) as never).catch(() => 0);
        }
        await recordPulled(same.id, key, part.attachments);
        await mergeIntoDeal(same.id, text, `${cleanSubject} - ${part.name}`, { modelAttached: part.attachments.some((n) => /\.(xlsx|xlsm|xls)$/i.test(n)), attachments: part.attachments, overwrite: before.stage === "Deal Lost" }).catch(() => null);
        await extractDealFacts(same.id, text, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`, { mayEnterFaq: true }).catch(() => 0);
        await (await import("@/lib/enrich-narratives")).improveNarratives(same.id, text, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`).catch(() => null);
        if (before.stage === "Deal Mentioned" || before.stage === "Deal Lost") await prisma.deal.update({ where: { id: same.id }, data: { stage: "Deal Received" } });
        if (before.stage === "Deal Lost") await prisma.activity.create({ data: { type: "NOTE", body: "The deal came back: brought back to Deal Received and the ticket re-read from the new email.", dealId: same.id, occurredAt: received } }).catch(() => null);
        const donePartRow = { source: "WEBHOOK", fromEmail: external ? fromAddr : fwd.email, fromName: external ? msg.from?.emailAddress.name ?? null : fwd.name, toEmail: MAILBOX(), subject: `${cleanSubject} - ${part.name}`, rawText: text.slice(0, 200_000), attachments: JSON.stringify(part.attachments), extracted: "{}", missing: "[]", notes: `Follow-up on existing deal ${same.id}`, status: "CONVERTED", dealId: same.id };
        await prisma.dealIntake.upsert({ where: { messageId: key }, create: { ...donePartRow, messageId: key }, update: donePartRow }).catch(() => null); // the first part turns the claim row into its record
        created.push({ id: same.id, name: before.propertyName ?? before.name });
        continue;
      }
      const intakeN = await processIntake({ rawText: text, subject: `${cleanSubject} - ${part.name}`, fromName: external ? msg.from?.emailAddress.name ?? null : fwd.name, fromEmail: external ? fromAddr : fwd.email, toEmail: MAILBOX(), source: "WEBHOOK", attachments: own.map((t) => t.name) });
      if (await isOwnSponsor(intakeN.dealId)) return fileOwnOutreach(msg, ext, [intakeN.dealId], INTERNAL.test(fromAddr) ? fromAddr : null, bodyText, rawText);
      if (key === ext) await releaseClaim(); // the new ticket's own row takes the message id now that the work is done
      await prisma.dealIntake.update({ where: { id: intakeN.id }, data: { messageId: key } }).catch(() => null);
      await recordDealEmail(intakeN.dealId, { messageId: key, graphId: msg.id, conversationId: (msg as Msg & { conversationId?: string }).conversationId ?? null, subject: msg.subject, fromEmail: external ? fromAddr : fwd.email, receivedAt: received, kind: "INTAKE" }).catch(() => null);
      if (msg.hasAttachments) {
        const all = await graph<{ value: Att[] }>(`/users/${q(MAILBOX())}/messages/${q(msg.id)}/attachments?$select=id,name,contentType,size,isInline`).catch(() => ({ value: [] as Att[] }));
        const mine = all.value.filter((a) => part.attachments.some((n) => n.toLowerCase() === a.name.toLowerCase()));
        await recordDealFiles(intakeN.dealId, MAILBOX(), msg.id, external ? fromAddr : fwd.email, received, mine as never).catch(() => 0);
      }
      await recordPulled(intakeN.dealId, key, part.attachments);
      await extractDealFacts(intakeN.dealId, text, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`).catch(() => 0);
      await enrichFromCalls(intakeN.dealId).catch(() => null); // Fireflies calls with the sponsor feed the bio and business plan
      const owner = fromAddr ? await prisma.user.findFirst({ where: { email: { equals: fromAddr, mode: "insensitive" } } }) : null;
      if (owner) await prisma.deal.update({ where: { id: intakeN.dealId }, data: { ownerId: owner.id } });
      if (!external) await applyForwarderInstructions(intakeN.dealId, bodyText).catch(() => null);
      const dl = await prisma.deal.findUniqueOrThrow({ where: { id: intakeN.dealId } });
      created.push({ id: dl.id, name: dl.propertyName ?? dl.name });
    }
    const base = (process.env.APP_URL ?? "https://rjl-crm.vercel.app").replace(/\/$/, "");
    let replied = false;
    // the forwarder asked for a portfolio: the property tickets become components of one portfolio deal
    let portfolio: { id: string; name: string } | null = null;
    if (wantsPortfolio && created.length >= 2) {
      const { combineIntoPortfolio, withChildren } = await import("@/lib/portfolio");
      try {
        const already = await prisma.deal.findFirst({ where: { children: { some: { id: { in: created.map((c) => c.id) } } } }, select: { id: true, name: true, propertyName: true } });
        portfolio = already ? { id: already.id, name: already.propertyName ?? already.name } : await combineIntoPortfolio(created.map((c) => c.id), portfolioName);
        const parent = await withChildren(await prisma.deal.findUniqueOrThrow({ where: { id: portfolio.id } }));
        const F = "font-family:Calibri,Arial,sans-serif;font-size:11pt;";
        const perProperty: string[] = [];
        for (const c of created) {
          const dl = await prisma.deal.findUniqueOrThrow({ where: { id: c.id } });
          const still = missingFor(dl).map((it) => itemLabel(it, dl.strategy));
          perProperty.push(`<p style="margin:8pt 0 2pt 0;${F}"><b><a href="${base}/deals/${dl.id}">${dl.propertyName ?? dl.name}</a></b></p>${still.length ? `<ol style="margin:0 0 6pt 18pt;${F}">${still.map((x) => `<li>${x}</li>`).join("")}</ol>` : `<p style="margin:0 0 6pt 0;${F}">Checklist complete.</p>`}`);
        }
        const head = `<p style="margin:0 0 12pt 0;${F}">This email carried ${created.length} properties, taken out together as one portfolio: <a href="${base}/deals/${portfolio.id}"><b>${portfolio.name}</b></a>. Each property keeps its own ticket underneath for its data and files; the portfolio is the deal that gets sent and tracked.</p>`;
        const body = (await replyHtml(parent as unknown as Record<string, unknown>, `${base}/deals/${portfolio.id}`, cloud.notes)).replace(/<p><b>Still missing[\s\S]*$/, `<p><b>Still missing, by property</b></p>${perProperty.join("")}<p style="color:#6b716e;font-size:9pt;">Reply to the sponsor for the missing items; answers that come back to this mailbox update the property tickets and the portfolio. Edit anything on the tickets in the CRM.</p></div>`);
        await replyOnThread(msg, `<div style="${F}">${head}${body}`, fileSources);
        replied = true;
      } catch (e) {
        console.error("deals@ portfolio reply failed", e);
      }
    }
    if (!portfolio) {
      try {
        const sections: string[] = [];
        for (const c of created) {
          const dl = await prisma.deal.findUniqueOrThrow({ where: { id: c.id } });
          sections.push(await replyHtml(dl as unknown as Record<string, unknown>, `${base}/deals/${dl.id}`, sections.length === 0 ? cloud.notes : []));
        }
        await replyOnThread(msg, `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;"><p style="margin:0 0 12pt 0;">This email carried ${created.length} deals; a ticket was created for each.</p>${sections.join('<hr style="border:0;border-top:1px solid #ddd;margin:16pt 0;">')}</div>`, fileSources);
        replied = true;
      } catch (e) {
        console.error("deals@ multi reply failed", e);
      }
    }
    await graph(`/users/${q(MAILBOX())}/messages/${q(msg.id)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) }).catch(() => {});
    return { dealId: created[0].id, replied };
  }

  const intake = await processIntake({
    rawText,
    subject: (msg.subject ?? "").replace(/^\s*(fw|fwd|re):\s*/i, ""),
    fromName: external ? msg.from?.emailAddress.name ?? null : fwd.name,
    fromEmail: external ? fromAddr : fwd.email,
    toEmail: MAILBOX(),
    source: "WEBHOOK",
    attachments: names,
  });
  if (await isOwnSponsor(intake.dealId)) return fileOwnOutreach(msg, ext, [intake.dealId], INTERNAL.test(fromAddr) ? fromAddr : null, bodyText, rawText);
  await releaseClaim();
  await prisma.dealIntake.update({ where: { id: intake.id }, data: { messageId: ext } });
  await recordDealEmail(intake.dealId, { messageId: ext, graphId: msg.id, conversationId: (msg as Msg & { conversationId?: string }).conversationId ?? null, subject: msg.subject, fromEmail: external ? fromAddr : fwd.email, receivedAt: received, kind: "INTAKE" }).catch(() => null);
  if (msg.hasAttachments) await recordDealFiles(intake.dealId, MAILBOX(), msg.id, external ? fromAddr : fwd.email, received).catch(() => 0);
  await recordPulled(intake.dealId, ext);
  await extractDealFacts(intake.dealId, rawText, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`).catch(() => 0);
  // the business plan on its own, from the whole package, the value-add thesis required (Hedges Greene, Oct 12, 2026)
  await (await import("@/lib/enrich-narratives")).writeBusinessPlan(intake.dealId, rawText, `${cleanSubject} (${received.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })})`).catch(() => null);
  await enrichFromCalls(intake.dealId).catch(() => null); // Fireflies calls with the sponsor feed the bio and business plan
  // whoever forwarded it to deals@ owns the deal
  const owner = fromAddr ? await prisma.user.findFirst({ where: { email: { equals: fromAddr, mode: "insensitive" } } }) : null;
  if (owner) await prisma.deal.update({ where: { id: intake.dealId }, data: { ownerId: owner.id } });

  // anything the teammate wrote above the forwarded email is an instruction: stage, investors already introduced, notes
  if (!external) await applyForwarderInstructions(intake.dealId, bodyText).catch((e) => console.error("forwarder instructions", e));

  const deal = await prisma.deal.findUniqueOrThrow({ where: { id: intake.dealId } });
  const base = (process.env.APP_URL ?? "https://rjl-crm.vercel.app").replace(/\/$/, "");
  let replied = false;
  try {
    await replyOnThread(msg, await replyHtml(deal as unknown as Record<string, unknown>, `${base}/deals/${deal.id}`, cloud.notes), fileSources);
    replied = true;
  } catch (e) {
    console.error("deals@ reply failed", e);
  }
  await graph(`/users/${q(MAILBOX())}/messages/${q(msg.id)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) }).catch(() => {});
  return { dealId: deal.id, replied };
}

/** A message whose tickets exist but whose reply never went (the run died first): send the reply for every ticket it made, then mark it read. */
async function finishUnreplied(msg: Msg, ext: string): Promise<{ dealId: string; replied: boolean } | { skipped: string }> {
  await loadChecklist();
  const intakes = await prisma.dealIntake.findMany({ where: { OR: [{ messageId: ext }, { messageId: { startsWith: `${ext}#` } }], dealId: { not: null } }, orderBy: { createdAt: "asc" }, select: { dealId: true } });
  const ids = [...new Set(intakes.map((i) => i.dealId!))];
  if (!ids.length) return { skipped: "processed, nothing to reply about" };
  const base = (process.env.APP_URL ?? "https://rjl-crm.vercel.app").replace(/\/$/, "");
  const sections: string[] = [];
  for (const id of ids) {
    const dl = await prisma.deal.findUnique({ where: { id } });
    if (dl) sections.push(await replyHtml(dl as unknown as Record<string, unknown>, `${base}/deals/${dl.id}`));
  }
  let replied = false;
  try {
    const head = ids.length > 1 ? `<p style="margin:0 0 12pt 0;">This email carried ${ids.length} deals; a ticket was created for each.</p>` : "";
    await replyOnThread(msg, `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;">${head}${sections.join('<hr style="border:0;border-top:1px solid #d9d9d9;margin:14pt 0;">')}</div>`);
    replied = true;
  } catch (e) {
    console.error("deals@ late reply failed", e);
  }
  await graph(`/users/${q(MAILBOX())}/messages/${q(msg.id)}`, { method: "PATCH", body: JSON.stringify({ isRead: true }) }).catch(() => {});
  return { dealId: ids[0], replied };
}

/** Everything in the deals@ inbox that has not been turned into a deal yet. */
export async function processDealsInbox(): Promise<{ processed: number; skipped: number }> {
  if (!graphConfigured()) return { processed: 0, skipped: 0 };
  const r = await graph<{ value: Msg[] }>(`/users/${q(MAILBOX())}/mailFolders/inbox/messages?$top=25&$orderby=receivedDateTime desc&$select=id,internetMessageId,from`);
  let processed = 0, skipped = 0;
  for (const m of r.value) {
    const res = await processDealsMessage(m.id).catch((e) => ({ skipped: String(e).slice(0, 120) }));
    if ("skipped" in res) skipped++;
    else processed++;
  }
  return { processed, skipped };
}

/** Graph change notification so a forwarded deal is handled within seconds instead of on the next page load. */
export async function ensureDealsSubscription(): Promise<string> {
  if (!graphConfigured() || !process.env.APP_URL || !process.env.CRON_SECRET) return "not configured";
  const resource = `/users/${MAILBOX()}/mailFolders/inbox/messages`;
  const notificationUrl = `${process.env.APP_URL.replace(/\/$/, "")}/api/graph/notify`;
  if (!notificationUrl.startsWith("https://")) return "skipped: Graph only notifies https URLs (APP_URL is local)";
  const subs = await graph<{ value: { id: string; resource: string; expirationDateTime: string; notificationUrl: string }[] }>("/subscriptions");
  const mine = subs.value.find((s) => s.resource.toLowerCase() === resource.toLowerCase() && s.notificationUrl === notificationUrl);
  const expiration = new Date(Date.now() + 4000 * 60_000).toISOString(); // just under Graph's ~3-day maximum for mail
  if (mine) {
    await graph(`/subscriptions/${mine.id}`, { method: "PATCH", body: JSON.stringify({ expirationDateTime: expiration }) });
    return `renewed ${mine.id}`;
  }
  const created = await graph<{ id: string }>("/subscriptions", { method: "POST", body: JSON.stringify({ changeType: "created", notificationUrl, resource, expirationDateTime: expiration, clientState: process.env.CRON_SECRET }) });
  return `created ${created.id}`;
}

/** Re-send the summary reply for a deal that came through the mailbox (e.g. after editing the ticket). */
export async function sendDealsReply(dealId: string): Promise<boolean> {
  await loadChecklist();
  const it = await prisma.dealIntake.findFirst({ where: { dealId, messageId: { not: null } } });
  const deal = await prisma.deal.findUnique({ where: { id: dealId } });
  if (!deal) return false;
  let msg: Msg | undefined;
  if (it?.messageId) {
    const found = await graph<{ value: Msg[] }>(`/users/${q(MAILBOX())}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${it.messageId.replace(/'/g, "''")}'`)}&$select=id,subject,from,receivedDateTime`).catch(() => ({ value: [] as Msg[] }));
    msg = found.value[0];
  }
  if (!msg) {
    // no intake of its own (a ticket that arrived as a follow-up, or predates deals@): the latest recorded email on the deal is the thread
    const last = await prisma.dealEmail.findFirst({ where: { dealId, graphId: { not: null } }, orderBy: { receivedAt: "desc" }, select: { graphId: true } });
    if (last?.graphId) msg = await graph<Msg>(`/users/${q(MAILBOX())}/messages/${q(last.graphId)}?$select=id,subject,from,receivedDateTime`).catch(() => undefined);
  }
  if (!msg) return false;
  const base = (process.env.APP_URL ?? "https://rjl-crm.vercel.app").replace(/\/$/, "");
  // every file the ticket knows (the forward itself, later follow-ups, pulled cloud files) rides on the re-sent summary
  const fileMsgs = await prisma.dealFile.findMany({ where: { dealId }, select: { mailbox: true, graphId: true }, distinct: ["mailbox", "graphId"] });
  await replyOnThread(msg, await replyHtml(deal as unknown as Record<string, unknown>, `${base}/deals/${deal.id}`), fileMsgs.filter((f) => f.graphId !== msg.id).map((f) => ({ mailbox: f.mailbox, messageId: f.graphId })));
  return true;
}


function followUpReplyHtml(name: string, link: string, files: number, facts: number, filled: number, still: string[], linkNotes: string[] = [], merged?: MergeResult) {
  const F = "font-family:Calibri,Arial,sans-serif;font-size:11pt;";
  const li = (s: string) => `<li style="margin:0;${F}">${s}</li>`;
  const reunderwritten = merged?.model && merged.changes.length ? `<p style="margin:0 0 4pt 0;${F}"><b>Re-underwritten from ${merged.model}</b> (the model is the source of truth for numbers):</p><ul style="margin:0 0 10pt 18pt;">${merged.changes.map((c) => li(`${c.label}: ${showVal(c.field, c.from)} to <b>${showVal(c.field, c.to)}</b>`)).join("")}</ul>` : merged?.model ? `<p style="margin:0 0 10pt 0;${F}">The Excel model agrees with the ticket; nothing to re-underwrite.</p>` : "";
  return `<div style="${F}">
<p style="margin:0 0 10pt 0;${F}">Added to <a href="${link}">${name}</a>: ${files} file${files === 1 ? "" : "s"} to Attachments, ${facts} answer${facts === 1 ? "" : "s"} to Questions answered${filled ? `, ${filled} ticket field${filled === 1 ? "" : "s"} filled in` : ""}.</p>
${reunderwritten}
${still.length ? `<p style="margin:0 0 4pt 0;${F}"><b>Still missing:</b></p><ul style="margin:0 0 10pt 18pt;">${still.map(li).join("")}</ul>` : `<p style="margin:0 0 10pt 0;${F}">Checklist is complete.</p>`}
${linkNotes.length ? `<p style="margin:0 0 4pt 0;${F}"><b>Links I could not open:</b></p><ul style="margin:0 0 10pt 18pt;">${linkNotes.map(li).join("")}</ul>` : ""}
</div>`;
}

/**
 * Read the deals@ email behind a ticket again, with the extractor and the model reading as they are today, and
 * merge the result (a model's numbers replace what an OM said; narrative fills blanks). For tickets extracted before
 * a fix landed (Carderock, Sep 16: the model was truncated and total capitalization came from the OM).
 */
export async function rereadDealFromIntake(dealId: string): Promise<{ changes: { field: string; from: unknown; to: unknown }[]; filled: number; attachments: string[] } | { skipped: string }> {
  const intake = await prisma.dealIntake.findFirst({ where: { dealId }, orderBy: { createdAt: "desc" }, select: { messageId: true, subject: true } });
  if (!intake?.messageId) return { skipped: "no deals@ email on file for this deal" };
  if (!graphConfigured()) return { skipped: "Graph not configured" };
  await loadChecklist();
  const found = await graph<{ value: Msg[] }>(`/users/${q(MAILBOX())}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${q(intake.messageId).replace(/'/g, "''")}'`)}&$select=id,subject,hasAttachments,body`);
  const msg = found.value?.[0];
  if (!msg) return { skipped: "the email is no longer in the deals@ mailbox" };
  const bodyText = msg.body?.contentType === "html" ? emailHtmlToText(msg.body.content) : (msg.body?.content ?? "");
  const { names, texts } = msg.hasAttachments ? await readAttachments(msg.id) : { names: [] as string[], texts: [] as { name: string; text: string }[] };
  const rawText = assembleDealText(bodyText, texts);
  const subject = (msg.subject ?? intake.subject ?? "").replace(/^\s*((fw|fwd|re):\s*)+/i, "");
  const r = await mergeIntoDeal(dealId, rawText, subject, { modelAttached: names.some((n) => /\.(xlsx|xlsm|xls)$/i.test(n)), attachments: names });
  return { changes: r.changes.map((c) => ({ field: c.field, from: c.from, to: c.to })), filled: r.filled, attachments: names };
}
