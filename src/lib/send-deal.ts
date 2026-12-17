import { claude } from "@/lib/claude";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { isSponsorSide } from "@/lib/report-guard";
import { addAttachment, createDraft, getMessage, graph, graphConfigured, listAttachments, outlookDesktopLink, type GraphAttachment } from "@/lib/graph";
import { signatureFor, tidyWordBlocks, type FollowUpResult } from "@/lib/followup";
import { bestContactForCompany } from "@/lib/engagement";
import { renderTemplate, toHtml, type MergeContext } from "@/lib/merge";
import { unsubscribeUrl } from "@/lib/tokens";
import { parseList, toJson, STAGE_ORDER } from "@/lib/taxonomy";
import { logActivity } from "@/lib/activity";
import { withChildren } from "@/lib/portfolio";

/**
 * From "engagement letter signed" to "deal sent":
 *   finalizeEngagement  the groups the sponsor agreed to become the progress report; stage -> Engagement Letter Signed
 *   createSendDrafts    one Outlook draft per firm from the deal template, personal first line, the deal's own
 *                       attachments re-attached, the chosen people on the To line; stage stays until something is sent
 *   syncSendDrafts      when a draft is actually sent, the row becomes Deal Sent and the deal moves to Deal Taken To Market
 */

export { STAGE_ORDER };
import { BLANK_LINE, FONT, outlookBlankLines, outlookHtml } from "@/lib/email-html";
const DEALS_MAILBOX = () => process.env.DEALS_MAILBOX ?? "deals@rjlcapadvisors.com";

export async function advance(dealId: string, to: string) {
  const d = await prisma.deal.findUnique({ where: { id: dealId }, select: { stage: true } });
  if (d && d.stage !== "Outreach" && STAGE_ORDER.indexOf(d.stage) < STAGE_ORDER.indexOf(to)) await prisma.deal.update({ where: { id: dealId }, data: { stage: to } });
}

/** The groups currently on the report, one line per firm. */
export async function engagementGroups(dealId: string) {
  const rows = await prisma.dealInvestor.findMany({ where: { dealId }, include: { contact: { include: { company: { select: { id: true, name: true, domain: true } } } } }, orderBy: { createdAt: "asc" } });
  const byCompany = new Map<string, { companyId: string; name: string; domain: string | null; rowIds: string[]; status: number }>();
  for (const r of rows) {
    const key = r.contact.companyId ?? `contact:${r.contactId}`;
    const g = byCompany.get(key) ?? { companyId: r.contact.companyId ?? "", name: r.contact.company?.name ?? [r.contact.firstName, r.contact.lastName].filter(Boolean).join(" "), domain: r.contact.company?.domain ?? null, rowIds: [], status: r.status };
    g.rowIds.push(r.id);
    g.status = Math.max(g.status, r.status);
    byCompany.set(key, g);
  }
  return [...byCompany.values()];
}

/** Sponsor agreed to these firms (after redlines): drop the rest that were never sent, add any new ones, mark the letter signed. */
export async function finalizeEngagement(dealId: string, keepCompanyIds: string[], addCompanyIds: string[], opts: { markSigned?: boolean } = {}) {
  const markSigned = opts.markSigned ?? true;
  const groups = await engagementGroups(dealId);
  let removed = 0, added = 0;
  for (const g of groups) {
    if (g.companyId && !keepCompanyIds.includes(g.companyId)) {
      // struck by the sponsor: off the deal and the progress report, whatever stage the group had reached
      const r = await prisma.dealInvestor.deleteMany({ where: { id: { in: g.rowIds } } });
      removed += r.count;
    }
  }
  for (const cid of addCompanyIds) {
    const c = await bestContactForCompany(cid);
    if (!c) continue;
    const exists = await prisma.dealInvestor.findFirst({ where: { dealId, contactId: c.id } });
    if (!exists) {
      if (!(await isSponsorSide(dealId, c.id))) await prisma.dealInvestor.create({ data: { dealId, contactId: c.id, status: 1 } });
      added++;
    }
  }
  const deal = await prisma.deal.findUniqueOrThrow({ where: { id: dealId } });
  const details = JSON.parse(deal.details || "{}") as Record<string, unknown>;
  const agreed = (await engagementGroups(dealId)).map((g) => g.name);
  const back = new Set([...keepCompanyIds, ...addCompanyIds]);
  const engagementStruck = ((details.engagementStruck as { companyId: string | null }[] | undefined) ?? []).filter((s) => !s.companyId || !back.has(s.companyId));
  await prisma.deal.update({ where: { id: dealId }, data: { details: JSON.stringify({ ...details, agreedGroups: agreed, engagementStruck, ...(markSigned ? { engagementSignedAt: new Date().toISOString() } : {}) }) } });
  if (markSigned) await advance(dealId, "Engagement Letter Signed");
  const change = `${agreed.length} groups agreed${removed ? `, ${removed} removed` : ""}${added ? `, ${added} added` : ""}.`;
  await logActivity({ type: "NOTE", body: markSigned ? `Engagement letter signed. ${change}` : `Agreed groups updated after signing. ${change}`, dealId, companyId: deal.sponsorCompanyId });
  return { agreed: agreed.length, removed, added };
}

// ---------- drafting the deal email ----------

export type SendItem = { rowId: string; toContactIds: string[]; openingLine: string | null; bodyOverride: string | null };
export type SendResult = { rowId: string; firm: string; to: string[]; result: FollowUpResult };

function stripTemplateSignoff(html: string) {
  // the Outlook signature carries the name; a "{{sender.name}} / RJL Capital Advisors" sign-off typed into the template would double it
  return html.replace(/<(?:p|div)>\s*\{\{sender\.name\}\}\s*<br\s*\/?>\s*RJL Capital Advisors\s*<\/(?:p|div)>\s*$/i, "").replace(/<(?:p|div)>\s*\{\{sender\.name\}\}\s*<br\s*\/?>\s*RJL Capital Advisors\s*<\/(?:p|div)>/i, "");
}

