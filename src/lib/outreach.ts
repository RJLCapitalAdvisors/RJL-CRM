import { prisma } from "@/lib/db";
import { addAttachment, ensureMailFolder, graph, graphConfigured, listAttachments } from "@/lib/graph";
import { cleanFileName, reachFileProblem, REACH_PART_BYTES } from "@/lib/reach-files";
import { bestContactForCompany } from "@/lib/engagement";
import type { DealFile } from "@/lib/send-deal";
import { stripDashes } from "@/lib/style";
import { AWAITING_RESPONSE, mergeNote } from "@/lib/tracker";
import { hasCriteria, nextReachContact } from "@/lib/reach-rotation";

/**
 * Reach out (Jonathan, Oct 28, 2026): from Investor search, tick up to thirty LPs and send them the firm's brochure through the
 * very same machinery as a deal: a record that the Send deal page, the launch queue (one email at a time, paced by the
 * attachment), bounces, departures and Follow ups all work on. The record is a Deal in the stage "Outreach", which no board,
 * report, reader or sweep lists (every one of those picks stages by name), so it never passes for a deal.
 */
export const OUTREACH_STAGE = "Outreach";
/** The most firms in one reach out: 100 for investors (Jonathan, Nov 25, 2026; it was 30) and 100 for sponsors (Nov 11, 2026). */
export const MAX_OUTREACH = 100;
export const MAX_OUTREACH_SPONSOR = 100;
export const isOutreach = (d: { stage?: string | null } | null | undefined) => d?.stage === OUTREACH_STAGE;
/** Who a reach out goes to: LPs (Investor search) or sponsors (Sponsor search, Jonathan, Oct 28, 2026). Kept in the record's details. */
export type Audience = "investor" | "sponsor";
export const outreachAudience = (details: string | null | undefined): Audience => {
  try {
    return (JSON.parse(details || "{}") as { audience?: string }).audience === "sponsor" ? "sponsor" : "investor";
  } catch {
    return "investor";
  }
};
/** The pages of a reach out live under the search it came from: /investors/reach/<id> or /sponsors/reach/<id>. */
export const reachBase = (audience: Audience) => (audience === "sponsor" ? "/sponsors" : "/investors");
/** The most firms in one reach out for an audience. */
export const maxOutreach = (audience: Audience) => (audience === "sponsor" ? MAX_OUTREACH_SPONSOR : MAX_OUTREACH);
const NAME_PREFIX = (audience: Audience) => (audience === "sponsor" ? "Sponsor reach out · " : "Reach out · ");

const DEALS_MAILBOX = () => process.env.DEALS_MAILBOX ?? "deals@rjlcapadvisors.com";

/**
 * One reach out: a record with the ticked firms as Deal Not Sent rows, ready for the Send page. The person who starts it owns it
 * (Deal.ownerId), and the sidebar and the list under Reach out show each person their own (Jonathan, Nov 23, 2026).
 */
export async function createOutreach(companyIds: string[], audience: Audience = "investor", ownerId: string | null = null): Promise<{ id: string; firms: number }> {
  const ids = [...new Set(companyIds)].slice(0, maxOutreach(audience));
  const day = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
  const sameDay = await prisma.deal.count({ where: { stage: OUTREACH_STAGE, name: { startsWith: `${NAME_PREFIX(audience)}${day}` } } });
  const name = `${NAME_PREFIX(audience)}${day}${sameDay ? ` (${sameDay + 1})` : ""}`;
  const deal = await prisma.deal.create({ data: { name, stage: OUTREACH_STAGE, ownerId, details: JSON.stringify({ outreach: true, audience }) } });
  let firms = 0;
  // a firm with no criteria that stayed quiet on an earlier reach out gets the next person there (reach-rotation.ts, Dec 8, 2026)
  const rotation = audience === "investor" ? await reachRotation(ids, deal.createdAt).catch(() => new Map<string, Rotation>()) : new Map<string, Rotation>();
  for (const cid of ids) {
    // the person starred (else ticked) on the company page is the firm's row; with nobody picked there, whoever we write to most (Jonathan, Dec 1, 2026)
    const chosen = await prisma.contact.findFirst({ where: { companyId: cid, dealSend: true, email: { not: null }, departedAt: null, unsubscribed: false }, orderBy: [{ dealAddress: "desc" }, { lastActivityAt: { sort: "desc", nulls: "last" } }], select: { id: true } });
    const next = rotation.get(cid);
    const c = chosen ?? (next ? { id: next.contactId } : await bestContactForCompany(cid));
    if (!c) continue;
    await prisma.dealInvestor.create({ data: { dealId: deal.id, contactId: c.id, status: 1 } }).catch(() => null);
    firms++;
  }
  return { id: deal.id, firms };
}

/** One firm's turn of the rotation: who the reach out goes to now, and who was written to before without an answer. */
export type Rotation = { contactId: string; quiet: { name: string; at: string }[] };

/**
 * The next person at each firm that has no criteria on file and never answered an earlier investor reach out (the rule and its
 * pure half are in reach-rotation.ts). Only firms that rotate are in the result; every other firm keeps the usual pick. `before`
 * is when the reach out being built was created, so its own emails and later reach outs never move its picks.
 */
