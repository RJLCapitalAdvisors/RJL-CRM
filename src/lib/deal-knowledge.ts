import { claude } from "@/lib/claude";
import { isCondo } from "@/lib/pref";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { fmtMoney } from "@/lib/format";
import { graph, type GraphAttachment } from "@/lib/graph";
import { ACTIVE_STAGES } from "@/lib/taxonomy";
import { missingFor, parseDetails, reconcileDocuments, uniqueChecklist, type ChecklistItem } from "@/lib/checklist";

/**
 * A deal keeps learning. Every email about it that reaches deals@ after the first one is a follow-up:
 * its files join the ticket's Attachments, and whatever the sponsor answered becomes Q&A facts on the ticket,
 * which the CRM later uses to answer LP questions. Nothing here creates a second ticket.
 */

const q = (s: string) => encodeURIComponent(s);
const IMAGE = /\.(png|jpe?g|gif|bmp|svg|webp)$/i;
export { STOP, words } from "@/lib/deal-match";
import { words } from "@/lib/deal-match";
import { firmSearchWord, returningNames, sameFirm } from "@/lib/returning-deal";
import { stripDashes } from "@/lib/style";

const SameDeal = z.object({ sameDeal: z.boolean().describe("True only if the email is about this exact deal (same property / same capital raise), not merely a similar deal or the same sponsor."), why: z.string().describe("One short line.") });

/** A word-overlap candidate is only a match once Claude agrees the email is about that very deal. */
export async function confirmSameDeal(deal: { name: string; propertyName: string | null; sponsorName: string | null; city: string | null; state: string | null; summary: string | null }, subject: string, senderEmail: string | null | undefined, bodyText: string, attachments: { names: string[]; text: string }): Promise<boolean> {
  if (!process.env.ANTHROPIC_API_KEY) return false;
  try {
    const client = claude("same-deal-check");
    const res = await client.messages.parse({
      model: "claude-sonnet-5",
      max_tokens: 200,
      system: "You keep a real estate capital advisor's deal board free of duplicates and mis-filed emails. Decide whether an incoming email is about the SAME deal as an existing ticket. Same deal means the same property or the same specific capital raise. A different property, a different sponsor's deal, a fund blast, or a deal that merely shares an asset class, tenant type, or market is NOT the same deal. The subject line is often stale (a reply on an old thread, a forward under an old subject): the attachments (their names and contents) and the body decide. A sponsor sending a new property on an old thread is a NEW deal.",
      messages: [{ role: "user", content: ["EXISTING TICKET", `Name: ${deal.propertyName ?? deal.name}`, `Sponsor: ${deal.sponsorName ?? "unknown"}`, `Location: ${[deal.city, deal.state].filter(Boolean).join(", ") || "unknown"}`, `Notes: ${deal.summary ?? ""}`, "", "INCOMING EMAIL", `Subject: ${subject}`, `From: ${senderEmail ?? ""}`, bodyText.slice(0, 5000), "", `ATTACHMENTS: ${attachments.names.join(" | ") || "(none)"}`, attachments.text.slice(0, 3000)].join("\n") }],
      output_config: { format: zodOutputFormat(SameDeal) },
    });
    return res.parsed_output?.sameDeal === true;
  } catch {
    return false;
  }
}