/** Render subject and HTML body for one recipient, house style, ready for Outlook. */
export async function renderDealEmail(opts: { templateId: string; deal: Record<string, unknown>; contact: { firstName: string | null; lastName: string | null; email: string | null; id: string }; company: { name: string } | null; openingLine: string | null; bodyOverride: string | null; senderName: string; mailbox: string }) {
  const tpl = await prisma.emailTemplate.findUniqueOrThrow({ where: { id: opts.templateId } });
  await (await import("@/lib/index-rates")).ensureIndexRates().catch(() => ({})); // a floating rate reads "300 bps over SOFR (6.90% today)"
  const ctx: MergeContext = { contact: opts.contact, company: opts.company, deal: opts.deal, sender: { name: opts.senderName }, unsubscribeUrl: unsubscribeUrl(opts.contact.id), openingLine: opts.openingLine };
  const subject = renderTemplate(tpl.subject, ctx);
  const body = renderTemplate(stripTemplateSignoff(opts.bodyOverride ?? tpl.bodyHtml), ctx, { mark: true });
  // marked, so the launch swaps it for the sender's own when someone else sends from this saved email (sender.ts, Oct 27, 2026)
  const html = `<div style="${FONT}">${outlookHtml(toHtml(body))}<div data-signature="1">${await signatureFor(opts.mailbox)}</div></div>`;
  return { subject, html, text: body };
}

export type DealFile = { key: string; mailbox: string; messageId: string; attachmentId: string; name: string; size: number; contentType: string | null; from: string; receivedAt: string; url?: string | null };
const IMAGE = /\.(png|jpe?g|gif|bmp|svg|webp)$/i;
const isModel = (n: string) => /\.(xlsx|xlsm|xls)$/i.test(n);
const isOM = (n: string) => /\.pdf$/i.test(n);

/**
 * Every file the sponsor sent us on this deal: attachments on the forwarded email in deals@ and on any later
 * message in that same thread (sponsor replies with more docs). Images and signature logos are left out.
 */
export const FAQ_KEY = "faq";
/** The generated Investor FAQ appears as a file whenever the ticket has Questions answered. */
async function faqEntry(dealId: string): Promise<DealFile | null> {
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { propertyName: true, name: true, _count: { select: { facts: { where: { inFaq: true } } } } } });
  if (!deal || deal._count.facts === 0) return null;
  const { faqFileName } = await import("@/lib/faq-pdf");
  return { key: FAQ_KEY, mailbox: "", messageId: "", attachmentId: "", name: faqFileName(deal.propertyName ?? deal.name), size: 0, contentType: "application/pdf", from: "RJL CRM", receivedAt: new Date().toISOString() };
}

/** The tickets whose recorded files this ticket serves as its own: itself, a portfolio's parts, and the ticket named in details.filesFrom. */
export async function fileHomes(dealId: string): Promise<string[]> {
  const own = await prisma.deal.findUnique({ where: { id: dealId }, select: { details: true, children: { select: { id: true } } } });
  const filesFrom = (() => { try { const v = (JSON.parse(own?.details || "{}") as { filesFrom?: unknown }).filesFrom; return typeof v === "string" && v ? v : null; } catch { return null; } })();
  return [dealId, ...(own?.children.map((c) => c.id) ?? []), ...(filesFrom ? [filesFrom] : [])];
}
/** The DealFile rows behind a ticket's attachment keys (its own, its parts', its filesFrom sibling's), for preview links. */
export async function fileRowsFor(dealId: string): Promise<{ id: string; graphId: string; attachmentId: string }[]> {
  return prisma.dealFile.findMany({ where: { dealId: { in: await fileHomes(dealId) } }, select: { id: true, graphId: true, attachmentId: true } });
}

export async function dealFiles(dealId: string): Promise<DealFile[]> {
  // a reach out (outreach.ts): the brochure on file, read from deals@ like any attachment, then the files added to this
  // reach out on its Send page (Dec 14, 2026)
  const rec = await prisma.deal.findUnique({ where: { id: dealId }, select: { stage: true } });
  if (rec?.stage === "Outreach") {
    const { brochureFile, reachFiles } = await import("@/lib/outreach");
    const b = await brochureFile();
    return [...(b ? [b] : []), ...(await reachFiles(dealId))];
  }
  const faq = await faqEntry(dealId);
  // a portfolio serves its components' files as its own; a second ticket on the same property (a pref raise beside the JV
  // raise, Hedges Greene, Oct 22, 2026) reads the first ticket's files through details.filesFrom, since a mailbox attachment
  // can be recorded on one ticket only
  const own = await prisma.deal.findUnique({ where: { id: dealId }, select: { details: true } });
  const filesFrom = (() => { try { const v = (JSON.parse(own?.details || "{}") as { filesFrom?: unknown }).filesFrom; return typeof v === "string" && v ? v : null; } catch { return null; } })();
  const recorded = await prisma.dealFile.findMany({ where: { OR: [{ dealId }, { deal: { parentDealId: dealId } }, ...(filesFrom ? [{ dealId: filesFrom }] : [])] }, orderBy: { receivedAt: "desc" } });
  if (recorded.length) {
    const seen = new Set<string>();
    return [...(faq ? [faq] : []), ...recorded
      .filter((f) => (seen.has(f.name.toLowerCase()) ? false : (seen.add(f.name.toLowerCase()), true)))
      .map((f) => ({ key: `${f.graphId}::${f.attachmentId}`, mailbox: f.mailbox, messageId: f.graphId, attachmentId: f.attachmentId, name: f.name, size: f.size, contentType: f.contentType, from: f.fromEmail ?? "", receivedAt: f.receivedAt.toISOString(), url: f.url }))
      .sort((a, b) => Number(isModel(b.name) || isOM(b.name)) - Number(isModel(a.name) || isOM(a.name)))];
  }
  const it = await prisma.dealIntake.findFirst({ where: { dealId, messageId: { not: null } } });
  if (!it?.messageId || !graphConfigured()) return [];
  const q = encodeURIComponent;
  const mb = DEALS_MAILBOX();
  const found = await graph<{ value: { id: string; conversationId?: string }[] }>(`/users/${q(mb)}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${it.messageId.replace(/'/g, "''")}'`)}&$select=id,conversationId`);
  const first = found.value[0];
  if (!first) return [];
  let msgs: { id: string; from?: { emailAddress: { address: string } }; receivedDateTime?: string; hasAttachments?: boolean }[] = [];
  if (first.conversationId) {
    const r = await graph<{ value: typeof msgs }>(`/users/${q(mb)}/messages?$filter=conversationId eq '${first.conversationId.replace(/'/g, "''")}'&$select=id,from,receivedDateTime,hasAttachments&$top=50`).catch(() => ({ value: [] as typeof msgs }));
    msgs = r.value;
  }
  if (!msgs.some((m) => m.id === first.id)) msgs.unshift({ id: first.id, hasAttachments: true });
  const out: DealFile[] = [];
  for (const m of msgs) {
    if (m.hasAttachments === false) continue;
    if (m.from?.emailAddress.address?.toLowerCase() === mb.toLowerCase()) continue; // our own summary replies
    const atts = await listAttachments(mb, m.id).catch(() => [] as GraphAttachment[]);
    for (const a of atts) {
      if (a.isInline || a["@odata.type"] !== "#microsoft.graph.fileAttachment" || IMAGE.test(a.name)) continue;
      out.push({ key: `${m.id}::${a.id}`, mailbox: mb, messageId: m.id, attachmentId: a.id, name: a.name, size: a.size, contentType: a.contentType, from: m.from?.emailAddress.address ?? "", receivedAt: m.receivedDateTime ?? "" });
    }
  }
  // newest copy of a same-named file wins; models and OMs first; a file deleted from the ticket stays out
  const { deletedFileKeys } = await import("@/lib/deal-knowledge");
  const deleted = deletedFileKeys(own?.details);
  const seen = new Set<string>();
  return out
    .filter((f) => !deleted.has(f.key))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .filter((f) => (seen.has(f.name.toLowerCase()) ? false : (seen.add(f.name.toLowerCase()), true)))
    .sort((a, b) => Number(isModel(b.name) || isOM(b.name)) - Number(isModel(a.name) || isOM(a.name)));
}