export async function reachRotation(companyIds: string[], before: Date): Promise<Map<string, Rotation>> {
  const out = new Map<string, Rotation>();
  const ids = [...new Set(companyIds)];
  if (!ids.length) return out;
  // these firms' rows still quiet on earlier investor reach outs
  const rows = await prisma.dealInvestor.findMany({ where: { status: { in: AWAITING_RESPONSE }, contact: { companyId: { in: ids } }, deal: { ...audienceWhere("investor"), createdAt: { lt: before } } }, select: { id: true, contactId: true, updatedAt: true, contact: { select: { companyId: true } } } });
  if (!rows.length) return out;
  const cos = await prisma.company.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.contact.companyId!))] } },
    select: { id: true, criteria: true, contacts: { select: { id: true, firstName: true, lastName: true, email: true, unsubscribed: true, departedAt: true, bounceReason: true, dealSend: true, marketingContact: true, lastActivityAt: true, criteria: true }, orderBy: [{ marketingContact: "desc" }, { lastActivityAt: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }] } },
  });
  const open = cos
    .map((c) => ({ id: c.id, criteria: c.criteria, contacts: c.contacts, writable: c.contacts.filter((p) => p.email && !p.unsubscribed && !p.departedAt && !p.bounceReason) }))
    .filter((c) => c.writable.length && !c.writable.some((p) => p.dealSend) && !hasCriteria(c.criteria) && !c.contacts.some((p) => hasCriteria(p.criteria)));
  if (!open.length) return out;
  const openIds = new Set(open.map((c) => c.id));
  const quietRows = rows.filter((r) => openIds.has(r.contact.companyId!));
  // who each quiet reach out actually went to, and when; a row with no email on record counts its own person
  const launches = await prisma.dealLaunch.findMany({ where: { rowId: { in: quietRows.map((r) => r.id) }, status: { in: ["SENT", "BOUNCED"] } }, select: { rowId: true, toContactIds: true, sentAt: true, createdAt: true } });
  const tried = new Map<string, Map<string, number>>();
  const note = (cid: string, contactId: string, at: Date) => {
    const m = tried.get(cid) ?? new Map<string, number>();
    m.set(contactId, Math.max(m.get(contactId) ?? 0, at.getTime()));
    tried.set(cid, m);
  };
  const rowCo = new Map(quietRows.map((r) => [r.id, r.contact.companyId!]));
  const launched = new Set<string>();
  for (const l of launches) {
    launched.add(l.rowId);
    let to: string[] = [];
    try {
      to = JSON.parse(l.toContactIds) as string[];
    } catch {}
    for (const id of to) note(rowCo.get(l.rowId)!, id, l.sentAt ?? l.createdAt);
  }
  for (const r of quietRows) if (!launched.has(r.id)) note(r.contact.companyId!, r.contactId, r.updatedAt);
  // best first: the people we usually write to, then everyone else who can be written to
  const { usualRecipientsMany } = await import("@/lib/send-deal");
  const usual = await usualRecipientsMany(new Map(open.map((c) => [c.id, c.writable.map((p) => ({ id: p.id, email: p.email }))]))).catch(() => new Map<string, string[]>());
  for (const c of open) {
    const t = tried.get(c.id);
    if (!t?.size) continue;
    const order = [...(usual.get(c.id) ?? []), ...c.writable.map((p) => p.id)];
    const contactId = nextReachContact(order, t);
    if (!contactId) continue;
    const quiet = [...t].sort((a, b) => b[1] - a[1]).map(([id, at]) => {
      const p = c.contacts.find((x) => x.id === id);
      return { name: p ? [p.firstName, p.lastName].filter(Boolean).join(" ") || p.email || "someone" : "someone no longer on file", at: new Date(at).toISOString() };
    });
    out.set(c.id, { contactId, quiet });
  }
  return out;
}

export const audienceWhere = (audience: Audience) => ({ stage: OUTREACH_STAGE, details: audience === "sponsor" ? { contains: '"audience":"sponsor"' } : { not: { contains: '"audience":"sponsor"' } } });

export type OutreachListItem = { id: string; name: string; firms: number; sent: number; createdAt: Date; by: string | null };

/**
 * The latest reach outs, for the rail under Reach out: a launch still going is a click away. Each person's own come first and
 * the team's after them, named (Jonathan, Nov 23, 2026: "silo our two reach outs"); with nobody signed in, everyone's together.
 */
export async function recentOutreaches(audience: Audience = "investor", me: string | null = null, take = 5): Promise<{ mine: OutreachListItem[]; others: OutreachListItem[] }> {
  const select = { id: true, name: true, createdAt: true, owner: { select: { name: true } }, investors: { select: { status: true } } } as const;
  const shape = (r: { id: string; name: string; createdAt: Date; owner: { name: string | null } | null; investors: { status: number }[] }): OutreachListItem => ({ id: r.id, name: r.name, firms: r.investors.length, sent: r.investors.filter((i) => i.status >= 2).length, createdAt: r.createdAt, by: r.owner?.name?.split(" ")[0] ?? null });
  if (!me) return { mine: (await prisma.deal.findMany({ where: audienceWhere(audience), orderBy: { createdAt: "desc" }, take, select })).map(shape), others: [] };
  const [mine, others] = await Promise.all([
    prisma.deal.findMany({ where: { ...audienceWhere(audience), ownerId: me }, orderBy: { createdAt: "desc" }, take, select }),
    prisma.deal.findMany({ where: { ...audienceWhere(audience), OR: [{ ownerId: null }, { ownerId: { not: me } }] }, orderBy: { createdAt: "desc" }, take: 3, select }),
  ]);
  return { mine: mine.map(shape), others: others.map(shape) };
}