/** Which existing active deal an incoming deals@ email belongs to, if any. */
export async function matchExistingDeal(opts: { conversationId?: string | null; subject: string; bodyText: string; senderEmail?: string | null; attachmentNames?: string[]; attachmentText?: string }): Promise<string | null> {
  if (opts.conversationId) {
    const byThread = await prisma.dealEmail.findFirst({ where: { conversationId: opts.conversationId }, orderBy: { receivedAt: "desc" }, include: { deal: { select: { name: true, propertyName: true, sponsorName: true, city: true, state: true, summary: true } } } });
    if (byThread) {
      // same thread, but a sponsor sometimes sends the next property on the old thread: with documents attached, check
      if (!opts.attachmentNames?.length) return byThread.dealId;
      if (await confirmSameDeal(byThread.deal, opts.subject, opts.senderEmail, opts.bodyText, { names: opts.attachmentNames, text: opts.attachmentText ?? "" })) return byThread.dealId;
    }
  }
  // a deal we lost is a candidate too: when the sponsor comes back with it, the ticket is revived rather than duplicated (Jonathan, Sep 25, 2026: TownePlace Suites)
  const deals = await prisma.deal.findMany({ where: { stage: { in: [...ACTIVE_STAGES, "Deal Lost"] } }, select: { id: true, name: true, propertyName: true, sponsorName: true, city: true, state: true, summary: true, sponsorCompanyId: true, sponsorCompany: { select: { domain: true } } } });
  const subj = opts.subject.toLowerCase();
  const head = opts.bodyText.slice(0, 1500).toLowerCase();
  const senderDomain = opts.senderEmail?.split("@")[1]?.toLowerCase();
  const scored: { deal: (typeof deals)[number]; score: number }[] = [];
  for (const d of deals) {
    const ws = words(d.propertyName ?? d.name);
    if (!ws.length) continue;
    const inSubject = ws.filter((w) => subj.includes(w)).length;
    const inBody = ws.filter((w) => head.includes(w)).length;
    // the deal's own name has to be substantially present (all of a short name, most of a long one),
    // not just its city, its sponsor, or a generic word or two
    const hit = Math.max(inSubject, inBody);
    if (hit === 0 || hit < Math.ceil(ws.length * 0.6)) continue;
    let score = inSubject * 2 + inBody;
    if (d.city && (subj.includes(d.city.toLowerCase()) || head.includes(d.city.toLowerCase()))) score += 1;
    if (senderDomain && d.sponsorCompany?.domain === senderDomain) score += 2;
    if (score >= 2) scored.push({ deal: d, score });
  }
  scored.sort((a, b) => b.score - a.score);
  // words can lie ("grocery anchored", "value-add"): the top candidates have to survive a same-deal check
  for (const { deal } of scored.slice(0, 3)) {
    if (await confirmSameDeal(deal, opts.subject, opts.senderEmail, opts.bodyText, { names: opts.attachmentNames ?? [], text: opts.attachmentText ?? "" })) return deal.id;
  }
  return null;
}

export async function recordDealEmail(dealId: string, m: { messageId: string; graphId?: string | null; conversationId?: string | null; subject?: string | null; fromEmail?: string | null; receivedAt?: Date; kind: "INTAKE" | "FOLLOWUP" }) {
  return prisma.dealEmail.upsert({ where: { messageId: m.messageId }, create: { dealId, ...m, receivedAt: m.receivedAt ?? new Date() }, update: { dealId, graphId: m.graphId ?? undefined, conversationId: m.conversationId ?? undefined } });
}

