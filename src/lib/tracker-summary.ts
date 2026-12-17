import { claude } from "@/lib/claude";
import { isoDay } from "@/lib/format";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { stripDashes } from "@/lib/style";
import { investorLabel, owedNothing, statusOf } from "@/lib/tracker";
import { loadReportRules } from "@/lib/report-rules";

/**
 * "Notable Feedback Themes" and "Items Needed from Sponsor" for a progress report, written from the
 * investor notes the same way the Google Docs versions were: short, factual, each theme naming the
 * firm(s) behind it in parentheses, each item naming who asked for it.
 */
const Out = z.object({
  themes: z.array(z.string()).describe('Notable feedback themes, at most 4, each under 15 words, ending with the firm name(s) in parentheses, e.g. "Deal size flagged as too small by more than one group (Slate, Prospect Ridge)". Group similar objections into one theme. Empty if there is no substantive feedback yet.'),
  items: z.array(z.string()).describe('Items the sponsor still owes, each under 14 words, e.g. "Argus model in Argus 14.0 format (Corebridge, MLG Capital)". Taken ONLY from the Outstanding requests list; never from the notes, which may mention requests already fulfilled. List every outstanding request, grouping the same ask from several firms into one item with the firms in parentheses; when a firm sent a numbered list of questions, each question is its own item. Empty when the list is empty.'),
});

const SYSTEM = `You maintain investor progress reports for RJL Capital Advisors, a real estate capital advisory firm. You are given the investor rows of one report (firm, status, note). Write the "Notable Feedback Themes" and "Items Needed from Sponsor" sections exactly in the house style: plain, factual, analyst tone, no marketing language, no speculation beyond what the notes say. Themes summarize why groups passed or hesitated and what interested groups are focused on; each ends with the firm(s) in parentheses. Items are concrete deliverables the sponsor still owes (models, rent rolls, calls to schedule, answers to questions), each with the requesting firm(s) in parentheses, and they come only from the Outstanding requests list: a request that appears in a note but not in that list has been dealt with and must not be listed. Every outstanding request is listed, one per line. A group whose status is Not A Fit, Pass or Term Sheet Issued is owed nothing: none of its requests appear in Items Needed; a theme may still cite a passed group for why it passed, and a term sheet group for what it is focused on. When the message carries sections written by hand, keep that wording as the base and change only what the notes and requests require. Skip rows with no note. Do not restate statuses. Be terse: fragments, not full sentences; one clause per theme; never explain or editorialize. Match this register exactly: "Occupancy and asset vintage flagged as a concern (Hamilton Lane)", "Argus model requested by multiple groups (Corebridge, MLG Capital)", "Return underwriting fell short of minimum thresholds for one group (Blue Vista)". Use the firm names as given.`;