// ---------- the brochure: one file, kept as an attachment on a draft in deals@, attached to every reach-out email ----------

export const BROCHURE_KEY = "brochure";
const BROCHURE_SETTING = "outreachBrochure";
const UPLOAD_SETTING = "outreachBrochureUpload";
/** Graph upload sessions take ranges in multiples of 320 KiB; ten of them stay under the 4.5 MB a Vercel request may carry. */
export const BROCHURE_PART_BYTES = 327_680 * 10;
export const BROCHURE_MAX_BYTES = 25 * 1024 * 1024;

export type Brochure = { mailbox: string; graphId: string; attachmentId: string; name: string; size: number; contentType: string; uploadedAt: string; by: string | null };
type Upload = { uploadUrl: string; mailbox: string; graphId: string; name: string; size: number; contentType: string; parts: number; received: number };

const readJson = async <T,>(key: string): Promise<T | null> => {
  const s = await prisma.setting.findUnique({ where: { key } }).catch(() => null);
  if (!s?.value) return null;
  try {
    return JSON.parse(s.value) as T;
  } catch {
    return null;
  }
};
const writeJson = (key: string, v: unknown) => prisma.setting.upsert({ where: { key }, create: { key, value: JSON.stringify(v) }, update: { value: JSON.stringify(v) } });

export const brochureInfo = () => readJson<Brochure>(BROCHURE_SETTING);

/** The brochure as a file on a reach-out record: the Send page lists it, ticks it, and the launch reads its bytes from deals@ like any attachment. */
export async function brochureFile(): Promise<DealFile | null> {
  const b = await brochureInfo();
  if (!b) return null;
  return { key: BROCHURE_KEY, mailbox: b.mailbox, messageId: b.graphId, attachmentId: b.attachmentId, name: b.name, size: b.size, contentType: b.contentType, from: b.by ?? "RJL CRM", receivedAt: b.uploadedAt };
}

export async function brochureBytes(): Promise<{ bytes: Uint8Array; name: string; contentType: string } | null> {
  const b = await brochureInfo();
  if (!b || !graphConfigured()) return null;
  const q = encodeURIComponent;
  const bytes = new Uint8Array(await graph<ArrayBuffer>(`/users/${q(b.mailbox)}/messages/${q(b.graphId)}/attachments/${q(b.attachmentId)}/$value`, { raw: true }));
  return { bytes, name: b.name, contentType: b.contentType };
}

/**
 * One part of the brochure, in order (part 0 first). Part 0 opens a draft in deals@ and an upload session on it; every part is put
 * to that session; the last one records the attachment and drops the brochure it replaces. Returns what the page shows.
 */