/** The most people ever ticked automatically at one firm (Jonathan, Oct 27, 2026). */
export const MAX_AUTO_RECIPIENTS = 3;

/**
 * Who to tick at a firm by default, never more than three (Jonathan, Oct 27, 2026: "based on people who've responded to us and that
 * we often talk to (if available)"). The company page's "on deal emails" picks come first. Otherwise the people who have written back
 * to us or been on a call or meeting with us in the last two years lead, ranked by how much we talk with them, and the outbound log
 * only decides when nobody there has ever answered. Before this, the pick counted our outbound emails alone, deal blasts included, so
 * everyone a blast had gone to was ticked (eight people at Sixth Street).
 */
export async function usualRecipients(companyId: string, candidates: { id: string; email: string | null }[]): Promise<string[]> {
  return (await usualRecipientsMany(new Map([[companyId, candidates]]))).get(companyId) ?? [];
}

/** usualRecipients for every firm on a deal at once: five queries in all, whatever the number of firms (one each per firm took 30 seconds on a 63-firm deal). */
export async function usualRecipientsMany(firms: Map<string, { id: string; email: string | null }[]>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const pools = new Map([...firms].map(([cid, cands]) => [cid, cands.filter((c) => c.email)] as const).filter(([, pool]) => pool.length));
  if (!pools.size) return out;
  const companyIds = [...pools.keys()];
  const ids = [...pools.values()].flat().map((c) => c.id);
  const since2y = new Date(Date.now() - 730 * 86_400_000);
  const since1y = new Date(Date.now() - 365 * 86_400_000);
  const [picked, replies, talksOwn, talksParty, outbound] = await Promise.all([
    // the company page's picks come first (Jonathan, Oct 8, 2026): anyone ticked "on deal emails" there is the list
    prisma.contact.findMany({ where: { companyId: { in: companyIds }, dealSend: true, email: { not: null }, departedAt: null }, select: { id: true, companyId: true }, orderBy: { lastActivityAt: { sort: "desc", nulls: "last" } } }),
    // emails they sent us: the sender is the activity's own contact on an inbound email
    prisma.activity.groupBy({ by: ["contactId"], where: { contactId: { in: ids }, type: "EMAIL", direction: "INBOUND", occurredAt: { gte: since2y } }, _count: true }),
    prisma.activity.groupBy({ by: ["contactId"], where: { contactId: { in: ids }, type: { in: ["CALL", "MEETING"] }, occurredAt: { gte: since2y } }, _count: true }),
    prisma.activityParty.groupBy({ by: ["contactId"], where: { contactId: { in: ids }, activity: { type: { in: ["CALL", "MEETING"] }, occurredAt: { gte: since2y } } }, _count: true }),
    prisma.activity.findMany({ where: { companyId: { in: companyIds }, type: "EMAIL", direction: "OUTBOUND", occurredAt: { gte: since1y } }, select: { meta: true } }),
  ]);
  const count = (rows: { contactId: string | null; _count: number }[]) => new Map(rows.filter((r) => r.contactId).map((r) => [r.contactId!, r._count]));
  const replied = count(replies);
  const talked = count(talksOwn);
  for (const [k, n] of count(talksParty)) talked.set(k, (talked.get(k) ?? 0) + n);
  const written = new Map<string, number>();
  for (const a of outbound) {
    let meta: { to?: { address: string }[]; cc?: { address: string }[] } = {};
    try {
      meta = a.meta ? JSON.parse(a.meta) : {};
    } catch {}
    for (const p of [...(meta.to ?? []), ...(meta.cc ?? [])]) if (p?.address) written.set(p.address.toLowerCase(), (written.get(p.address.toLowerCase()) ?? 0) + 1);
  }
  for (const [cid, pool] of pools) {
    const ticked = picked.filter((p) => p.companyId === cid && pool.some((c) => c.id === p.id)).map((p) => p.id);
    if (ticked.length) {
      out.set(cid, ticked.slice(0, MAX_AUTO_RECIPIENTS));
      continue;
    }
    const scored = pool.map((c) => {
      const r = replied.get(c.id) ?? 0;
      const t = talked.get(c.id) ?? 0;
      const w = written.get(c.email!.toLowerCase()) ?? 0;
      return { id: c.id, answered: r + t > 0, score: 3 * r + 3 * t + w };
    });
    // people who have answered us, when anyone there has; else whoever we write to most
    const answered = scored.filter((x) => x.answered);
    const ranked = (answered.length ? answered : scored.filter((x) => x.score > 0)).sort((x, y) => y.score - x.score);
    if (!ranked.length) {
      out.set(cid, []);
      continue;
    }
    const top = ranked[0].score;
    out.set(cid, ranked.filter((x) => x.score >= Math.max(1, top * 0.4)).slice(0, MAX_AUTO_RECIPIENTS).map((x) => x.id));
  }
  return out;
}