/** Files deleted from a ticket by hand (details.deletedFiles, "graphId::attachmentId"): reading the same email again never brings them back (Oct 27, 2026). */
export function deletedFileKeys(details: string | null | undefined): Set<string> {
  try {
    const v = (JSON.parse(details || "{}") as { deletedFiles?: unknown }).deletedFiles;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
async function deletedKeysOf(dealId: string) {
  const d = await prisma.deal.findUnique({ where: { id: dealId }, select: { details: true } });
  return deletedFileKeys(d?.details);
}

/** Register the files on a deals@ message as the deal's attachments (images and signature logos skipped). */
/**
 * Attachments on a deals@ message become the ticket's files. One file per name per deal (Jonathan, Sep 16: forwarding
 * the same deal again was stacking duplicates): a same-named file already on the ticket is pointed at the newest copy
 * (the bytes come from the latest email) rather than added again.
 */
export async function recordDealFiles(dealId: string, mailbox: string, graphId: string, fromEmail: string | null, receivedAt: Date, atts?: GraphAttachment[]) {
  const list = atts ?? (await graph<{ value: GraphAttachment[] }>(`/users/${q(mailbox)}/messages/${q(graphId)}/attachments?$select=id,name,contentType,size,isInline`)).value;
  let n = 0;
  const deleted = await deletedKeysOf(dealId);
  for (const a of list) {
    if (a.isInline || a["@odata.type"] !== "#microsoft.graph.fileAttachment" || IMAGE.test(a.name)) continue;
    if (deleted.has(`${graphId}::${a.id}`)) continue; // deleted from the ticket by hand
    const sameNamed = await prisma.dealFile.findFirst({ where: { dealId, name: { equals: a.name, mode: "insensitive" } }, orderBy: { receivedAt: "desc" } });
    if (sameNamed) {
      if (sameNamed.graphId !== graphId || sameNamed.attachmentId !== a.id) {
        if (receivedAt.getTime() >= sameNamed.receivedAt.getTime()) await prisma.dealFile.update({ where: { id: sameNamed.id }, data: { mailbox, graphId, attachmentId: a.id, size: a.size, contentType: a.contentType, fromEmail, receivedAt, url: null } });
      }
      continue;
    }
    await prisma.dealFile.upsert({ where: { graphId_attachmentId: { graphId, attachmentId: a.id } }, create: { dealId, name: a.name, size: a.size, contentType: a.contentType, mailbox, graphId, attachmentId: a.id, fromEmail, receivedAt }, update: { dealId, size: a.size, contentType: a.contentType, fromEmail, receivedAt } });
    n++;
  }
  return n;
}

/** Files pulled from a Drive / Dropbox / OneDrive link in the email join the ticket like attachments (bytes re-fetched from the link when needed). */
export async function recordLinkFiles(dealId: string, messageKey: string, files: { name: string; contentType: string | null; size: number; url: string; source: string }[], fromEmail: string | null, receivedAt: Date) {
  let n = 0;
  const deleted = await deletedKeysOf(dealId);
  for (const f of files) {
    const attachmentId = `link:${f.url}`.slice(0, 900);
    if (deleted.has(`${messageKey}::${attachmentId}`)) continue;
    await prisma.dealFile.upsert({ where: { graphId_attachmentId: { graphId: messageKey, attachmentId } }, create: { dealId, name: f.name, size: f.size, contentType: f.contentType, mailbox: "link", graphId: messageKey, attachmentId, url: f.url, fromEmail, receivedAt }, update: { dealId, url: f.url } });
    n++;
  }
  return n;
}

const Facts = z.object({
  facts: z.array(z.object({ question: z.string().describe("The question this answers, phrased the way an investor would ask it, e.g. 'What are the Class A sale comps in suburban Indianapolis?'"), answer: z.string().describe("The sponsor's answer, concrete, 1-3 sentences, with numbers where given."), asked: z.boolean().describe("True only if this answers a question that was actually put to the sponsor: an item RJL requested (checklist, follow-up), a question an investor asked that RJL relayed, or a question asked on a call. False for information the sponsor volunteered or that comes from an OM, deck or model."), aboutThisDeal: z.boolean().describe("True only when the answer is about THIS property and this raise (its site, tenants, plan, numbers, timeline, capital stack). False for the sponsor's firm in general: their buy box, deals per year, hold periods, how they usually fund work, who manages their properties, other deals.") })).describe("Every substantive piece of information the sponsor provided in this email and its attachments. Empty if nothing new."),
});

/** Turn a follow-up email (plus attachment text) into Q&A facts on the deal. Returns how many were added. */
/**
 * Answer the ticket's open asks from the sponsor's words (Jonathan, Oct 8, 2026, Cudjoe Key: the sponsor's email answered
 * the critical dates, the entitlement timeline, how the land was sourced and the Opportunity Zone question, and the reply
 * still asked for them). The general extractor reads a document for the whole ticket; this pass takes only the items still
 * missing, puts each item's own question to Claude with the email, and writes what is answered in the shape the item wants
 * (a dropdown value, a number, a short line, Yes or No). Nothing already on the ticket is touched. Returns how many it filled.
 */
export async function fillMissingFromText(dealId: string, text: string, source: string): Promise<{ filled: number; keys: string[] }> {
  if (!process.env.ANTHROPIC_API_KEY || text.trim().length < 40) return { filled: 0, keys: [] };
  const deal = await prisma.deal.findUnique({ where: { id: dealId } });
  if (!deal) return { filled: 0, keys: [] };
  const { SOURCING_OPTIONS, SELLER_PROFILES } = await import("@/lib/taxonomy");
  const { snapTo } = await import("@/lib/intake");
  const ENUMS: Record<string, readonly string[]> = { sourcing: SOURCING_OPTIONS, sellerProfile: SELLER_PROFILES };
  const YES_NO = new Set(["opportunityZone", "affordable", "shovelReady"]);
  const items = missingFor(deal as never).filter((it) => it.kind !== "doc").slice(0, 30);
  if (!items.length) return { filled: 0, keys: [] };
  const shape = (it: ChecklistItem) => {
    if (ENUMS[it.key]) return `one of: ${ENUMS[it.key].join(" | ")} (the closest; empty if the email does not say)`;
    if (YES_NO.has(it.key)) return "Yes or No as the sponsor states it (empty if not addressed)";
    if (it.kind === "number") return "US dollars or the number, digits only (empty if not stated)";
    if (it.kind === "short") return "one short line in the sponsor's words (empty if not stated)";
    return "one to three sentences in the sponsor's words (empty if not stated)";
  };
  const schema = z.object(Object.fromEntries(items.map((it) => [it.key, z.string().describe(`${it.question} Answer: ${shape(it)}.`)])) as Record<string, z.ZodString>);
  const client = claude("ticket-fill");
  let out: Record<string, string>;
  try {
    const res = await client.messages.parse({
      model: "claude-sonnet-5",
      max_tokens: 3000,
      system: "A deal sponsor wrote to RJL Capital Advisors about a deal. For each question below, answer ONLY from what this email (and the documents quoted in it) says, in the shape asked for. Empty string when the email does not address it. Never guess, never carry over from general knowledge. 'As soon as possible' is an answer to a closing date question; write it as a plain statement, never echo the question or leave a question mark. 'The sponsor already owns the land' answers how it was sourced. A property that is NOT in an Opportunity Zone is 'No'. No dashes as punctuation.",
      messages: [{ role: "user", content: `DEAL: ${deal.propertyName ?? deal.name}\nSOURCE: ${source}\n\nEMAIL:\n${text.slice(0, 120_000)}` }],
      output_config: { format: zodOutputFormat(schema) },
    });
    out = (res.parsed_output ?? {}) as Record<string, string>;
  } catch {
    return { filled: 0, keys: [] };
  }
  const details = parseDetails(deal.details);
  const core: Record<string, unknown> = {};
  const keys: string[] = [];
  const num = (v: string) => { const n = Number(v.replace(/[^0-9.]/g, "")); return isFinite(n) && n > 0 ? n : null; };
  for (const it of items) {
    let v: string | number | null = (out[it.key] ?? "").trim();
    if (!v) continue;
    if (ENUMS[it.key]) v = snapTo(ENUMS[it.key], v);
    else if (YES_NO.has(it.key)) v = /^y/i.test(v) ? "Yes" : /^n/i.test(v) ? "No" : null;
    else if (it.kind === "number") v = num(v);
    else v = stripDashes(v).slice(0, it.kind === "short" ? 200 : 1200);
    if (v == null || v === "" || (typeof v === "string" && (/\?/.test(v) || v.length < 3))) continue; // a question echoed back ("capital? ASAP?") is not an answer
    if (it.core) {
      const cur = (deal as Record<string, unknown>)[it.core];
      if (cur != null && cur !== "") continue;
      core[it.core] = it.core === "onMarket" ? /on-market/i.test(String(v)) : v;
    } else {
      if (details[it.key]) continue;
      details[it.key] = String(v);
    }
    keys.push(it.key);
  }
  // land the sponsor already owns has no seller: the seller story is answered by that fact (Cudjoe Key, Oct 8, 2026)
  if (details.sourcing === "already owned by the sponsor" && !details.sellerStory) { details.sellerStory = "Not applicable: the sponsor already owns the land"; keys.push("sellerStory"); }
  if (!keys.length) return { filled: 0, keys: [] };
  await prisma.deal.update({ where: { id: dealId }, data: { ...core, details: JSON.stringify(details) } });
  return { filled: keys.length, keys };
}

export async function extractDealFacts(dealId: string, text: string, source: string, opts: { mayEnterFaq?: boolean } = {}): Promise<number> {
  if (!process.env.ANTHROPIC_API_KEY || text.trim().length < 20) return 0;
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, include: { facts: { orderBy: { createdAt: "desc" }, take: 60 } } });
  if (!deal) return 0;
  const client = claude("deal-facts");
  const known = deal.facts.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join("\n");
  // what investors asked the sponsor for: an answer to one of these is recorded even when brief ("see the attached roof map")
  const { parseAsks } = await import("@/lib/momentum");
  const openAsks = (await prisma.momentum.findMany({ where: { dealId, kind: "LP_ASK", updatedAt: { gte: new Date(Date.now() - 90 * 86_400_000) } }, select: { summary: true } })).flatMap((m) => parseAsks(m.summary).asks);
  const res = await client.messages.parse({
    model: "claude-sonnet-5",
    max_tokens: 2500,
    system: `A deal sponsor sent RJL Capital Advisors (a real estate capital advisor) more information about a deal they are raising capital for. Extract the information as question/answer pairs so the team can answer investors later; these pairs go into an Investor FAQ that ANY investor may receive. Cover what is substantive and general to the deal: the property, market, business plan, numbers, comps, capital structure, returns, timeline, sponsor track record, answers to earlier questions about the deal. Leave out anything that was private to one conversation or one counterparty: other or prior offerings the sponsor mentioned, what a particular investor said or asked, terms or concessions offered to one party, negotiation back-and-forth, opinions about people, internal or personal remarks. Do not repeat facts already known (listed) unless the new email updates them. Skip pleasantries. NEVER record anything about which investors, LPs, equity groups or capital sources RJL is or was approaching, which groups the sponsor knows or has relationships with, or the engagement list of groups: other investors read these pairs. Investor groups named in an engagement discussion are equity investors, never lenders. No dashes as punctuation. Never produce process or status questions (what is the status, has the sponsor sent X, when did RJL receive it); only substance about the property, market, plan, numbers, structure and timeline.`,
    messages: [{ role: "user", content: `Deal: ${deal.propertyName ?? deal.name}\nSponsor: ${deal.sponsorName ?? ""}\n\nALREADY KNOWN:\n${known || "(nothing yet)"}${openAsks.length ? `\n\nQUESTIONS INVESTORS HAVE ASKED (record the sponsor's answer to any of these that the email gives, even a short one or "see the attached X", as its own pair):\n${openAsks.map((x) => `- ${x}`).join("\n")}` : ""}\n\nNEW EMAIL (${source}):\n${text.slice(0, 60000)}` }],
    output_config: { format: zodOutputFormat(Facts) },
  });
  // belt and braces: nothing that names an investor group on this deal's report or engagement list
  const dd = parseDetails(deal.details) as Record<string, unknown>;
  const groupNames = [...new Set([...((dd.engagementGroups as string[] | undefined) ?? []), ...((dd.agreedGroups as string[] | undefined) ?? []), ...(await prisma.dealInvestor.findMany({ where: { dealId }, select: { contact: { select: { company: { select: { name: true } } } } } })).map((r) => r.contact.company?.name ?? "")])].filter((n) => n.length > 3);
  const namesGroup = (t: string) => groupNames.some((g) => { const w = g.toLowerCase().split(/[^a-z0-9]+/).find((x) => x.length >= 5 && !/capital|partners|group|investments|realty|equity|management|advisors|holdings|financial|property|properties/.test(x)); return w ? t.toLowerCase().includes(w) : t.toLowerCase().includes(g.toLowerCase()); });
  const facts = (res.parsed_output?.facts ?? []).filter((f) => !namesGroup(`${f.question} ${f.answer}`) && !/\b(LPs?|investor groups?|equity groups?|capital (?:sources?|groups?)|groups? (?:we|RJL))\b[^.]{0,80}\b(approach|talking|speaking|relationship|know|introduc|list)/i.test(`${f.question} ${f.answer}`));
  if (facts.length) await prisma.dealFact.createMany({ data: facts.map((f) => ({ dealId, question: stripDashes(f.question).slice(0, 500), answer: stripDashes(f.answer).slice(0, 2000), source, inFaq: Boolean(opts.mayEnterFaq && f.asked && f.aboutThisDeal) })) });
  return facts.length;
}

/** Fill blanks on the ticket from a follow-up: checklist items and core fields the extractor can see. */
export type MergeChange = { field: string; label: string; from: unknown; to: unknown };
export type MergeResult = { filled: number; changes: MergeChange[]; model: string | null };
const FIELD_LABELS: Record<string, string> = { landValueCurrent: "Current land value", landValueEntitled: "Entitled land value", entitlementBudget: "Entitlement budget", entitledFor: "Entitled for", entitlementPhase: "Entitlement phase", purchasePrice: "Purchase price", totalCapitalization: "Total capitalization", totalDebt: "Total debt", requestedAmount: "Equity requested", irr: "IRR", equityMultiple: "Equity multiple", yieldOnCost: "Yield on cost", capRateT12: "T12 cap rate", capRateY1: "Year 1 cap rate", cashOnCash: "Cash on cash", units: "Units", squareFeet: "Square feet (NRSF)", occupancy: "Occupancy", interestRate: "Fixed rate", rateIndex: "Rate index", rateSpreadBps: "Spread (bps)", loanTerm: "Loan term", holdPeriod: "Hold period", expectedClose: "Expected close", unitMix: "Unit mix", yearBuilt: "Year built" };
/** A ticket value as a person reads it: dollars only for dollar fields, a percent for rates, plain counts for square feet and units (Oct 15, 2026: "Square feet (NRSF): $109,696 to $111,039"). */
const MONEY_FIELDS = new Set(["purchasePrice", "totalCapitalization", "totalDebt", "requestedAmount", "totalEquity", "verticalCost", "verticalDebt", "landValueCurrent", "landValueEntitled", "entitlementBudget", "projectedSellout", "selloutPerUnit", "selloutPerFoot"]);
const PERCENT_FIELDS = new Set(["irr", "capRateT12", "capRateY1", "yieldOnCost", "cashOnCash", "occupancy", "interestRate", "ltv", "ltc", "unlevered"]);
export const showVal = (k: string, v: unknown): string => {
  if (v == null || v === "") return "blank";
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,%x\s]/g, ""));
  if (!Number.isFinite(n) || typeof v === "boolean") return String(v);
  if (MONEY_FIELDS.has(k)) return fmtMoney(n);
  if (PERCENT_FIELDS.has(k)) return `${n.toFixed(2)}%`;
  if (k === "equityMultiple") return `${n.toFixed(2)}x`;
  if ((k === "squareFeet" || k === "units" || typeof v === "number") && k !== "yearBuilt" && Math.abs(n) >= 1000) return Math.round(n).toLocaleString("en-US");
  return String(v);
};