export async function receiveBrochurePart(opts: { part: number; parts: number; name: string; size: number; contentType: string; bytes: Uint8Array; by: string | null }): Promise<{ done: boolean; received: number; brochure?: Brochure }> {
  if (!graphConfigured()) throw new Error("Microsoft 365 is not connected");
  const name = opts.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brochure.pdf";
  if (opts.size <= 0 || opts.size > BROCHURE_MAX_BYTES) throw new Error("the brochure must be under 25 MB");
  const q = encodeURIComponent;
  const mailbox = DEALS_MAILBOX();
  let up = await readJson<Upload>(UPLOAD_SETTING);
  if (opts.part === 0) {
    if (up?.graphId) await graph(`/users/${q(mailbox)}/messages/${q(up.graphId)}`, { method: "DELETE" }).catch(() => null); // an upload left half done
    const draft = await graph<{ id: string }>(`/users/${q(mailbox)}/messages`, { method: "POST", body: JSON.stringify({ subject: `RJL CRM: reach-out brochure (${name}), do not delete`, body: { contentType: "text", content: "The brochure attached to every reach-out email the CRM sends. Replace it from the Send page of a reach out." } }) });
    const session = await graph<{ uploadUrl: string }>(`/users/${q(mailbox)}/messages/${q(draft.id)}/attachments/createUploadSession`, { method: "POST", body: JSON.stringify({ AttachmentItem: { attachmentType: "file", name, size: opts.size } }) });
    up = { uploadUrl: session.uploadUrl, mailbox, graphId: draft.id, name, size: opts.size, contentType: opts.contentType || "application/pdf", parts: opts.parts, received: 0 };
    await writeJson(UPLOAD_SETTING, up);
  }
  if (!up || up.received !== opts.part) throw new Error(`upload out of order (expected part ${up?.received ?? 0}, got ${opts.part}); start again`);
  const start = opts.part * BROCHURE_PART_BYTES;
  const end = start + opts.bytes.byteLength;
  if (end > up.size) throw new Error("more bytes than the file has");
  const res = await fetch(up.uploadUrl, { method: "PUT", headers: { "Content-Length": String(opts.bytes.byteLength), "Content-Range": `bytes ${start}-${end - 1}/${up.size}`, "Content-Type": "application/octet-stream" }, body: Buffer.from(opts.bytes) });
  if (!res.ok) throw new Error(`upload failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
  up.received = opts.part + 1;
  const done = end >= up.size;
  if (!done) {
    await writeJson(UPLOAD_SETTING, up);
    return { done: false, received: up.received };
  }
  // the attachment is on the draft now; its id comes from the list (the final PUT answers with a Location header only)
  const atts = await listAttachments(mailbox, up.graphId);
  const att = atts.filter((a) => a.name === name).sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0] ?? atts[0];
  if (!att) throw new Error("the upload finished but the attachment is not on the draft");
  const old = await brochureInfo();
  const brochure: Brochure = { mailbox, graphId: up.graphId, attachmentId: att.id, name, size: up.size, contentType: att.contentType ?? up.contentType, uploadedAt: new Date().toISOString(), by: opts.by };
  await writeJson(BROCHURE_SETTING, brochure);
  await prisma.setting.delete({ where: { key: UPLOAD_SETTING } }).catch(() => null);
  if (old && old.graphId !== up.graphId) await graph(`/users/${q(old.mailbox)}/messages/${q(old.graphId)}`, { method: "DELETE" }).catch(() => null);
  return { done: true, received: up.received, brochure };
}

// ---------- files added to one reach out, beside the brochure (reach-files.ts, Dec 14, 2026) ----------

const REACH_UPLOAD = (dealId: string) => `outreachFileUpload:${dealId}`;
const REACH_FOLDER = "CRM Files"; // where file-store.ts keeps the files pulled from links; the same folder, the same reason
type ReachUpload = { uploadUrl: string | null; mailbox: string; graphId: string; name: string; size: number; contentType: string; received: number };
export type ReachFile = { id: string; key: string; name: string; size: number };

/** The files added to this reach out, oldest first, shaped like any deal file so the Send page ticks them and the launch reads them. */
export async function reachFiles(dealId: string): Promise<DealFile[]> {
  const rows = await prisma.dealFile.findMany({ where: { dealId }, orderBy: { createdAt: "asc" } });
  return rows.map((f) => ({ key: `${f.graphId}::${f.attachmentId}`, mailbox: f.mailbox, messageId: f.graphId, attachmentId: f.attachmentId, name: f.name, size: f.size, contentType: f.contentType, from: f.fromEmail ?? "", receivedAt: f.receivedAt.toISOString() }));
}

/**
 * One part of a file for a reach out, in order (part 0 first). The file is put on a message of its own in deals@ (a small
 * one in a single request, a larger one through an upload session, a part at a time), the message is filed under "CRM Files",
 * and the file is recorded on the reach out. Returns the recorded file once the last part is in.
 */
export async function receiveReachFilePart(dealId: string, opts: { part: number; parts: number; name: string; size: number; contentType: string; bytes: Uint8Array; by: string | null }): Promise<{ done: boolean; received: number; file?: ReachFile }> {
  if (!graphConfigured()) throw new Error("Microsoft 365 is not connected");
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { stage: true } });
  if (!isOutreach(deal)) throw new Error("that is not a reach out");
  const q = encodeURIComponent;
  const mailbox = DEALS_MAILBOX();
  const name = cleanFileName(opts.name);
  const key = REACH_UPLOAD(dealId);
  let up = await readJson<ReachUpload>(key);
  if (opts.part === 0) {
    const have = [(await brochureInfo())?.name, ...(await prisma.dealFile.findMany({ where: { dealId }, select: { name: true } })).map((f) => f.name)].filter((n): n is string => Boolean(n));
    const problem = reachFileProblem(name, opts.size, have);
    if (problem) throw new Error(problem);
    if (up?.graphId) await graph(`/users/${q(mailbox)}/messages/${q(up.graphId)}`, { method: "DELETE" }).catch(() => null); // an upload left half done
    const draft = await graph<{ id: string }>(`/users/${q(mailbox)}/messages`, { method: "POST", body: JSON.stringify({ subject: `[CRM files] reach-out attachment (${name})`, body: { contentType: "text", content: "A file added to a reach out on its Send page. The CRM attaches it to that reach out's emails from here; remove it on the Send page, not here." } }) });
    let uploadUrl: string | null = null;
    if (opts.parts > 1) uploadUrl = (await graph<{ uploadUrl: string }>(`/users/${q(mailbox)}/messages/${q(draft.id)}/attachments/createUploadSession`, { method: "POST", body: JSON.stringify({ AttachmentItem: { attachmentType: "file", name, size: opts.size } }) })).uploadUrl;
    up = { uploadUrl, mailbox, graphId: draft.id, name, size: opts.size, contentType: opts.contentType || "application/pdf", received: 0 };
    await writeJson(key, up);
  }
  if (!up || up.received !== opts.part) throw new Error(`upload out of order (expected part ${up?.received ?? 0}, got ${opts.part}); start again`);
  const start = opts.part * REACH_PART_BYTES;
  const end = start + opts.bytes.byteLength;
  if (end > up.size) throw new Error("more bytes than the file has");
  if (up.uploadUrl) {
    const res = await fetch(up.uploadUrl, { method: "PUT", headers: { "Content-Length": String(opts.bytes.byteLength), "Content-Range": `bytes ${start}-${end - 1}/${up.size}`, "Content-Type": "application/octet-stream" }, body: Buffer.from(opts.bytes) });
    if (!res.ok) throw new Error(`upload failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
  } else {
    if (opts.bytes.byteLength !== up.size) throw new Error("the file did not arrive whole; start again");
    await addAttachment(mailbox, up.graphId, { name: up.name, contentType: up.contentType, bytes: opts.bytes });
  }
  up.received = opts.part + 1;
  if (end < up.size) {
    await writeJson(key, up);
    return { done: false, received: up.received };
  }
  // whole: out of Drafts into the folder (the move hands back the message's new id), then the attachment's id from the list
  const folderId = await ensureMailFolder(mailbox, REACH_FOLDER);
  const moved = await graph<{ id: string }>(`/users/${q(mailbox)}/messages/${q(up.graphId)}/move`, { method: "POST", body: JSON.stringify({ destinationId: folderId }) }).catch(() => ({ id: up!.graphId }));
  const att = (await listAttachments(mailbox, moved.id)).find((a) => a["@odata.type"] === "#microsoft.graph.fileAttachment");
  if (!att) throw new Error("the upload finished but the file is not on the message");
  const row = await prisma.dealFile.create({ data: { dealId, name: up.name, size: up.size, contentType: att.contentType ?? up.contentType, mailbox, graphId: moved.id, attachmentId: att.id, fromEmail: opts.by, receivedAt: new Date() } });
  await prisma.setting.delete({ where: { key } }).catch(() => null);
  return { done: true, received: up.received, file: { id: row.id, key: `${row.graphId}::${row.attachmentId}`, name: row.name, size: row.size } };
}