/** The deal's own files: whatever came attached to the forwarded email in deals@. */
async function dealAttachments(dealId: string): Promise<{ mailbox: string; messageId: string; atts: GraphAttachment[] } | null> {
  const it = await prisma.dealIntake.findFirst({ where: { dealId, messageId: { not: null } } });
  if (!it?.messageId) return null;
  const found = await graph<{ value: { id: string }[] }>(`/users/${encodeURIComponent(DEALS_MAILBOX())}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${it.messageId.replace(/'/g, "''")}'`)}&$select=id`);
  const msg = found.value[0];
  if (!msg) return null;
  const atts = (await listAttachments(DEALS_MAILBOX(), msg.id)).filter((a) => !a.isInline && a["@odata.type"] === "#microsoft.graph.fileAttachment");
  return { mailbox: DEALS_MAILBOX(), messageId: msg.id, atts };
}

async function copyAcross(src: { mailbox: string; messageId: string }, att: GraphAttachment & { _bytes?: Uint8Array }, dstMailbox: string, dstMessageId: string) {
  const q = encodeURIComponent;
  const bytes = att._bytes ?? new Uint8Array(await graph<ArrayBuffer>(`/users/${q(src.mailbox)}/messages/${q(src.messageId)}/attachments/${q(att.id)}/$value`, { raw: true }));
  await addAttachment(dstMailbox, dstMessageId, { name: att.name, contentType: att.contentType ?? "application/octet-stream", bytes });
}

export async function createSendDrafts(dealId: string, templateId: string, items: SendItem[], mailbox: string, senderName: string): Promise<SendResult[]> {
  if (!graphConfigured()) return items.map((i) => ({ rowId: i.rowId, firm: "", to: [], result: { ok: false, reason: "Microsoft 365 is not connected" } }));
  const deal = await withChildren(await prisma.deal.findUniqueOrThrow({ where: { id: dealId } }));
  const src = await dealAttachments(dealId).catch(() => null);
  const out: SendResult[] = [];
  for (const item of items) {
    const row = await prisma.dealInvestor.findUnique({ where: { id: item.rowId }, include: { contact: { include: { company: true } } } });
    if (!row) continue;
    const people = await prisma.contact.findMany({ where: { id: { in: item.toContactIds.length ? item.toContactIds : [row.contactId] }, email: { not: null } } });
    const firm = row.contact.company?.name ?? "";
    if (!people.length) {
      out.push({ rowId: row.id, firm, to: [], result: { ok: false, reason: "No email address for anyone picked" } });
      continue;
    }
    try {
      // reuse an unsent draft from an earlier pass instead of piling up duplicates
      if (row.sendDraftId && row.sendMailbox) {
        const d = await getMessage(row.sendMailbox, row.sendDraftId, "id,isDraft,webLink,internetMessageId").catch(() => null);
        if (d?.isDraft) {
          out.push({ rowId: row.id, firm, to: people.map((p) => p.email!), result: { ok: true, webLink: d.webLink ?? "", outlookLink: await outlookDesktopLink(row.sendMailbox, d.id), messageId: d.internetMessageId ?? null, mode: "new", attachments: 0 } });
          continue;
        }
      }
      const primary = people.find((p) => p.id === row.contactId) ?? people[0];
      const { subject, html } = await renderDealEmail({ templateId, deal: deal as unknown as Record<string, unknown>, contact: primary, company: row.contact.company, openingLine: item.openingLine, bodyOverride: item.bodyOverride, senderName, mailbox });
      const draft = await createDraft(mailbox, { subject, toRecipients: people.map((p) => p.email!), bodyHtml: `<html><body>${outlookBlankLines(tidyWordBlocks(html))}</body></html>` });
      let attachments = 0;
      if (src) for (const a of src.atts) { await copyAcross(src, a, mailbox, draft.id); attachments++; }
      const fresh = await getMessage(mailbox, draft.id, "id,webLink,internetMessageId");
      await prisma.dealInvestor.update({ where: { id: row.id }, data: { openingLine: item.openingLine, bodyOverride: item.bodyOverride, extraContactIds: toJson(people.map((p) => p.id).filter((id) => id !== row.contactId)), sendDraftId: draft.id, sendMailbox: mailbox, sendDraftAt: new Date(), updatedAt: row.updatedAt } });
      out.push({ rowId: row.id, firm, to: people.map((p) => p.email!), result: { ok: true, webLink: fresh.webLink ?? "", outlookLink: await outlookDesktopLink(mailbox, draft.id), messageId: fresh.internetMessageId ?? null, mode: "new", attachments } });
    } catch (e) {
      out.push({ rowId: row.id, firm, to: people.map((p) => p.email!), result: { ok: false, reason: String(e instanceof Error ? e.message : e).slice(0, 200) } });
    }
  }
  return out;
}

/** Drafts that went out: Deal Sent, deal to market, email logged. */
export async function syncSendDrafts(): Promise<number> {
  if (!graphConfigured()) return 0;
  const rows = await prisma.dealInvestor.findMany({ where: { sendDraftId: { not: null } }, include: { contact: { select: { companyId: true } } } });
  let sent = 0;
  for (const r of rows) {
    try {
      const m = await getMessage(r.sendMailbox!, r.sendDraftId!, "id,isDraft,sentDateTime,subject");
      if (m.isDraft) continue;
      const when = m.sentDateTime ? new Date(m.sentDateTime) : new Date();
      await prisma.dealInvestor.update({ where: { id: r.id }, data: { status: Math.max(r.status, 2), sendDraftId: null, sendMailbox: null, sendDraftAt: null, updatedAt: when } });
      await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: m.subject ?? "Deal email", body: "Deal email sent from Outlook (Send deal)", contactId: r.contactId, companyId: r.contact.companyId, dealId: r.dealId, occurredAt: when });
      for (const extra of parseList(r.extraContactIds)) await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: m.subject ?? "Deal email", body: "Deal email sent from Outlook (Send deal)", contactId: extra, dealId: r.dealId, occurredAt: when }).catch(() => {});
      await advance(r.dealId, "Deal Taken To Market");
      sent++;
    } catch (e) {
      if (String(e).includes("404")) await prisma.dealInvestor.update({ where: { id: r.id }, data: { sendDraftId: null, sendMailbox: null, sendDraftAt: null } });
    }
  }
  return sent;
}

export type LaunchItem = { rowId: string; toContactIds: string[]; subject: string; html: string; cc?: string[] };
type Src = Awaited<ReturnType<typeof dealAttachments>>;
export async function chosenFiles(dealId: string, keys: string[] | undefined): Promise<Src> {
  if (!keys) return dealAttachments(dealId).catch(() => null); // no choice made: everything the sponsor sent
  const files = (await dealFiles(dealId)).filter((f) => keys.includes(f.key));
  if (!files.length) return null;
  const atts: (GraphAttachment & { _msg?: string; _box?: string; _bytes?: Uint8Array })[] = [];
  for (const f of files) {
    if (f.key === FAQ_KEY) {
      const { buildFaqPdf } = await import("@/lib/faq-pdf");
      const pdf = await buildFaqPdf(dealId);
      if (pdf) atts.push({ "@odata.type": "#microsoft.graph.fileAttachment", id: FAQ_KEY, name: pdf.name, contentType: "application/pdf", size: pdf.bytes.byteLength, isInline: false, _bytes: pdf.bytes });
      continue;
    }
    if (f.url) {
      const { fetchCloudFileByUrl } = await import("@/lib/cloud-links");
      const bytes = await fetchCloudFileByUrl(f.url, f.name).catch(() => null);
      if (bytes) atts.push({ "@odata.type": "#microsoft.graph.fileAttachment", id: f.attachmentId, name: f.name, contentType: f.contentType, size: bytes.byteLength, isInline: false, _bytes: bytes });
      continue;
    }
    // each file remembers its own mailbox: the workbook came to deals@ and the market overview to Aviel, and reading the second from the first's mailbox was a 404 (Millerville, Oct 26, 2026)
    atts.push({ "@odata.type": "#microsoft.graph.fileAttachment", id: f.attachmentId, name: f.name, contentType: f.contentType, size: f.size, isInline: false, _msg: f.messageId, _box: f.mailbox || undefined });
  }
  const anchor = files.find((f) => f.key !== FAQ_KEY && !f.url) ?? files.find((f) => f.key !== FAQ_KEY) ?? files[0];
  return { mailbox: anchor.mailbox || DEALS_MAILBOX(), messageId: anchor.messageId, atts };
}
export type LaunchResult = { rowId: string; firm: string; to: string[]; ok: boolean; error?: string };

/** Build a message in the sender's mailbox with the deal's attachments and send it. */
export async function sendMessage(mailbox: string, to: string[], subject: string, html: string, src: Src, cc: string[] = []) {
  const draft = await createDraft(mailbox, { subject, toRecipients: to, ccRecipients: cc.filter((c) => c && !to.some((t) => t.toLowerCase() === c.toLowerCase())), bodyHtml: `<html><body>${outlookBlankLines(tidyWordBlocks(html))}</body></html>` });
  try {
    if (src) for (const a of src.atts) await copyAcross(homeOf(src, a), a, mailbox, draft.id);
  } catch (e) {
    await discardDraft(mailbox, draft.id);
    throw e;
  }
  const fresh = await getMessage(mailbox, draft.id, "id,internetMessageId");
  await graph(`/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draft.id)}/send`, { method: "POST" });
  return fresh.internetMessageId ?? null;
}

/** Where an attachment is read from: its own mailbox and message when it remembers them, else the chosen set's anchor. */
function homeOf(src: NonNullable<Src>, a: GraphAttachment & { _msg?: string; _box?: string }) {
  return { mailbox: a._box ?? src.mailbox, messageId: a._msg ?? src.messageId };
}

/** A send that failed while attaching leaves its half-built draft in the mailbox's Drafts folder otherwise (Millerville, Oct 26, 2026: dozens, after a throttle). */
async function discardDraft(mailbox: string, draftId: string) {
  await graph(`/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draftId)}`, { method: "DELETE" }).catch(() => null);
}

/**
 * A follow-up: reply all on the deal email this mailbox sent that firm (found by its Internet Message-ID in this
 * mailbox only, never another), to the people picked, the note written above the quoted thread with the signature,
 * the chosen files attached. Throws when the sent email is not in this mailbox, so nothing goes out on a wrong thread.
 */
export async function sendReplyAll(mailbox: string, replyToMessageId: string, to: string[], html: string, src: Src, cc: string[] = []) {
  const { findMessageCopy } = await import("@/lib/lp-message");
  const copy = await findMessageCopy(replyToMessageId, mailbox);
  if (!copy || copy.box.toLowerCase() !== mailbox.toLowerCase()) throw new Error("the deal email this would reply to is not in your mailbox");
  const { createReplyAllDraft, updateDraftBody } = await import("@/lib/graph");
  const draft = await createReplyAllDraft(mailbox, copy.id);
  await graph(`/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draft.id)}`, { method: "PATCH", body: JSON.stringify({ toRecipients: to.map((address) => ({ emailAddress: { address } })), ccRecipients: cc.filter((c) => c && !to.some((t) => t.toLowerCase() === c.toLowerCase())).map((address) => ({ emailAddress: { address } })) }) });
  const body = draft.body?.content ?? "";
  const block = `${outlookBlankLines(tidyWordBlocks(html))}${/data-signature=/.test(html) ? "" : BLANK_LINE + (await signatureFor(mailbox))}`; // the General follow-up carries the signature already (marked); older saved ones get it here
  const at = body.search(/<body[^>]*>/i);
  try {
    await updateDraftBody(mailbox, draft.id, at >= 0 ? body.replace(/(<body[^>]*>)/i, `$1${block}<br>`) : `${block}<br>${body}`);
    if (src) for (const a of src.atts) await copyAcross(homeOf(src, a), a, mailbox, draft.id);
  } catch (e) {
    await discardDraft(mailbox, draft.id);
    throw e;
  }
  const fresh = await getMessage(mailbox, draft.id, "id,internetMessageId");
  await graph(`/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(draft.id)}/send`, { method: "POST" });
  return fresh.internetMessageId ?? null;
}

/** LAUNCH: every firm gets its own edited email, all sent now. Rows flip to Deal Sent; the deal goes to market. */
const PACE_MS = 1500; // a human sends one email at a time; a burst of thirty identical emails in two seconds looks like bulk mail

export async function launchDealEmails(dealId: string, items: LaunchItem[], mailbox: string, fileKeys?: string[]): Promise<LaunchResult[]> {
  if (!graphConfigured()) return items.map((i) => ({ rowId: i.rowId, firm: "", to: [], ok: false, error: "Microsoft 365 is not connected" }));
  const src = await chosenFiles(dealId, fileKeys);
  const out: LaunchResult[] = [];
  let sentSoFar = 0;
  for (const item of items) {
    if (sentSoFar > 0) await new Promise((r) => setTimeout(r, PACE_MS + Math.floor(Math.random() * 700)));
    sentSoFar++;
    const row = await prisma.dealInvestor.findUnique({ where: { id: item.rowId }, include: { contact: { include: { company: true } } } });
    if (!row) continue;
    const firm = row.contact.company?.name ?? "";
    const people = await prisma.contact.findMany({ where: { id: { in: item.toContactIds.length ? item.toContactIds : [row.contactId] }, email: { not: null } } });
    const to = people.map((p) => p.email!);
    if (!to.length) {
      out.push({ rowId: row.id, firm, to, ok: false, error: "nobody with an email picked" });
      continue;
    }
    try {
      const messageId = await sendMessage(mailbox, to, item.subject, item.html, src, item.cc ?? []);
      const now = new Date();
      await prisma.dealInvestor.update({ where: { id: row.id }, data: { status: Math.max(row.status, 2), bodyOverride: item.html, extraContactIds: toJson(people.map((p) => p.id).filter((id) => id !== row.contactId)), sendDraftId: null, sendMailbox: null, sendDraftAt: null, updatedAt: now } });
      for (const p of people) await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: item.subject, body: "Deal email sent (Send deal)", externalId: p.id === people[0].id ? messageId : null, contactId: p.id, companyId: row.contact.companyId, dealId, occurredAt: now }).catch(() => {});
      out.push({ rowId: row.id, firm, to, ok: true });
    } catch (e) {
      out.push({ rowId: row.id, firm, to, ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 200) });
    }
  }
  if (out.some((r) => r.ok)) await advance(dealId, "Deal Taken To Market");
  return out;
}

/** "Send preview email": the exact email for one firm, delivered to the sender instead. */
export async function sendPreviewToSelf(dealId: string, item: LaunchItem, mailbox: string, fileKeys?: string[]): Promise<{ ok: boolean; error?: string }> {
  if (!graphConfigured()) return { ok: false, error: "Microsoft 365 is not connected" };
  try {
    const src = await chosenFiles(dealId, fileKeys);
    await sendMessage(mailbox, [mailbox], `[PREVIEW] ${item.subject}`, item.html, src);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 200) };
  }
}

// ---------- the General email: one version for everyone, and edits asked of the CRM ----------

/** The deal email with no one's name in it: the starting point every firm's email derives from. */
export async function renderGeneralDealEmail(opts: { templateId: string; dealId: string; senderName: string; mailbox: string }) {
  const { FIRST_NAME_MARKER } = await import("@/lib/first-name-marker");
  await (await import("@/lib/zip")).ensureZip(opts.dealId).catch(() => null); // the zip, looked up once, so the address line is complete (Oct 19, 2026)
  const deal = await withChildren(await prisma.deal.findUniqueOrThrow({ where: { id: opts.dealId } }));
  return renderDealEmail({ templateId: opts.templateId, deal: deal as unknown as Record<string, unknown>, contact: { firstName: FIRST_NAME_MARKER, lastName: "", email: "", id: "" }, company: null, openingLine: "hope you are well.", bodyOverride: null, senderName: opts.senderName, mailbox: opts.mailbox });
}

const Revised = z.object({ subject: z.string().describe("The subject line, unchanged unless the request was about it."), html: z.string().describe("The full email HTML after the change.") });

/** Apply a plain-English request ("emphasize the business plan more") to the email; everything else stays as it was. */
/** The newest spreadsheet on the deal (its own files and a portfolio's parts), read as text: the model the sponsor last sent. */
async function latestSpreadsheet(dealId: string): Promise<{ name: string; receivedAt: Date; text: string } | null> {
  const f = await prisma.dealFile.findFirst({ where: { OR: [{ dealId }, { deal: { parentDealId: dealId } }], AND: { OR: [".xlsx", ".xlsm", ".xls"].map((ext) => ({ name: { endsWith: ext, mode: "insensitive" as const } })) } }, orderBy: { receivedAt: "desc" } });
  if (!f) return null;
  try {
    const bytes = f.url ? await (await import("@/lib/cloud-links")).fetchCloudFileByUrl(f.url, f.name) : new Uint8Array(await graph<ArrayBuffer>(`/users/${encodeURIComponent(f.mailbox)}/messages/${encodeURIComponent(f.graphId)}/attachments/${encodeURIComponent(f.attachmentId)}/$value`, { raw: true }));
    if (!bytes) return null;
    const text = await (await import("@/lib/attachments")).attachmentToText(f.name, f.contentType, bytes);
    return text ? { name: f.name, receivedAt: f.receivedAt, text } : null;
  } catch {
    return null;
  }
}

const money = (v: unknown) => (typeof v === "number" && v >= 1000 ? `$${Math.round(v).toLocaleString("en-US")}` : v == null || v === "" ? "blank" : String(v));

/**
 * "Refresh from the latest information" on the Send deal page (Jonathan, Oct 26, 2026: Zamir's team sent a model with lower debt and
 * the write-up still showed the old figures). The newest spreadsheet on the deal is read into the ticket, underwriting figures replacing
 * what is there and the narrative untouched, exactly as "use the latest model" typed into the change box does. The page then re-flows the
 * email from the ticket, keeping every paragraph edited by hand. The ask before and after come back so a subject carrying it can follow.
 */
export async function refreshTicketFromLatest(dealId: string, by?: string): Promise<{ model: string | null; changes: string[]; askFrom: string | null; askTo: string | null; already?: boolean }> {
  const { amountMM } = await import("@/lib/deal-copy");
  const before = await prisma.deal.findUniqueOrThrow({ where: { id: dealId }, select: { requestedAmount: true, sponsorCompanyId: true } });
  const model = await latestSpreadsheet(dealId);
  const changes: string[] = [];
  // a model the ticket already took in (a refresh or a re-underwrite since it arrived) is not read again: a 14 MB workbook takes two minutes
  const readAlready = model ? await prisma.activity.findFirst({ where: { dealId, type: "NOTE", occurredAt: { gte: model.receivedAt }, body: { contains: model.name }, OR: [{ body: { startsWith: "Ticket refreshed from" } }, { body: { startsWith: "Re-underwritten from" } }] }, select: { id: true } }) : null;
  if (model && readAlready) return { model: model.name, changes, askFrom: null, askTo: null, already: true };
  if (model) {
    const { mergeIntoDeal, showVal } = await import("@/lib/deal-knowledge");
    const text = `=== ${model.name} (the latest model, received ${model.receivedAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" })}; its figures replace older ones) ===\n${model.text}`;
    const r = await mergeIntoDeal(dealId, text, `Refresh from ${model.name}`, { modelAttached: true, attachments: [model.name], overwriteNumbers: true });
    for (const c of r.changes) changes.push(`${c.label}: ${showVal(c.field, c.from)} to ${showVal(c.field, c.to)}`);
    if (changes.length) await logActivity({ type: "NOTE", body: `Ticket refreshed from ${model.name} on the Send deal page${by ? ` by ${by}` : ""}: ${changes.join("; ")}.`, dealId, companyId: before.sponsorCompanyId });
  }
  const after = await prisma.deal.findUniqueOrThrow({ where: { id: dealId }, select: { requestedAmount: true } });
  const ask = (v: number | null) => (v ? amountMM(v) : null);
  return { model: model?.name ?? null, changes, askFrom: ask(before.requestedAmount), askTo: ask(after.requestedAmount) };
}