export async function generateTrackerSummary(dealId: string, opts: { force?: boolean } = {}): Promise<{ themes: string[]; items: string[] } | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, include: { investors: { include: { contact: { include: { company: true } } } } } });
  if (!deal) return null;
  const norm0 = (x: string | null | undefined) => (x ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const sponsorNames = [deal.sponsorName, deal.sponsorCompanyId ? (await prisma.company.findUnique({ where: { id: deal.sponsorCompanyId }, select: { name: true } }))?.name : null].map(norm0).filter((x) => x.length >= 3);
  const isSponsor = (party: string | null | undefined) => { const q = norm0(party); return q.length >= 3 && sponsorNames.some((n) => n === q || n.includes(q) || q.includes(n)); };
  // the sponsor's own people are never investor rows or askers on their own report (Pearl Capital, Sep 23, 2026)
  const rows = deal.investors.filter((r) => r.note?.trim() && !isSponsor(r.contact.company?.name) && r.contact.companyId !== deal.sponsorCompanyId).map((r) => `- ${investorLabel(r.contact)} | ${statusOf(r.status).label} | ${r.note!.trim()}`);
  // a group that passed or is not a fit is owed nothing: its requests leave Items Needed from Sponsor (Jonathan, Sep 17)
  const norm = (x: string | null | undefined) => (x ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const passedNames = deal.investors.filter((r) => owedNothing(r.status)).flatMap((r) => [norm(r.contact.company?.name), norm(investorLabel(r.contact))]).filter((x) => x.length >= 3);
  const fromPassed = (party: string) => { const q = norm(party); return q.length >= 3 && passedNames.some((n) => n === q || n.includes(q) || q.includes(n)); };
  // what LPs asked the sponsor for and have not received. Dismissing or handling the Deal momentum item only quiets
  // the dashboard; the sponsor still owes the answer, so the ask stays here until the ticket answers it.
  const asks = await prisma.momentum.findMany({ where: { dealId, kind: "LP_ASK", updatedAt: { gte: new Date(Date.now() - 90 * 86_400_000) } }, select: { party: true, summary: true } });
  const { parseAsks } = await import("@/lib/momentum");
  const askRows = asks.filter((m) => !fromPassed(m.party) && !isSponsor(m.party)).map((m) => ({ party: m.party, asks: parseAsks(m.summary).asks })).filter((m) => m.asks.length).map((m) => `- ${m.party} asked for: ${m.asks.join("; ")}`);
  // text Jonathan wrote by hand is the text: the writer keeps it and only adjusts it
  const manualBlock = deal.trackerManualAt
    ? `\n\nCurrent sections, written by hand by RJL on ${isoDay(deal.trackerManualAt)} (keep this wording; only drop items that are now answered or were asked only by groups who passed or are not a fit, and only add themes or items the notes and requests above bring in):\nThemes:\n${(deal.trackerThemes ?? "").split("\n").filter(Boolean).map((x) => `- ${x}`).join("\n") || "(none)"}\nItems:\n${(deal.trackerItemsNote ?? "").split("\n").filter(Boolean).map((x) => `- ${x}`).join("\n") || "(none)"}`
    : "";
  if (rows.length === 0 && askRows.length === 0) {
    await prisma.deal.update({ where: { id: dealId }, data: { trackerSummaryAt: new Date() } }).catch(() => null);
    return { themes: [], items: [] };
  }
  const client = claude("report-summary");
  const res = await client.messages.parse({
    model: "claude-opus-5",
    max_tokens: 1500,
    system: `${SYSTEM}\n\nHouse rules for progress reports (Settings > Data rules; follow every one):\n${(await loadReportRules()).map((r) => "- " + r).join("\n")}`,
    messages: [{ role: "user", content: `Deal: ${deal.propertyName ?? deal.name}\nSponsor: ${deal.sponsorName ?? ""}\nAsset class: ${deal.assetClass ?? ""}\n\nInvestor rows:\n${rows.join("\n") || "(no notes yet)"}\n\nOutstanding requests from investors (the sponsor has not answered these):\n${askRows.join("\n") || "(none)"}${manualBlock}` }],
    output_config: { format: zodOutputFormat(Out) },
  });
  if (!res.parsed_output) return null;
  const { absoluteDates } = await import("@/lib/dates-absolute");
  const out = { themes: res.parsed_output.themes.map((x) => absoluteDates(stripDashes(x), new Date())), items: res.parsed_output.items.map((x) => absoluteDates(stripDashes(x), new Date())) };
  // a section Jonathan edited by hand (an emptied Items Needed included) is his until he clicks Refresh report: the automatic
  // writer leaves it as it is, and only appends requests that arrived after his edit (Oct 13, 2026: a cleared Items Needed
  // came back on the PDF eight seconds after a row was removed)
  const det = (await prisma.deal.findUnique({ where: { id: dealId }, select: { details: true } }))?.details;
  const details = (() => { try { return JSON.parse(det || "{}") as Record<string, unknown>; } catch { return {}; } })();
  const locks = (details.trackerLocks ?? {}) as { themes?: string; items?: string };
  if (!opts.force) {
    if (locks.themes) out.themes = (deal.trackerThemes ?? "").split("\n").filter(Boolean);
    if (locks.items) {
      const kept = (deal.trackerItemsNote ?? "").split("\n").filter(Boolean);
      const since = new Date(locks.items);
      const fresh = await prisma.momentum.findMany({ where: { dealId, kind: "LP_ASK", createdAt: { gt: since } }, select: { party: true, summary: true } });
      for (const m of fresh) if (!fromPassed(m.party) && !isSponsor(m.party)) for (const a of parseAsks(m.summary).asks) { const line = `${a} (${m.party})`; if (!kept.some((k) => k.toLowerCase() === line.toLowerCase())) kept.push(line); }
      out.items = kept;
    }
  } else if (details.trackerLocks) {
    delete details.trackerLocks;
    await prisma.deal.update({ where: { id: dealId }, data: { details: JSON.stringify(details), trackerManualAt: null } }).catch(() => null);
  }
  await prisma.deal.update({ where: { id: dealId }, data: { trackerThemes: out.themes.join("\n") || null, trackerItemsNote: out.items.join("\n") || null, trackerSummaryAt: new Date(), trackerSummaryKey: await summaryKey(dealId) } });
  return out;
}

/** What the sections are written from, as one string: every row's status and note, and the open requests. A status click or a note edit changes it; a page load or a download does not. */
async function summaryKey(dealId: string): Promise<string> {
  const [rows, asks] = await Promise.all([
    prisma.dealInvestor.findMany({ where: { dealId }, select: { contactId: true, status: true, note: true }, orderBy: { contactId: "asc" } }),
    prisma.momentum.findMany({ where: { dealId, kind: "LP_ASK", updatedAt: { gte: new Date(Date.now() - 90 * 86_400_000) } }, select: { party: true, summary: true }, orderBy: { party: "asc" } }),
  ]);
  return JSON.stringify([rows.map((r) => [r.contactId, r.status, r.note ?? ""]), asks.map((a) => [a.party, a.summary])]);
}

/**
 * Themes and items are rewritten whenever the report has moved since they were last written (a new note, an
 * LP request), so the PDF and the sponsor's copy never go out with the sections blank or stale. A hand edit on
 * the tracker page counts as fresh until the next change.
 */
export async function ensureTrackerSummary(dealId: string): Promise<void> {
  // asks the sponsor has since answered leave the list before the sections are written (Jonathan, Sep 28, 2026)
  await import("@/lib/settle-asks").then((m) => m.settleAsksFromTicket(dealId)).catch(() => null);
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { trackerSummaryAt: true, trackerSummaryKey: true, trackerManualAt: true } });
  if (!deal) return;
  const key = await summaryKey(dealId);
  // a hand edit stands until a row or a request actually changes (Sep 22: the PDF used to come out different from the page
  // because every load rewrote the sections whenever any row had been touched, and the writer never words them the same twice)
  if (deal.trackerSummaryKey === key) return;
  if (!deal.trackerSummaryKey && deal.trackerSummaryAt) {
    // first time with the key: nothing has changed that we know of, so keep what is there and just record the key
    await prisma.deal.update({ where: { id: dealId }, data: { trackerSummaryKey: key } }).catch(() => null);
    return;
  }
  await generateTrackerSummary(dealId).catch((e) => console.error("tracker summary failed", e));
}