/** Take a file off a reach out: its record goes and so does its message in deals@. Refused while this reach out's emails are still going out, since they read the file when each one is sent. */
export async function removeReachFile(dealId: string, fileId: string): Promise<{ ok: boolean; reason?: string }> {
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { stage: true } });
  if (!isOutreach(deal)) return { ok: false, reason: "That is not a reach out." };
  const f = await prisma.dealFile.findFirst({ where: { id: fileId, dealId } });
  if (!f) return { ok: true }; // already gone
  const going = await prisma.dealLaunch.count({ where: { dealId, status: { in: ["QUEUED", "SENDING"] } } });
  if (going) return { ok: false, reason: `${going} email${going === 1 ? " of this reach out is" : "s of this reach out are"} still going out and would lose the file. Remove it once they have gone, or end the launch first.` };
  await prisma.dealFile.delete({ where: { id: f.id } });
  if (graphConfigured()) await graph(`/users/${encodeURIComponent(f.mailbox)}/messages/${encodeURIComponent(f.graphId)}`, { method: "DELETE" }).catch(() => null);
  return { ok: true };
}

// ---------- the email ----------

export const OUTREACH_TEMPLATE_KIND = "OUTREACH";
export const OUTREACH_SPONSOR_TEMPLATE_KIND = "OUTREACH_SPONSOR";
export const outreachTemplateKind = (audience: Audience) => (audience === "sponsor" ? OUTREACH_SPONSOR_TEMPLATE_KIND : OUTREACH_TEMPLATE_KIND);

/**
 * The first follow-up on a reach out starts from a template too (Jonathan, Dec 7, 2026: "make the message I sent, and the one I
 * followed up with, the standard message"): kind OUTREACH_FOLLOWUP for investors, OUTREACH_SPONSOR_FOLLOWUP for sponsors, edited
 * under Templates like the reach-out email itself. Its subject is not used: a follow-up is a reply on the reach-out email. With
 * no such template on file the follow-up starts from the deal follow-up line, as before.
 */
export const outreachFollowupKind = (audience: Audience) => `${outreachTemplateKind(audience)}_FOLLOWUP`;
export const OUTREACH_FOLLOWUP_KINDS = [outreachFollowupKind("investor"), outreachFollowupKind("sponsor")];
export async function outreachFollowupTemplate(audience: Audience): Promise<{ id: string } | null> {
  return prisma.emailTemplate.findFirst({ where: { kind: outreachFollowupKind(audience), workspace: "CA", NOT: { name: { startsWith: "(archived)" } } }, orderBy: { name: "asc" }, select: { id: true } });
}

const SEED: Record<Audience, { name: string; subject: string; body: string[] }> = {
  investor: {
    name: "Reach out (brochure)",
    subject: "Introduction: RJL Capital Advisors",
    body: [
      "<div><p>Hi {{contact.firstName|there}} - {{openingLine|hope you are well.}}</p>",
      "<p>I wanted to introduce RJL Capital Advisors. We are a boutique capital placement firm arranging JV equity, preferred equity, co-GP equity and senior and mezzanine debt for real estate sponsors across the country.</p>",
      "<p>Attached is a short overview of placements we have completed. If the opportunities we see fit what you are looking for, I would welcome a quick call to go over your criteria, so that what we send you matches.</p>",
      "<p>Looking forward to connecting.</p></div>",
    ],
  },
  sponsor: {
    name: "Reach out to sponsors (brochure)",
    subject: "RJL Capital Advisors intro",
    body: [
      "<div><p>Hi {{contact.firstName|there}} - {{openingLine|hope you are well.}}</p>",
      "<p>I run RJL Capital Advisors. We place equity and debt for real estate sponsors, mostly $10MM to $100MM, with capital groups we work with every week. Attached is a short brochure of deals we have closed.</p>",
      "<p>If you have an acquisition or development coming up that needs equity, pref or a loan, send it over and I will tell you quickly whether we can place it and at what terms.</p>",
      "<p>Happy to jump on a quick call if easier.</p></div>",
    ],
  },
};