/**
 * "Ask the CRM to change this email" (Jonathan, Oct 13, 2026: "update all the metrics based on the most recent model they
 * sent us" did nothing, because this only ever saw the email's text). Three steps now. When the request is about the
 * deal's figures, the ticket is updated first: the instruction's own figures and, when it refers to the model or the
 * latest numbers, the newest spreadsheet on the deal are read by the extractor and the underwriting fields replace what
 * is there (`overwriteNumbers`; the narrative is not touched). Then the General email is rendered afresh from the template
 * and its marked figures are refreshed in place (a paragraph edited by hand stays). Then Claude applies whatever wording
 * the request still asks for. The ticket changes come back so the page can say what moved.
 */
export async function reviseDealEmail(opts: { dealId: string; subject: string; html: string; instruction: string; templateId?: string | null; fields?: Record<string, string> | null; senderName?: string; mailbox?: string }): Promise<{ subject: string; html: string; fields?: Record<string, string>; changes: string[] } | { error: string }> {
  if (!process.env.ANTHROPIC_API_KEY) return { error: "Claude is not configured." };
  const deal = await prisma.deal.findUnique({ where: { id: opts.dealId }, include: { facts: { orderBy: { createdAt: "desc" }, take: 40 } } });
  if (!deal) return { error: "Deal not found." };
  const instruction = opts.instruction.trim();
  const changes: string[] = [];
  let html = opts.html;
  let fields = opts.fields ?? undefined;
  let subject = opts.subject;
  // step 1: the ticket, when the request is about figures
  const aboutFigures = /metric|number|figure|price|capitaliz|\bcap\b|debt|loan|equity|\bask\b|raise|irr|multiple|yield|occupan|rent|noi|model|underwrit|\$|\d{2,}|mm\b|million/i.test(instruction);
  const fromModel = /model|underwriting|most recent|latest|updated|newest|they sent|was sent|sent (?:us|over)|attached/i.test(instruction);
  if (aboutFigures) {
    const model = fromModel ? await latestSpreadsheet(opts.dealId) : null;
    const text = [`INSTRUCTION FROM ${opts.senderName ?? "the team"} (the figures stated here are authoritative wherever they differ from the documents):\n${instruction}`, model ? `\n\n=== ${model.name} (the latest model, received ${model.receivedAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" })}) ===\n${model.text}` : ""].join("");
    try {
      const { mergeIntoDeal } = await import("@/lib/deal-knowledge");
      const r = await mergeIntoDeal(opts.dealId, text, "Instruction on the Send deal page", { modelAttached: Boolean(model), attachments: model ? [model.name] : [], overwriteNumbers: true });
      const { showVal } = await import("@/lib/deal-knowledge");
      for (const c of r.changes) changes.push(`${c.label}: ${showVal(c.field, c.from)} to ${showVal(c.field, c.to)}`);
      if (changes.length) await logActivity({ type: "NOTE", body: `Ticket updated from the Send deal page ("${instruction.slice(0, 160)}"${model ? `, read with ${model.name}` : ""}): ${changes.join("; ")}.`, dealId: opts.dealId, companyId: deal.sponsorCompanyId }).catch(() => null);
    } catch (e) {
      return { error: `Could not update the ticket: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` };
    }
    if (fromModel && !model) changes.push("No spreadsheet is on this deal, so only the figures in your request were applied");
    // step 2: the email's figures follow the ticket
    if (changes.length && opts.templateId) {
      try {
        const fresh = await renderGeneralDealEmail({ templateId: opts.templateId, dealId: opts.dealId, senderName: opts.senderName ?? "RJL Capital Advisors", mailbox: opts.mailbox ?? "jonathan@rjlcapadvisors.com" });
        const { refreshDealFields } = await import("@/lib/merge");
        // a subject still carrying the old ask was the template's: it follows the ticket too
        if (deal.requestedAmount && (subject.includes(`$${Math.round(deal.requestedAmount).toLocaleString("en-US")}`) || subject.includes((await import("@/lib/deal-copy")).amountMM(deal.requestedAmount)))) subject = fresh.subject;
        const merged = refreshDealFields(html, fresh.html, fields);
        if (merged) { html = merged.html; fields = merged.fields; }
        else { html = fresh.html; fields = (await import("@/lib/merge")).dealFieldsOf(fresh.html); } // no marks to refresh: the fresh email, edits lost
      } catch { /* the wording step still runs on the email as it is */ }
    }
  }
  // step 3: the wording
  const facts = deal.facts.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join("\n");
  try {
    const client = claude("email-revise");
    const res = await client.messages.parse({
      model: "claude-opus-5",
      max_tokens: 8000,
      system: [
        "You edit an outbound deal email for RJL Capital Advisors, a real estate capital advisor emailing institutional investors. Apply the requested change and nothing else.",
        "Keep: the HTML structure and inline styles, every data-deal attribute (those elements take the ticket's latest numbers), the greeting line with its empty <span data-first-name> placeholder, the bold lead-ins, the signature block at the end (verbatim), and every fact and number. Never invent figures; if the request needs information you do not have, work with what is in the email and the deal notes.",
        "When the ticket changes listed below were already applied, the email already carries those figures: do not change them again. Apply only what else the request asks for; if nothing else is asked, return the email exactly as given.",
        "Tone: concise, direct, professional, one-to-one (not a blast). No dashes as punctuation. Return the complete email HTML.",
      ].join(" "),
      messages: [{ role: "user", content: ["REQUEST:", instruction, "", "TICKET CHANGES ALREADY APPLIED AND REFLECTED IN THE EMAIL:", changes.length ? changes.map((c) => `- ${c}`).join("\n") : "(none)", "", "SUBJECT:", subject, "", "EMAIL HTML:", html, "", "DEAL NOTES (Questions answered on the ticket, for reference):", facts || "(none)"].join("\n") }],
      output_config: { format: zodOutputFormat(Revised) },
    });
    const out = res.parsed_output;
    if (!out?.html) return changes.length ? { subject, html, fields, changes } : { error: "No revision came back." };
    return { subject: out.subject || subject, html: out.html, fields, changes };
  } catch (e) {
    if (changes.length) return { subject, html, fields, changes: [...changes, `The wording step failed (${String(e instanceof Error ? e.message : e).slice(0, 120)}); the figures were updated`] };
    return { error: String(e instanceof Error ? e.message : e).slice(0, 200) };
  }
}

