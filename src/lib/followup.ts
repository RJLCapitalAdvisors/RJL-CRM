import { outlookSent } from "@/lib/format";
import { prisma } from "@/lib/db";
import { CA_TEAM } from "@/lib/access";
import { houseSubjectMatches, subjectMatchesDeal } from "@/lib/deal-match";
import { graph, copyAttachment, createDraft, createReplyAllDraft, getMessage, graphConfigured, listAttachments, outlookDesktopLink, recentSent, sentMessagesTo, sentMessagesToDomain, updateDraftBody, type GraphMessage } from "@/lib/graph";
import { domainOf } from "@/lib/domains";
import { investorLabel } from "@/lib/tracker";
import { subjectLine } from "@/lib/deal-copy";

/**
 * "Handle": build the follow-up in the sender's own Outlook mailbox as a reply-all to the deal
 * email that went to this LP, with the original attachments re-attached, "Hi Name - please confirm
 * receipt." in Calibri 11 and the sender's signature. The draft opens in Outlook; the LP only moves
 * to Followed Up once Outlook shows the draft was actually sent (see syncFollowUpDrafts).
 */

const FONT = "font-family:Calibri,Arial,sans-serif;font-size:11pt;";
const QUOTE_MARKERS = [/<div[^>]+id=["']appendonsend["']/i, /<div[^>]+id=["']divRplyFwdMsg["']/i, /<hr[^>]*>/i, /<b>From:<\/b>/i, /-----Original Message-----/i, /<blockquote/i];

function stripQuoted(html: string) {
  let cut = html.length;
  for (const re of QUOTE_MARKERS) {
    const m = html.match(re);
    if (m && m.index !== undefined && m.index < cut) cut = m.index;
  }
  return html.slice(0, cut);
}

/** Best-effort: the signature block at the bottom of one of the user's recent sent emails. */
export function deriveSignature(html: string, displayName: string): string | null {
  const own = stripQuoted(html);
  const text = own.replace(/<[^>]+>/g, " ");
  if (!text.includes(displayName)) return null;
  const idx = own.lastIndexOf(displayName);
  if (idx < 0) return null;
  const openers = [own.lastIndexOf("<div", idx), own.lastIndexOf("<p", idx), own.lastIndexOf("<table", idx)];
  const start = Math.max(...openers);
  if (start < 0) return null;
  const sig = own.slice(start).trim();
  return sig.length > 20 && sig.length < 20000 ? sig : null;
}

/**
 * A signature as Outlook or Word wrote it (Aviel's, Oct 22, 2026): paragraphs with the Word "Normal" style, which read with
 * a blank line between every line once the CRM sends them. Tidied here, at render: every paragraph and div in the block gets
 * margin 0 and a normal line height, the Word-only markup (mso-* declarations, <o:p>, the MsoNormal class, the bookmark
 * anchor) goes, and a trailing non-breaking space on a line goes with it.
 */
export function tidySignature(html: string): string {
  if (!html) return html;
  let s = html
    .replace(/<o:p>[\s\S]*?<\/o:p>/gi, "")
    .replace(/<a\s+name="[^"]*"\s*>|<\/a>(?=\s*<\/?(?:b|span)\b)/gi, (m) => (m.startsWith("<a") ? "" : m)) // the bookmark anchor's open tag; its close tag stays matched below
    .replace(/<a name="_MailAutoSig">([\s\S]*?)<\/a>/gi, "$1")
    .replace(/\sclass="Mso[^"]*"/gi, "")
    .replace(/(&nbsp;| )+(?=\s*(?:<\/span>|<\/b>|<\/p>|<\/div>))/gi, "");
  // every block in the signature sits tight: margin 0, no Word pagination hints
  s = s.replace(/<(p|div)(\s[^>]*)?>/gi, (_m, tag: string, attrs = "") => {
    const sm = (attrs as string).match(/\sstyle="([^"]*)"/i);
    const own = sm ? sm[1].replace(/\s*\n\s*/g, " ").split(";").map((d) => d.trim()).filter((d) => d && !/^(margin|mso-|line-height|text-indent)/i.test(d)).join(";") : "";
    const style = `margin:0;line-height:normal;${own ? own + ";" : ""}`;
    const rest = sm ? (attrs as string).replace(sm[0], "") : (attrs as string);
    return `<${tag}${rest} style="${style}">`;
  });
  return s.replace(/\s*\n\s*/g, " ").replace(/mso-[a-z-]+\s*:\s*(?:&quot;|[^;"])*;?/gi, "");
}

export async function signatureFor(mailbox: string): Promise<string> {
  return tidySignature(await signatureRaw(mailbox));
}

/**
 * The same tidy, at send time, on a whole email: only the Word-style paragraphs (class Mso...) are touched, which in an
 * email the CRM wrote can only be a signature pasted into it earlier (Oct 22, 2026: Aviel's deal went out from a Send page
 * draft saved before the signature fix, with the old spaced signature inside it).
 */
export function tidyWordBlocks(html: string): string {
  if (!html || !/class="Mso|<o:p>|mso-/i.test(html)) return html;
  const out = html
    .replace(/<o:p>[\s\S]*?<\/o:p>/gi, "")
    .replace(/<a name="_MailAutoSig">([\s\S]*?)<\/a>/gi, "$1")
    .replace(/<(p|div)(\s[^>]*class="Mso[^"]*"[^>]*)>/gi, (_m, tag: string, attrs: string) => {
      const sm = attrs.match(/\sstyle="([^"]*)"/i);
      const own = sm ? sm[1].replace(/\s*\n\s*/g, " ").split(";").map((d) => d.trim()).filter((d) => d && !/^(margin|mso-|line-height|text-indent)/i.test(d)).join(";") : "";
      const rest = (sm ? attrs.replace(sm[0], "") : attrs).replace(/\sclass="Mso[^"]*"/i, "");
      return `<${tag}${rest} style="margin:0;line-height:normal;${own ? own + ";" : ""}">`;
    })
    .replace(/(&nbsp;| )+(?=\s*(?:<\/span>|<\/b>|<\/p>|<\/div>))/gi, "");
  return out.replace(/mso-[a-z-]+\s*:\s*(?:&quot;|[^;"])*;?/gi, "");
}

async function signatureRaw(mailbox: string): Promise<string> {
  const user = await prisma.user.findFirst({ where: { email: mailbox } });
  if (user?.signatureHtml) return user.signatureHtml;
  const name = user?.name ?? mailbox;
  try {
    for (const m of await recentSent(mailbox, 8)) {
      const sig = m.body?.content ? deriveSignature(m.body.content, name) : null;
      if (sig) {
        if (user) await prisma.user.update({ where: { id: user.id }, data: { signatureHtml: sig } });
        return sig;
      }
    }
  } catch {
    /* fall through to plain signature */
  }
  return `<div style="${FONT}">${name}<br>RJL Capital Advisors</div>`;
}

function insertAtTop(bodyHtml: string, block: string) {
  const m = bodyHtml.match(/<body[^>]*>/i);
  if (m && m.index !== undefined) {
    const at = m.index + m[0].length;
    return bodyHtml.slice(0, at) + block + bodyHtml.slice(at);
  }
  return block + bodyHtml;
}

export type ReplyTo = { messageId: string; greeting: string; attachments: boolean };
export type FollowUpResult = { ok: true; webLink: string; outlookLink: string | null; messageId: string | null; mode: "replyAll" | "new"; attachments: number; replyTo?: ReplyTo } | { ok: false; reason: string };

export async function createFollowUpDraft(rowId: string, mailbox: string): Promise<FollowUpResult> {
  if (!graphConfigured()) return { ok: false, reason: "Microsoft 365 is not connected" };
  const row = await prisma.dealInvestor.findUnique({ where: { id: rowId }, include: { contact: { include: { company: true } }, deal: true } });
  if (!row) return { ok: false, reason: "row not found" };
  // the row's person cannot be written to (no email, unsubscribed, left the firm): a colleague with an email stands in
  // for the row, which moves to them (Sep 17: Lokre's row sat on an unsubscribed contact while two colleagues had emails)
  const blocked = !row.contact.email || row.contact.unsubscribed || Boolean(row.contact.departedAt);
  if (blocked && row.contact.companyId) {
    const alt = await prisma.contact.findFirst({ where: { companyId: row.contact.companyId, id: { not: row.contact.id }, email: { not: null }, unsubscribed: false, departedAt: null }, orderBy: { lastActivityAt: { sort: "desc", nulls: "last" } }, include: { company: true } });
    if (alt) {
      await prisma.dealInvestor.update({ where: { id: rowId }, data: { contactId: alt.id } });
      await prisma.activity.create({ data: { type: "NOTE", body: `Follow-up goes to ${investorLabel(alt)} instead of ${investorLabel(row.contact)} (${!row.contact.email ? "no email on file" : row.contact.unsubscribed ? "unsubscribed" : "left the firm"}).`, dealId: row.dealId, contactId: alt.id, companyId: alt.companyId } }).catch(() => null);
      row.contact = alt;
    }
  }
  const email = row.contact.email && !row.contact.unsubscribed && !row.contact.departedAt ? row.contact.email : null;
  if (!email) {
    const firm = row.contact.company?.name ?? investorLabel(row.contact);
    return { ok: false, reason: row.contact.unsubscribed ? `${investorLabel(row.contact)} unsubscribed and nobody else at ${firm} has an email on file. Add a contact on the company page.` : `Nobody at ${firm} has an email on file. Add a contact on the company page.` };
  }

  // an unsent draft from an earlier click: reopen it instead of making another
  if (row.followUpDraftId && row.followUpMailbox) {
    try {
      const d = await getMessage(row.followUpMailbox, row.followUpDraftId, "id,isDraft,webLink,internetMessageId");
      if (d.isDraft && d.webLink) {
        const firstN = row.contact.firstName?.trim();
        const sentBefore = await sentMessagesTo(row.followUpMailbox, email, 15).catch(() => [] as GraphMessage[]);
        const orig = sentBefore.find((m) => subjectMatchesDeal(m.subject, row.deal) || houseSubjectMatches(m.subject, row.deal));
        const o = orig ? await getMessage(row.followUpMailbox, orig.id, "id,internetMessageId").catch(() => null) : null;
        return { ok: true, webLink: d.webLink, outlookLink: await outlookDesktopLink(row.followUpMailbox, d.id), messageId: d.internetMessageId ?? null, mode: "replyAll", attachments: 0, replyTo: o?.internetMessageId ? { messageId: o.internetMessageId, greeting: `Hi${firstN ? ` ${firstN}` : ""} - please confirm receipt.`, attachments: Boolean(orig?.hasAttachments) } : undefined };
      }
    } catch {
      /* draft gone; make a new one */
    }
  }

  const first = row.contact.firstName?.trim();
  const greeting = `<div style="${FONT}"><p style="margin:0 0 12pt 0;${FONT}">Hi${first ? ` ${first}` : ""} - please confirm receipt.</p>${await signatureFor(mailbox)}<br></div>`;

  // The deal email that actually went to this firm. Look at mail to this person first, then to anyone at the
  // firm's domain (the report may list a colleague of the person we really wrote to), matching on the deal name.
  // about this deal: its name (whole words) or its house-style subject (opportunity + city + ask). Never another deal's thread.
  const aboutDeal = (m: GraphMessage) => subjectMatchesDeal(m.subject, row.deal) || houseSubjectMatches(m.subject, row.deal);
  const toPerson = await sentMessagesTo(mailbox, email, 15);
  const dom = row.contact.company?.domain ?? domainOf(email);
  const toFirm = dom ? await sentMessagesToDomain(mailbox, dom, 25) : [];
  // the deal email itself: to this person, else to anyone at the firm. No deal thread means a fresh email, not someone else's thread.
  const original = toPerson.find(aboutDeal) ?? toFirm.find(aboutDeal);
  if (!original) {
    // a teammate may have sent this LP the deal: reply from their copy, in my mailbox
    const users = (await prisma.user.findMany({ where: { active: true, ...CA_TEAM, email: { not: null } }, select: { email: true } }).catch(() => [] as { email: string | null }[])).filter((u) => u.email!.toLowerCase() !== mailbox.toLowerCase());
    for (const u of users) {
      const theirs = await sentMessagesTo(u.email!, email, 15).catch(() => [] as GraphMessage[]);
      const hit = theirs.find(aboutDeal);
      if (hit) {
        const full = await getMessage(u.email!, hit.id, "id,internetMessageId").catch(() => null);
        if (full?.internetMessageId) {
          const r = await replyViaTeammateCopy(mailbox, full.internetMessageId);
          if (r?.ok) {
            await prisma.dealInvestor.update({ where: { id: rowId }, data: { followUpDraftId: null, updatedAt: row.updatedAt } });
            return r;
          }
        }
      }
    }
  }

  let draft;
  let attachments = 0;
  if (original) {
    draft = await createReplyAllDraft(mailbox, original.id);
    await updateDraftBody(mailbox, draft.id, insertAtTop(draft.body?.content ?? "", greeting));
    if (original.hasAttachments) {
      for (const att of await listAttachments(mailbox, original.id)) {
        if (att.isInline) continue;
        if (await copyAttachment(mailbox, original.id, att, draft.id)) attachments++;
      }
    }
  } else {
    draft = await createDraft(mailbox, { subject: `RE: ${subjectLine(row.deal as unknown as Record<string, unknown>)}`, toRecipients: [email], bodyHtml: `<html><body>${greeting}</body></html>` });
  }
  const fresh = await getMessage(mailbox, draft.id, "id,webLink,internetMessageId");
  // keep updatedAt as it was: the LP has not been followed up with until the draft is actually sent
  await prisma.dealInvestor.update({ where: { id: rowId }, data: { followUpDraftId: draft.id, followUpDraftAt: new Date(), followUpMailbox: mailbox, updatedAt: row.updatedAt } });
  let replyTo: ReplyTo | undefined;
  if (original) {
    const o = await getMessage(mailbox, original.id, "id,internetMessageId").catch(() => null);
    if (o?.internetMessageId) replyTo = { messageId: o.internetMessageId, greeting: `Hi${first ? ` ${first}` : ""} - please confirm receipt.`, attachments: Boolean(original.hasAttachments) };
  }
  return { ok: true, webLink: fresh.webLink ?? draft.webLink ?? "", outlookLink: await outlookDesktopLink(mailbox, draft.id), messageId: fresh.internetMessageId ?? null, mode: original ? "replyAll" : "new", attachments, replyTo };
}

/**
 * Rows with an open follow-up draft: ask Outlook whether it has been sent. Sent -> status 3 (Followed Up),
 * timer restarts. Deleted draft -> forget it so Handle makes a new one.
 */
export async function syncFollowUpDrafts(): Promise<number> {
  if (!graphConfigured()) return 0;
  import("@/lib/engagement").then((m) => m.syncEngagementDrafts().catch(() => 0)).catch(() => 0);
  import("@/lib/send-deal").then((m) => m.syncSendDrafts().catch(() => 0)).catch(() => 0);
  const rows = await prisma.dealInvestor.findMany({ where: { followUpDraftId: { not: null } }, select: { id: true, status: true, followUpDraftId: true, followUpDraftAt: true, followUpMailbox: true, contactId: true, dealId: true, contact: { select: { email: true } } } });
  let sent = 0;
  await Promise.all(
    rows.map(async (r) => {
      try {
        const m = await getMessage(r.followUpMailbox!, r.followUpDraftId!, "id,isDraft,sentDateTime,subject");
        if (m.isDraft) {
          // replied from Outlook directly (local reply-all): any outbound email to this LP since the click counts
          const since = r.followUpDraftAt;
          let sentAt: Date | null = since ? (await prisma.activity.findFirst({ where: { contactId: r.contactId, type: "EMAIL", direction: "OUTBOUND", occurredAt: { gt: since } }, orderBy: { occurredAt: "desc" }, select: { occurredAt: true } }))?.occurredAt ?? null : null;
          // the email log may not have caught up yet: ask Sent Items itself for anything to this person since the click
          if (!sentAt && since && r.contact.email) {
            const sent = await sentMessagesTo(r.followUpMailbox!, r.contact.email, 5).catch(() => [] as { sentDateTime?: string }[]);
            const hit = sent.find((x) => x.sentDateTime && new Date(x.sentDateTime) > since);
            if (hit?.sentDateTime) sentAt = new Date(hit.sentDateTime);
          }
          if (!sentAt) return;
          await prisma.dealInvestor.update({ where: { id: r.id }, data: { status: Math.max(r.status, 3), followUpDismissedAt: null, followUpDraftId: null, followUpDraftAt: null, followUpMailbox: null, updatedAt: sentAt } });
          await graph(`/users/${encodeURIComponent(r.followUpMailbox!)}/messages/${encodeURIComponent(r.followUpDraftId!)}`, { method: "DELETE" }).catch(() => {}); // the unused server draft
          sent++;
          return;
        }
        await prisma.dealInvestor.update({ where: { id: r.id }, data: { status: Math.max(r.status, 3), followUpDismissedAt: null, followUpDraftId: null, followUpDraftAt: null, followUpMailbox: null, updatedAt: m.sentDateTime ? new Date(m.sentDateTime) : new Date() } });
        const { logActivity } = await import("@/lib/activity");
        await logActivity({ type: "EMAIL", direction: "OUTBOUND", subject: m.subject ?? "Follow-up", body: "Follow-up sent from Outlook (Handle)", contactId: r.contactId, dealId: r.dealId, occurredAt: m.sentDateTime ? new Date(m.sentDateTime) : new Date() });
        sent++;
      } catch (e) {
        if (String(e).includes("404")) await prisma.dealInvestor.update({ where: { id: r.id }, data: { followUpDraftId: null, followUpDraftAt: null, followUpMailbox: null } });
      }
    }),
  );
  return sent;
}

/** Reply-all draft on the latest message of a thread (found by Internet Message-ID), body = just the signature. */
export async function createThreadReplyDraft(mailbox: string, internetMessageId: string, greeting?: string): Promise<FollowUpResult> {
  if (!graphConfigured()) return { ok: false, reason: "Microsoft 365 is not connected" };
  const found = await graph<{ value: (GraphMessage & { isDraft?: boolean })[] }>(`/users/${encodeURIComponent(mailbox)}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`)}&$select=id,subject,isDraft`);
  // a discarded reply draft (often left in Deleted Items) cannot be replied to; only a real sent or received message will do
  const msg = found.value.find((m) => !m.isDraft);
  if (!msg) return { ok: false, reason: found.value.length ? "That message is only a draft here." : "That email is not in your mailbox (it may be in a teammate's)." };
  let draft: GraphMessage;
  try {
    draft = await createReplyAllDraft(mailbox, msg.id);
  } catch (e) {
    return { ok: false, reason: `Outlook would not build a reply on that message: ${String(e instanceof Error ? e.message : e).slice(0, 120)}` };
  }
  const sig = await signatureFor(mailbox);
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  await updateDraftBody(mailbox, draft.id, insertAtTop(draft.body?.content ?? "", `<div style="${FONT}"><p style="margin:0 0 12pt 0;${FONT}">${greeting ? esc(greeting) : "<br>"}</p>${sig}<br></div>`));
  const fresh = await getMessage(mailbox, draft.id, "id,webLink,internetMessageId");
  return { ok: true, webLink: fresh.webLink ?? "", outlookLink: await outlookDesktopLink(mailbox, draft.id), messageId: fresh.internetMessageId ?? null, mode: "replyAll", attachments: 0, replyTo: { messageId: internetMessageId, greeting: greeting ?? "", attachments: false } };
}

/**
 * Fallback when the thread we recorded is not in this mailbox (it was in a teammate's or in deals@):
 * reply-all to the latest email in MY mailbox with that person (preferring one that mentions the deal),
 * else start a fresh email to them with the deal in the subject. Body is blank with my signature.
 */
export async function replyToLatestWith(mailbox: string, email: string, subjectHint: string, dealWords: string[] = []): Promise<FollowUpResult> {
  if (!graphConfigured()) return { ok: false, reason: "Microsoft 365 is not connected" };
  const sent = await sentMessagesTo(mailbox, email, 15).catch(() => [] as GraphMessage[]);
  // only a thread about the matter at hand (deal words or the parties' names); a different deal's thread is never a fallback
  const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const about = (m: GraphMessage) => dealWords.some((w) => w.length > 3 && new RegExp(`\\b${escapeRe(w)}\\b`, "i").test(m.subject ?? ""));
  const original = dealWords.length ? sent.find(about) : undefined;
  const sig = await signatureFor(mailbox);
  const blank = `<div style="${FONT}"><p style="margin:0 0 12pt 0;${FONT}"><br></p>${sig}<br></div>`;
  let draft: GraphMessage;
  let mode: "replyAll" | "new" = "new";
  let replyTo: ReplyTo | undefined;
  if (original) {
    draft = await createReplyAllDraft(mailbox, original.id);
    await updateDraftBody(mailbox, draft.id, insertAtTop(draft.body?.content ?? "", blank));
    mode = "replyAll";
    const o = await getMessage(mailbox, original.id, "id,internetMessageId").catch(() => null);
    if (o?.internetMessageId) replyTo = { messageId: o.internetMessageId, greeting: "", attachments: false };
  } else {
    draft = await createDraft(mailbox, { subject: subjectHint, toRecipients: [email], bodyHtml: `<html><body>${blank}</body></html>` });
  }
  const fresh = await getMessage(mailbox, draft.id, "id,webLink,internetMessageId");
  return { ok: true, webLink: fresh.webLink ?? "", outlookLink: await outlookDesktopLink(mailbox, draft.id), messageId: fresh.internetMessageId ?? null, mode, attachments: 0, replyTo };
}

/**
 * The exact thread is not in my mailbox but a teammate (or deals@) has it: build the reply-all in MY mailbox from
 * their copy. Everyone on the original stays on the To line (minus me), the original is quoted underneath.
 */
export async function replyViaTeammateCopy(mailbox: string, internetMessageId: string): Promise<FollowUpResult | null> {
  if (!graphConfigured()) return null;
  const users = await prisma.user.findMany({ where: { active: true, ...CA_TEAM, email: { not: null } }, select: { email: true } });
  const boxes = [...users.map((u) => u.email!), process.env.DEALS_MAILBOX ?? "deals@rjlcapadvisors.com"].filter((b) => b.toLowerCase() !== mailbox.toLowerCase());
  for (const box of boxes) {
    let found: { value: (GraphMessage & { body?: { content: string } })[] };
    try {
      found = await graph(`/users/${encodeURIComponent(box)}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`)}&$select=id,subject,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,body`);
    } catch {
      continue;
    }
    const m = found.value?.[0];
    if (!m) continue;
    const me = mailbox.toLowerCase();
    const people = [m.from?.emailAddress, ...(m.toRecipients ?? []).map((r) => r.emailAddress), ...(m.ccRecipients ?? []).map((r) => r.emailAddress)].filter((p): p is { address: string; name?: string } => Boolean(p?.address));
    const to = [...new Set(people.map((p) => p.address.toLowerCase()).filter((a) => a !== me))];
    if (!to.length) continue;
    const subject = /^\s*re:/i.test(m.subject ?? "") ? m.subject! : `RE: ${m.subject ?? ""}`;
    const when = outlookSent(new Date(m.sentDateTime ?? m.receivedDateTime ?? Date.now())); // as Outlook writes it: "Thursday, December 17, 2026 4:08 PM"
    const header = `<div style="border-top:1px solid #E1E1E1;padding-top:6pt;margin-top:12pt;${FONT}"><b>From:</b> ${m.from?.emailAddress.name ?? ""} &lt;${m.from?.emailAddress.address ?? ""}&gt;<br><b>Sent:</b> ${when}<br><b>To:</b> ${(m.toRecipients ?? []).map((r) => r.emailAddress.address).join("; ")}<br>${(m.ccRecipients ?? []).length ? `<b>Cc:</b> ${(m.ccRecipients ?? []).map((r) => r.emailAddress.address).join("; ")}<br>` : ""}<b>Subject:</b> ${m.subject ?? ""}</div>`;
    const original = (m.body?.content ?? "").replace(/^[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "");
    const html = `<html><body><div style="${FONT}"><p style="margin:0 0 12pt 0;${FONT}"><br></p>${await signatureFor(mailbox)}<br></div>${header}${original}</body></html>`;
    const draft = await createDraft(mailbox, { subject, toRecipients: to, bodyHtml: html });
    const fresh = await getMessage(mailbox, draft.id, "id,webLink,internetMessageId");
    return { ok: true, webLink: fresh.webLink ?? "", outlookLink: await outlookDesktopLink(mailbox, draft.id), messageId: fresh.internetMessageId ?? null, mode: "replyAll", attachments: 0 };
  }
  return null;
}