/** The reach-out email template for an audience, created once in the house style; Jonathan edits it under Templates like any other. */
export async function ensureOutreachTemplate(audience: Audience = "investor"): Promise<{ id: string; name: string }[]> {
  const kind = outreachTemplateKind(audience);
  const have = await prisma.emailTemplate.findMany({ where: { kind, workspace: "CA", NOT: { name: { startsWith: "(archived)" } } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  if (have.length) return have;
  const seed = SEED[audience];
  const t = await prisma.emailTemplate.create({ data: { name: seed.name, kind, workspace: "CA", subject: seed.subject, bodyHtml: seed.body.join("") }, select: { id: true, name: true } });
  return [t];
}

// ---------- replies ----------

/**
 * Replies to a reach out (Jonathan, Oct 29, 2026: Russell at Aceana wrote "not for us, please unsubscribe" and his token stayed
 * purple, a follow-up away). The readers that move a deal's rows on a reply (the LP ask scan, the mail sync) only look at deals in
 * active stages, so a reach out's replies went unread. This sweep reads them: for every quiet row (sent or followed up) it looks in
 * the email log for an inbound email from that firm, after the send, on the subject the reach-out email went out with. Anyone who
 * answers is off the follow-up list: a pass or an unsubscribe turns the row red (Pass), anything else green (Taking a look). Someone
 * who asks off our emails is marked unsubscribed on their contact and never written to again by the CRM.
 */
export const asksToUnsubscribe = (text: string) => /\bunsubscribe\b|\bremove (?:me|us) from\b|\btake (?:me|us) off\b|\bopt(?:ing|ed)? out\b|\bstop (?:sending|emailing)\b|\bdo not (?:email|contact)\b|\bno (?:more|further) (?:emails?|messages?|solicitations?)\b|\bnot interested in (?:receiving|any further)/i.test(text);
/**
 * A colleague asked off our emails by the person replying (Nov 12, 2026: an LP asked twice, "no need to copy" and then "please remove"
 * a colleague "from all emails from your office"; the CRM only ever read a request about the writer themselves, so the colleague kept
 * getting follow-ups). Returns the names (or emails) asked off; the caller unsubscribes the firm's contact they
 * name. "me" and "us" are the writer's own unsubscribe (asksToUnsubscribe), never a colleague.
 */
export function colleaguesAskedOff(text: string): string[] {
  const t = (text ?? "").replace(/\s+/g, " ");
  const who = String.raw`([A-Z][a-z'’-]+(?: [A-Z][a-z'’-]+)?|[\w.+-]+@[\w.-]+\.\w+)`;
  const patterns = [
    new RegExp(String.raw`\bremove ${who} from\b`, "g"),
    new RegExp(String.raw`\b(?:take|drop|leave) ${who} off\b`, "g"),
    new RegExp(String.raw`\bno need to (?:copy|cc|include|loop in|email) ${who}`, "g"),
    new RegExp(String.raw`\b(?:do not|don'?t|don’t|please stop|stop) (?:copy|copying|cc|cc'?ing|include|including|email|emailing) ${who}`, "gi"),
  ];
  const out = new Set<string>();
  for (const re of patterns) for (const m of t.matchAll(re)) {
    const name = m[1].trim();
    if (/^(?:me|us|our|my|all|the|this|these|him|her|them|everyone|anyone)$/i.test(name.split(" ")[0])) continue;
    out.add(name);
  }
  return [...out];
}

/** The firm's contacts a colleague-removal request names: by email, full name, or a first name only one person at the firm has. */
export function contactsNamed<T extends { id: string; firstName: string | null; lastName: string | null; email: string | null }>(names: string[], people: T[]): T[] {
  const hits = new Map<string, T>();
  for (const n of names) {
    const low = n.toLowerCase();
    const byEmail = people.filter((p) => p.email?.toLowerCase() === low);
    const byFull = people.filter((p) => `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim().toLowerCase() === low);
    const first = low.split(" ")[0];
    const byFirst = people.filter((p) => (p.firstName ?? "").toLowerCase() === first);
    // one person may sit on the firm twice (an old address): a first name shared only by duplicates of one full name still names them
    const oneName = new Set(byFirst.map((p) => `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim().toLowerCase())).size === 1;
    for (const p of byEmail.length ? byEmail : byFull.length ? byFull : oneName ? byFirst : []) hits.set(p.id, p);
  }
  return [...hits.values()];
}

const PASS_WORDS = /\bnot for us\b|\bnot (?:a )?(?:good |great |right )?fit\b|\bno(?:t a)? interest|\bwe(?:'ll| will) pass\b|\bpass on this\b|\bno thanks?\b|\bnot (?:something|what) we\b|\bdoesn'?t fit\b|\bdon'?t (?:do|invest in)\b|\bnot (?:currently )?(?:looking|investing|pursuing|taking on|raising|deploying)\b|\bdecline\b|\bdon'?t (?:currently |presently )?have (?:a|any) need\b|\bno (?:current|immediate|present) need\b/i;
const AUTO_SUBJECT = /^(?:\s*(?:re|fw|fwd|aw|wg)\s*:\s*)*(?:automatic reply|auto-?reply|autoreply|out of (?:the )?office|(?:read|not read|delivered|undeliverable|relayed|recall)\s*:)/i; // a read receipt or a delivery notice is not an answer either
const AUTO_BODY = /^\s*(?:thank you for your (?:e-?mail|message)[.!]?\s*)?(?:i am|i'm|i will be|i'll be) (?:currently )?(?:out of|away from) (?:the )?office/i;
// what sits in front of a subject on its way back: the reply and forward prefixes, and the tag the other firm's mail system puts on
// an outside email ("[EXTERNAL]", "EXT:", "*External*"), in any order and any number of times
const SUBJECT_PREFIX = /^\s*(?:re|fw|fwd|aw|wg|sv|antw)\s*(?:\[\d+\])?\s*:\s*/i;
const SUBJECT_TAG = /^\s*(?:\[[^\]]{1,40}\]|\((?:external|ext)\b[^)]{0,30}\)|\*+\s*(?:external|ext)\b[^*]{0,30}\*+|(?:external(?: e-?mail| sender| message)?|ext|caution|warning)\s*[:\-]+)\s*/i;
function normSubject(s: string): string {
  let t = s;
  for (let i = 0; i < 12; i++) {
    const cut = t.replace(SUBJECT_PREFIX, "").replace(SUBJECT_TAG, "").replace(/^[\s:|-]+/, ""); // "[EXTERNAL]:Subject" leaves a colon behind
    if (cut === t) break;
    t = cut;
  }
  return t.replace(/\s+/g, " ").trim().toLowerCase();
}
/**
 * Whether a subject answers the email that went out. "reply": the same subject once the prefixes and outside-email tags are off, or
 * our whole subject still sitting inside theirs (a tag in the middle or at the end). "labelled": words of their own in front of
 * "Re: <our subject>" ("No longer with the firm Re: ..."), which is a mailbox answering by itself, not the firm. Dec 21, 2026: a
 * sponsor's "RE: [EXTERNAL] <our subject>" was not read as a reply, the row stayed quiet, and the firm got a follow-up five days
 * after it had answered.
 */
export function subjectAnswers(sent: string, reply: string): "reply" | "labelled" | null {
  const a = normSubject(sent), b = normSubject(reply);
  if (!a || !b) return null;
  if (a === b) return "reply";
  if (a.length < 20) return null;
  const at = b.indexOf(a);
  if (at < 0) return null;
  return /(?:re|fw|fwd)\s*:\s*$/.test(b.slice(0, at)) ? "labelled" : "reply";
}
export const sameSubject = (sent: string, reply: string) => subjectAnswers(sent, reply) !== null;
/** What a reply says: an auto-reply (ignored), an unsubscribe, a pass, or an answer worth a conversation. */
export function readReply(subject: string | null | undefined, body: string | null | undefined): "auto" | "unsubscribe" | "pass" | "answer" {
  const text = (body ?? "").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim(); // Outlook writes don\u2019t with a curly apostrophe
  if (AUTO_SUBJECT.test(subject ?? "") || AUTO_BODY.test(text)) return "auto";
  if (asksToUnsubscribe(text)) return "unsubscribe";
  // what they wrote, not what they quoted or signed: the first few hundred characters are theirs
  if (PASS_WORDS.test(text.slice(0, 400))) return "pass";
  return "answer";
}
const GREETING = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^.!?]{0,40}[,:!.]?$/i;
const PLEASANTRY = /^(?:(?:many )?thanks?(?: you)?(?: so much| very much| a lot)? for (?:reaching out|your (?:e-?mail|note|message)|the (?:e-?mail|note|intro(?:duction)?))|(?:it was |it is )?(?:very |so )?(?:nice|great|good|a pleasure) to (?:e-)?meet you|(?:i )?hope (?:you(?: are|'re)|all is|this finds you)|i hope this (?:e-?mail|note) finds you)/i;
/** The first line they actually wrote, for a row's note: past the greeting and the pleasantries, before the signature. Up to 160 characters, cut at a word. */
export function firstLineWritten(body: string | null | undefined): string {
  const lines = (body ?? "").split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l.length > 1);
  // a polite opening that goes on to say something is the answer itself ("Thanks for reaching out, but we do not have a need": the note
  // on that row became the man's name from his signature, Dec 21, 2026)
  const line = lines.find((l) => !GREETING.test(l) && !(l.length < 80 && PLEASANTRY.test(l) && !/\b(?:but|however|unfortunately|although|though)\b/i.test(l))) ?? lines[0] ?? "";
  const cut = stripDashes(line).replace(/[.\s]+$/, "");
  return cut.length <= 160 ? cut : cut.slice(0, 160).replace(/\s+\S*$/, "");
}
const DAY_MS = 86_400_000;

/**
 * Read the replies to every recent reach out (or one, or a few of its rows), move the rows, mark unsubscribes. Quiet rows only, and
 * three queries a reach out however many rows it has (it was one query a firm, on every follow-up the pump sent).
 */
export async function syncOutreachReplies(dealId?: string, opts: { rowIds?: string[]; days?: number } = {}): Promise<{ moved: number; unsubscribed: number }> {
  const deals = await prisma.deal.findMany({ where: { stage: OUTREACH_STAGE, ...(dealId ? { id: dealId } : { updatedAt: { gte: new Date(Date.now() - (opts.days ?? 120) * DAY_MS) } }) }, select: { id: true } });
  let moved = 0, unsubscribed = 0;
  for (const d of deals) {
    const rows = await prisma.dealInvestor.findMany({ where: { dealId: d.id, status: { in: AWAITING_RESPONSE }, ...(opts.rowIds ? { id: { in: opts.rowIds } } : {}) }, select: { id: true, contactId: true, status: true, note: true, contact: { select: { companyId: true } } } });
    if (!rows.length) continue;
    const sends = await prisma.dealLaunch.findMany({ where: { dealId: d.id, kind: "SEND", status: { in: ["SENT", "BOUNCED"] }, rowId: { in: rows.map((r) => r.id) }, sentAt: { not: null } }, select: { rowId: true, subject: true, sentAt: true }, orderBy: { sentAt: "asc" } });
    if (!sends.length) continue;
    const companyIds = [...new Set(rows.map((r) => r.contact.companyId).filter((x): x is string => Boolean(x)))];
    const inbound: { id: string; subject: string | null; body: string | null; contactId: string | null; companyId: string | null; occurredAt: Date; dealId: string | null }[] = [];
    for (let i = 0; i < companyIds.length; i += 500) inbound.push(...(await prisma.activity.findMany({ where: { type: "EMAIL", direction: "INBOUND", companyId: { in: companyIds.slice(i, i + 500) }, occurredAt: { gte: sends[0].sentAt! } }, orderBy: { occurredAt: "asc" }, select: { id: true, subject: true, body: true, contactId: true, companyId: true, occurredAt: true, dealId: true } })));
    if (!inbound.length) continue;
    for (const r of rows) {
      const mine = sends.filter((s) => s.rowId === r.id);
      if (!mine.length || !r.contact.companyId) continue;
      const reply = inbound.find((a) => a.companyId === r.contact.companyId && a.occurredAt >= mine[0].sentAt! && mine.some((s) => subjectAnswers(s.subject, a.subject ?? "") === "reply") && readReply(a.subject, a.body) !== "auto");
      if (!reply) continue;
      const kind = readReply(reply.subject, reply.body);
      const status = kind === "unsubscribe" || kind === "pass" ? 8 : 4;
      const when = reply.occurredAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
      const said = firstLineWritten(reply.body);
      const note = kind === "unsubscribe" ? `Asked to unsubscribe${said ? `: ${said}` : ""} (${when})` : said ? `${said} (${when})` : null;
      await prisma.dealInvestor.update({ where: { id: r.id }, data: { status, updatedAt: reply.occurredAt, ...(note ? { note: mergeNote(r.note, note), noteDate: reply.occurredAt } : {}) } });
      if (!reply.dealId) await prisma.activity.update({ where: { id: reply.id }, data: { dealId: d.id } }).catch(() => null);
      if (kind === "unsubscribe" && reply.contactId) {
        await prisma.contact.update({ where: { id: reply.contactId }, data: { unsubscribed: true } }).catch(() => null);
        await prisma.activity.create({ data: { type: "NOTE", contactId: reply.contactId, companyId: r.contact.companyId, dealId: d.id, body: `Unsubscribed: they asked off our emails in their reply to the reach out (${when}). The CRM will not write to them again.` } }).catch(() => null);
        unsubscribed++;
      }
      // a colleague asked off ("please don't copy Dana"): that person is never written to again either
      const askedOff = kind === "auto" ? [] : colleaguesAskedOff(reply.body ?? "");
      if (askedOff.length && r.contact.companyId) {
        const firm = await prisma.contact.findMany({ where: { companyId: r.contact.companyId, unsubscribed: false, ...(reply.contactId ? { NOT: { id: reply.contactId } } : {}) }, select: { id: true, firstName: true, lastName: true, email: true } });
        for (const p of contactsNamed(askedOff, firm)) {
          await prisma.contact.update({ where: { id: p.id }, data: { unsubscribed: true } }).catch(() => null);
          await prisma.activity.create({ data: { type: "NOTE", contactId: p.id, companyId: r.contact.companyId, dealId: d.id, body: `Unsubscribed: a colleague asked that ${[p.firstName, p.lastName].filter(Boolean).join(" ") || p.email} be taken off our emails (${when}). The CRM will not write to them again.` } }).catch(() => null);
          unsubscribed++;
        }
      }
      moved++;
    }
  }
  return { moved, unsubscribed };
}

/**
 * When each firm last got a reach-out email, any audience (Jonathan, Oct 29, 2026: "so I know I'm not duplicating"). Shown in red
 * beside the checkbox on Investor search and Sponsor search while a reach out is being picked.
 */
export async function lastReachOutByCompany(): Promise<Map<string, Date>> {
  const outreachIds = (await prisma.deal.findMany({ where: { stage: OUTREACH_STAGE }, select: { id: true } })).map((d) => d.id);
  if (!outreachIds.length) return new Map();
  const sends = await prisma.dealLaunch.findMany({ where: { dealId: { in: outreachIds }, kind: "SEND", status: { in: ["SENT", "BOUNCED"] }, sentAt: { not: null } }, select: { rowId: true, sentAt: true } });
  if (!sends.length) return new Map();
  const rows = await prisma.dealInvestor.findMany({ where: { id: { in: [...new Set(sends.map((s) => s.rowId))] } }, select: { id: true, contact: { select: { companyId: true } } } });
  const firmOf = new Map(rows.map((r) => [r.id, r.contact.companyId]));
  const out = new Map<string, Date>();
  for (const s of sends) {
    const cid = firmOf.get(s.rowId);
    if (!cid) continue;
    const have = out.get(cid);
    if (!have || have < s.sentAt!) out.set(cid, s.sentAt!);
  }
  return out;
}