// ---------- one person, after launch: an LP on a call asks to see the deal ----------

/**
 * Draft the deal email to a single contact in the sender's Outlook, attachments included, ready to send.
 * Uses the General email saved on the Send deal page (with this person's first name) when there is one, else the
 * house template; attaches the files chosen there, else the usual first six. The person joins the progress report
 * as Deal Not Sent and flips to Deal Sent once the draft leaves Drafts (syncSendDrafts).
 */
export async function draftDealToOne(dealId: string, contactId: string, mailbox: string, senderName: string): Promise<FollowUpResult> {
  if (!graphConfigured()) return { ok: false, reason: "Microsoft 365 is not connected" };
  const [deal, contact] = await Promise.all([prisma.deal.findUniqueOrThrow({ where: { id: dealId } }).then(withChildren), prisma.contact.findUniqueOrThrow({ where: { id: contactId }, include: { company: true } })]);
  if (!contact.email) return { ok: false, reason: `${[contact.firstName, contact.lastName].filter(Boolean).join(" ") || "This contact"} has no email address on file` };

  if (await isSponsorSide(dealId, contactId)) return { ok: false, reason: "That person is at the sponsor; the deal email goes to LPs" };
  const row = await prisma.dealInvestor.upsert({ where: { dealId_contactId: { dealId, contactId } }, create: { dealId, contactId, status: 1 }, update: {} });
  if (row.sendDraftId && row.sendMailbox) {
    const d = await getMessage(row.sendMailbox, row.sendDraftId, "id,isDraft,webLink,internetMessageId").catch(() => null);
    if (d?.isDraft) return { ok: true, webLink: d.webLink ?? "", outlookLink: await outlookDesktopLink(row.sendMailbox, d.id), messageId: d.internetMessageId ?? null, mode: "new", attachments: 0 };
  }

  let state: { templateId?: string; general?: { subject: string; html: string } | null; chosenFiles?: string[] } = {};
  try {
    state = (JSON.parse(deal.details || "{}") as { sendState?: typeof state }).sendState ?? {};
  } catch {
    /* no saved send state */
  }
  let subject: string, html: string;
  if (state.general?.html) {
    const { withFirstName } = await import("@/lib/first-name-marker");
    subject = state.general.subject;
    html = withFirstName(state.general.html, contact.firstName);
  } else {
    const templates = await prisma.emailTemplate.findMany({ where: { kind: "DEAL", workspace: "CA", NOT: { OR: [{ name: { contains: "Engagement" } }, { name: { startsWith: "(archived)" } }] } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
    const tpl = (state.templateId && templates.find((t) => t.id === state.templateId)) || templates.find((t) => t.name.startsWith("Deal email (house")) || templates[0];
    if (!tpl) return { ok: false, reason: "No deal email template on file" };
    const r = await renderDealEmail({ templateId: tpl.id, deal: deal as unknown as Record<string, unknown>, contact, company: contact.company, openingLine: null, bodyOverride: null, senderName, mailbox });
    subject = r.subject;
    html = r.html;
  }
  const keys = state.chosenFiles ?? (await dealFiles(dealId).catch(() => [])).slice(0, 6).map((f) => f.key);
  try {
    const src = await chosenFiles(dealId, keys);
    const draft = await createDraft(mailbox, { subject, toRecipients: [contact.email], bodyHtml: `<html><body>${outlookBlankLines(tidyWordBlocks(html))}</body></html>` });
    let attachments = 0;
    if (src) for (const a of src.atts) { await copyAcross({ mailbox: src.mailbox, messageId: (a as GraphAttachment & { _msg?: string })._msg ?? src.messageId }, a, mailbox, draft.id); attachments++; }
    const fresh = await getMessage(mailbox, draft.id, "id,webLink,internetMessageId");
    await prisma.dealInvestor.update({ where: { id: row.id }, data: { sendDraftId: draft.id, sendMailbox: mailbox, sendDraftAt: new Date(), bodyOverride: html, updatedAt: row.updatedAt } });
    return { ok: true, webLink: fresh.webLink ?? "", outlookLink: await outlookDesktopLink(mailbox, draft.id), messageId: fresh.internetMessageId ?? null, mode: "new", attachments };
  } catch (e) {
    return { ok: false, reason: String(e instanceof Error ? e.message : e).slice(0, 200) };
  }
}