/**
 * A later email about a deal we already have. Answers and blanks fill in. When the Excel model is attached
 * (typically the OM came first and the model followed), the deal is re-underwritten from it: every underwriting
 * figure on the ticket is set to what the model says, because models are updated after OMs are printed. The
 * changes are written as a note on the deal and handed back for the reply.
 */
/**
 * `overwrite`: the email's documents replace what the ticket has (a deal that comes back after being lost, or a
 * ticket re-read on purpose): every extracted value that differs is written and listed as a change, narrative included.
 */
export async function mergeIntoDeal(dealId: string, rawText: string, subject: string, opts: { modelAttached?: boolean; attachments?: string[]; overwrite?: boolean; overwriteNumbers?: boolean } = {}): Promise<MergeResult> {
  const { extractWithClaude } = await import("@/lib/intake");
  await (await import("@/lib/required-items")).loadChecklist();
  const none: MergeResult = { filled: 0, changes: [], model: null };
  const deal = await prisma.deal.findUnique({ where: { id: dealId } });
  if (!deal) return none;
  const model = (opts.attachments ?? []).find((n) => /\.(xlsx|xlsm|xls)$/i.test(n)) ?? (opts.modelAttached ? "the Excel model" : null);
  let d;
  try {
    d = await extractWithClaude(rawText, subject, opts.attachments ?? [], { assetClass: deal.assetClass, strategy: deal.strategy });
  } catch {
    return none;
  }
  const changes: MergeChange[] = [];
  const details = parseDetails(deal.details);
  let filled = 0;
  for (const it of uniqueChecklist()) {
    const v = d.details?.[it.key];
    if (v && (!details[it.key] || (opts.overwrite && details[it.key] !== v))) {
      details[it.key] = v;
      filled++;
    }
  }
  const core: Record<string, unknown> = {};
  // underwriting from a freshly attached Excel model replaces what an OM or deck said earlier; narrative only fills blanks
  const FROM_MODEL = new Set(["landValueCurrent", "landValueEntitled", "entitlementBudget", "verticalCost", "verticalDebt", "purchasePrice", "totalCapitalization", "totalDebt", "requestedAmount", "irr", "equityMultiple", "yieldOnCost", "capRateT12", "capRateY1", "cashOnCash", "units", "squareFeet", "occupancy", "interestRate", "rateIndex", "rateSpreadBps", "loanTerm", "holdPeriod", "expectedClose", "unitMix", "yearBuilt"]);
  const same = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-6 : String(a ?? "").trim() === String(b ?? "").trim());
  const maybe = (k: keyof typeof deal, v: unknown) => {
    // overwriteNumbers: the underwriting figures replace what is there, the narrative only fills blanks (an instruction typed on the Send deal page, Oct 13, 2026)
    if ((opts.overwrite || ((model || opts.overwriteNumbers) && FROM_MODEL.has(k as string))) && v != null && v !== "" && !same(deal[k], v)) {
      core[k as string] = v;
      changes.push({ field: k as string, label: FIELD_LABELS[k as string] ?? String(k), from: deal[k], to: v });
      filled++;
      return;
    }
    if (v != null && v !== "" && (deal[k] == null || deal[k] === "")) {
      core[k as string] = v;
      filled++;
    }
  };
  maybe("occupancy", d.occupancy); maybe("units", d.units != null ? Math.trunc(d.units) : null); maybe("squareFeet", d.squareFeet); maybe("yearBuilt", d.yearBuilt); maybe("unitMix", d.unitMix);
  maybe("totalCapitalization", d.totalCapitalization); maybe("totalDebt", d.totalDebt); maybe("purchasePrice", d.purchasePrice); maybe("requestedAmount", d.requestedAmount);
  maybe("rateIndex", d.rateIndex); maybe("rateSpreadBps", d.rateSpreadBps);
  if (d.rateIndex && d.rateSpreadBps != null) core.interestRate = null; // floating: the fixed box is cleared
  else {
    maybe("interestRate", d.interestRate);
    if (("interestRate" in core || deal.interestRate) && !deal.rateIndex && !("rateIndex" in core)) core.rateIndex = "Assumption";
  }
  maybe("loanTerm", d.loanTerm); maybe("lenderType", d.lenderType); maybe("irr", d.irr); maybe("equityMultiple", d.equityMultiple);
  maybe("capRateT12", d.capRateT12); maybe("capRateY1", d.capRateY1); maybe("yieldOnCost", d.yieldOnCost); maybe("cashOnCash", d.cashOnCash); maybe("holdPeriod", d.holdPeriod);
  maybe("sponsorExperience", d.sponsorExperience); maybe("expectedClose", (d as { expectedClose?: string | null }).expectedClose ?? null);
  maybe("entitledFor", d.entitledFor); maybe("entitlementPhase", d.entitlementPhase); maybe("entitlementOutstanding", d.entitlementOutstanding); maybe("entitlementRisks", d.entitlementRisks);
  maybe("landValueCurrent", d.landValueCurrent); maybe("landValueEntitled", d.landValueEntitled); maybe("entitlementBudget", d.entitlementBudget); maybe("breakGroundDate", d.breakGroundDate);
  maybe("verticalCost", d.verticalCost); maybe("verticalDebt", d.verticalDebt); maybe("verticalDebtTerms", d.verticalDebtTerms); maybe("verticalHold", d.verticalHold); maybe("deliveryDate", d.deliveryDate);
  if (d.unlevered === true && !deal.unlevered) { core.unlevered = true; core.totalDebt = 0; filled++; }
  maybe("summary", d.summary); maybe("propertyAddress", d.propertyAddress); maybe("city", d.city); maybe("state", d.state); maybe("totalEquity", d.totalEquity);
  if (opts.overwrite) { maybe("assetClass", d.assetClass); if (!(deal.strategy === "Recapitalization" && d.strategy === "Acquisitions")) maybe("strategy", d.strategy); /* the extractor reads a recap as Acquisitions: it never undoes a person's Recapitalization */ maybe("executionType", d.executionType); maybe("requestType", d.requestType); maybe("projectedSellout", d.projectedSellout); }
  if (opts.overwrite) {
    // the sponsor and the property name are today's too (returning-deal.ts): the deal email opens with both
    const word = firmSearchWord(d.sponsorName);
    const firms = word.length >= 3 && !deal.sponsorCompanyId ? await prisma.company.findMany({ where: { name: { contains: word, mode: "insensitive" } }, select: { id: true, name: true }, take: 25 }) : [];
    const names = returningNames(deal, { propertyName: d.propertyName, sponsorName: d.sponsorName }, firms.find((c) => sameFirm(c.name, d.sponsorName)) ?? null);
    for (const k of ["propertyName", "sponsorName"] as const) {
      if (names[k] === undefined) continue;
      core[k] = names[k];
      changes.push({ field: k, label: k === "propertyName" ? "Property name" : "Sponsor", from: deal[k], to: names[k] });
      filled++;
    }
    if (names.sponsorCompanyId) core.sponsorCompanyId = names.sponsorCompanyId;
  }
  const fileNames = (await prisma.dealFile.findMany({ where: { dealId }, select: { name: true } })).map((f) => f.name);
  const reconciled = reconcileDocuments(details as Record<string, string | null | undefined>, fileNames);
  // recomputed ltv/ltc: debt over price and debt over total capitalization follow whatever dollars the merge brought (Jonathan's rule, Sep 16)
  const debt = (core.totalDebt as number | undefined) ?? deal.totalDebt;
  const price = (core.purchasePrice as number | undefined) ?? deal.purchasePrice;
  const cap = (core.totalCapitalization as number | undefined) ?? deal.totalCapitalization;
  const pctOf = (a: number | null, b: number | null) => (a != null && b ? Math.round((a / b) * 10000) / 100 : null);
  // total equity is always total capitalization less debt (Jonathan, Oct 13, 2026: Park Station kept the old equity after the model update)
  if (cap != null && debt != null && cap > debt && Math.abs((deal.totalEquity ?? 0) - (cap - debt)) >= 1) {
    if ("totalDebt" in core || "totalCapitalization" in core || deal.totalEquity == null) {
      core.totalEquity = cap - debt;
      if (deal.totalEquity != null) changes.push({ field: "totalEquity", label: "Total equity", from: deal.totalEquity, to: cap - debt });
    }
  }
  if ("totalDebt" in core || "purchasePrice" in core || "totalCapitalization" in core) {
    core.ltc = pctOf(debt, cap);
    const sellout = (core.projectedSellout as number | undefined) ?? deal.projectedSellout;
    const landNow = (core.landValueCurrent as number | undefined) ?? deal.landValueCurrent;
    core.ltv = deal.assetClass === "Land" && landNow ? pctOf(debt, landNow) : isCondo(deal.assetClass) && sellout ? pctOf(debt, sellout) : deal.strategy === "Development" ? null : pctOf(debt, price); // land: on the current land value; a condo's LTV is on the gross sellout; a development has none
  }
  await prisma.deal.update({ where: { id: dealId }, data: { ...core, details: JSON.stringify(reconciled) } });
  if (model && changes.length) {
    const body = `Re-underwritten from ${model}: ${changes.map((c) => `${c.label} ${showVal(c.field, c.from)} to ${showVal(c.field, c.to)}`).join("; ")}.`;
    await prisma.activity.create({ data: { type: "NOTE", body, dealId, occurredAt: new Date() } }).catch(() => null);
  }
  return { filled, changes, model };
}

