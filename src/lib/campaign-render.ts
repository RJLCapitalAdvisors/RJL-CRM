import { renderTemplate, toHtml, toText, UNSUBSCRIBE_FOOTER, type MergeContext } from "@/lib/merge";
import { FONT, outlookHtml } from "@/lib/email-html";
import { unsubscribeUrl } from "@/lib/tokens";
import { absoluteUrls, isDesigned, stripDesign } from "@/lib/blast-design";

type CampaignLike = { mode: string; subject: string; bodyHtml: string; fromName: string | null; replyTo: string | null; deal: Record<string, unknown> | null };
type RecipientLike = {
  contactId: string;
  openingLine: string | null;
  bodyOverride: string | null;
  contact: { firstName: string | null; lastName: string | null; email: string | null; company: { name: string } | null };
};

export function senderName(campaign: { fromName: string | null }) {
  return campaign.fromName ?? (process.env.MAIL_FROM ?? "RJL Capital Advisors").replace(/<.*$/, "").trim();
}

/**
 * Subject, HTML, and plain text for one recipient of a campaign. An email made in the blast designer (blast-design.ts) goes out
 * exactly as designed: the Calibri restyling that makes a deal email read like Outlook is not applied to it, its design comment
 * is taken off, and addresses that start at the site are made whole (`keepRelative` leaves them for a preview inside the CRM).
 */
export function renderForRecipient(campaign: CampaignLike, r: RecipientLike, opts?: { keepRelative?: boolean }) {
  const ctx: MergeContext = {
    contact: r.contact,
    company: r.contact.company,
    deal: campaign.deal,
    sender: { name: senderName(campaign) },
    unsubscribeUrl: unsubscribeUrl(r.contactId),
    openingLine: r.openingLine,
  };
  const designed = isDesigned(r.bodyOverride ?? campaign.bodyHtml);
  let body = designed ? stripDesign(r.bodyOverride ?? campaign.bodyHtml) : r.bodyOverride ?? campaign.bodyHtml;
  if (campaign.mode === "BLAST" && !body.includes("{{unsubscribeUrl}}")) body += `\n${UNSUBSCRIBE_FOOTER}`;
  const subject = renderTemplate(campaign.subject, ctx);
  const merged = renderTemplate(body, ctx);
  const html = designed ? (opts?.keepRelative ? merged : absoluteUrls(merged, process.env.APP_URL ?? "http://localhost:3000")) : `<div style="${FONT}">${outlookHtml(toHtml(merged))}</div>`;
  const text = toText(renderTemplate(body, ctx));
  return { subject, html, text };
}

/** mailto: link that opens the recipient's email pre-filled in the default mail client (Outlook). */
export function mailtoLink(to: string, subject: string, text: string) {
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}