/** The facts most relevant to a question (simple word overlap; plenty for a handful of facts per deal). */
export async function factsFor(dealId: string, question: string, limit = 3) {
  const facts = await prisma.dealFact.findMany({ where: { dealId } });
  const qw = new Set(words(question));
  return facts
    .map((f) => ({ f, score: words(f.question + " " + f.answer).filter((w) => qw.has(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.f);
}

const Split = z.object({
  deals: z.array(z.object({
    name: z.string().describe("Property or deal name, e.g. 'Westwind Apartments'."),
    attachments: z.array(z.string()).describe("File names (exactly as listed) that belong to this deal. A file that clearly covers all deals can appear under each."),
    hint: z.string().describe("One line that identifies this deal in the email body (location, size, asset), so the extractor can focus on it."),
  })).describe("One entry per distinct deal in the email. A single deal with several files is ONE entry. Empty if the email is not about any deal."),
});

/**
 * Some forwards carry several deals at once (two OMs, a portfolio split into separate opportunities). Each needs
 * its own ticket, so we first ask how many there are and which files belong to which.
 */
export async function detectMultipleDeals(bodyText: string, attachmentNames: string[], attachmentTexts: { name: string; text: string }[]): Promise<{ name: string; attachments: string[]; hint: string }[]> {
  if (!process.env.ANTHROPIC_API_KEY) return [];
  const client = claude("multi-deal-check");
  const peek = attachmentTexts.map((a) => `=== ${a.name} ===\n${a.text.slice(0, attachmentTexts.length > 12 ? 600 : 1500)}`).join("\n\n");
  const res = await client.messages.parse({
    model: "claude-sonnet-5",
    max_tokens: 2000,
    system: "You triage emails sent to a real estate capital advisor's deal inbox. Decide how many DISTINCT deals (separate properties or separately-capitalized opportunities) the email presents. Most emails present exactly one deal, often with several files (OM, model, comps) that all belong to it: that is one entry. Only split when the email clearly offers separate deals (different properties, each with its own ask). Assign every listed file to the deal it belongs to. The advisor's OWN outreach is never a list of deals: an email from RJL Capital Advisors to an investor or capital source listing 'deals we are working on', a pipeline teaser, or the investor's reply to one, returns an empty list.",
    messages: [{ role: "user", content: `EMAIL BODY:\n${bodyText.slice(0, 6000)}\n\nATTACHMENTS: ${attachmentNames.join(" | ") || "(none)"}\n\nFIRST LINES OF EACH ATTACHMENT:\n${peek.slice(0, 40000)}` }],
    output_config: { format: zodOutputFormat(Split) },
  });
  return res.parsed_output?.deals ?? [];
}

/** Rule: one deal, one ticket. Same name, same address, or same sponsor and city confirmed by Claude (src/lib/deal-dedupe.ts). */
export { findSameDeal } from "@/lib/deal-dedupe";
