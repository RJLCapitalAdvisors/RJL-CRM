import { claude } from "@/lib/claude";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { isSponsorSide } from "@/lib/report-guard";
import { graph } from "@/lib/graph";
import { ACTIVE_STAGES, isBlindIntro, isLegacyIntroTicket, parseList } from "@/lib/taxonomy";
import { inheritRoles } from "@/lib/roles";
import { mergeNote, passReasonOnly } from "@/lib/tracker";
import { loadReportRules } from "@/lib/report-rules";
import { stripDashes } from "@/lib/style";
import { houseSubjectMatches, subjectMatchesDeal } from "@/lib/deal-match";
import { asksToUnsubscribe, colleaguesAskedOff, contactsNamed } from "@/lib/outreach";

/**
 * When an LP replies to a deal asking for something (a 5-year model, the sponsor's markets, a rent roll),
 * that request is the sponsor's to answer. We read inbound LP emails on active deals, pull out the asks,
 * put them at the top of Deal momentum as an LP_ASK item whose Handle drafts the request email to the
 * sponsor, note them on the progress report, and move the LP to "Taking A Look" if they were still quiet.
 */

const DAY = 86_400_000;
const LOOKBACK_DAYS = 14;
const q = (s: string) => encodeURIComponent(s);

const Out = z.object({
  asks: z.array(z.string()).describe("Each thing the investor asked for from the sponsor or RJL, as a short imperative line, e.g. '5-year model', 'Which markets BrightStar operates in'. Any date as a calendar date (Oct 9), never 'tomorrow', 'next week' or a weekday name. Never name the person who wrote; say the firm or nothing. Empty if the email asks for nothing."),
  stance: z.enum(["reviewing", "interested", "pass", "unclear"]).describe("Where the investor stands after this email."),
  note: z.string().describe("One line for the progress report the sponsor will read. Its value is the actual reason the investor passed, declined or hesitated (wrong mandate, timing, asset class fit, size, market, structure), so relay their real reasoning, not just the outcome. Only what the investor actually said, lightly cleaned up for grammar; no generic status language like 'awaiting response' (that is the status column). Strip pleasantries and filler (hi, hope you are well, thanks for sharing, keep us posted). Empty if there was no substantive response, an auto-reply, or only an acknowledgement. No dashes as punctuation."),
  dealIndex: z.number().int().describe("Index in the DEALS list of the deal this email is about. -1 if it is about a different deal, an intro, a general catch-up, or unclear. Never guess: an email that does not identify the deal is -1."),
});

export type LpAsk = { dealId: string; lpCompanyId: string; lpName: string; asks: string[]; answered: { ask: string; answer: string }[]; note: string; stance: string; messageId: string; contactId: string | null; at: Date };

export async function detectLpAsks(): Promise<LpAsk[]> {
  if (!process.env.ANTHROPIC_API_KEY) return [];
  const since = new Date(Date.now() - LOOKBACK_DAYS * DAY);
  const inbound = await prisma.activity.findMany({
    // recent replies, plus any older reply already tied to a live deal that has never been read (Refresh responses ties them)
    where: { type: "EMAIL", direction: "INBOUND", externalId: { not: null }, contactId: { not: null }, companyId: { not: null }, OR: [{ occurredAt: { gte: since } }, { dealId: { not: null }, occurredAt: { gte: new Date(Date.now() - 180 * DAY) } }] },
    include: { contact: { select: { id: true, companyId: true, firstName: true, lastName: true } }, company: { select: { id: true, name: true, domain: true } } },
    orderBy: { occurredAt: "desc" },
  });
  const out: LpAsk[] = [];
  const client = claude("lp-replies");
  for (const a of inbound) {
    // a bounce is the mail system talking, not the investor (NYL on Park Station, Oct 1, 2026): nothing on the report moves
    if (/^(?:s*(?:re|fw|fwd)s*:s*)*(?:undeliverable|undelivered|delivery (?:status notification|has failed|failure)|mail delivery failed|returned mail|failure notice|non-?deliverable)/i.test(a.subject ?? "")) {
      await prisma.lpAskScan.upsert({ where: { externalId: a.externalId! }, create: { externalId: a.externalId!, result: "bounce" }, update: { result: "bounce" } }).catch(() => {});
      continue;
    }
    const scanned = await prisma.lpAskScan.findUnique({ where: { externalId: a.externalId! } });
    if (scanned && !(scanned.result === "error" && Date.now() - scanned.scannedAt.getTime() < 3 * DAY && Date.now() - scanned.scannedAt.getTime() > 20 * 60_000)) continue; // a failed read is tried again for three days
    // which deal: the deals this firm was sent (active, on the report), then the one the email itself names.
    // A firm on several deals answers each on its own thread; an email that names none of them is about
    // something else (an intro, another deal) and must not be pinned to any ticket.
    const rows = await prisma.dealInvestor.findMany({ where: { contact: { companyId: a.companyId! }, deal: { stage: { in: [...ACTIVE_STAGES] } }, status: { gte: 2 } }, include: { deal: { select: { id: true, propertyName: true, name: true, city: true, state: true, requestedAmount: true, sponsorName: true } } }, orderBy: { updatedAt: "desc" } });
    const legacyIntro = (x: { id: string }) => legacy.has(x.id);
    const candidatesAll = rows.map((r) => r.deal).filter((x, i, arr) => arr.findIndex((y) => y.id === x.id) === i);
    const legacy = new Set((await prisma.deal.findMany({ where: { id: { in: candidatesAll.map((x) => x.id) }, stage: "Intro To Capital Made", hubspotId: { not: null } }, select: { id: true, name: true, hubspotId: true, stage: true, sponsorCompany: { select: { roles: true } }, _count: { select: { investors: true } } } })).filter((x) => isLegacyIntroTicket({ ...x, sponsorRoles: x.sponsorCompany?.roles ?? null, investorCount: x._count.investors })).map((x) => x.id));
    const blind = new Set((await prisma.deal.findMany({ where: { id: { in: candidatesAll.map((x) => x.id) }, hubspotId: { not: null } }, select: { id: true, name: true, propertyName: true, propertyAddress: true, hubspotId: true, _count: { select: { files: true, facts: true } } } })).filter((x) => isBlindIntro({ ...x, fileCount: x._count.files, factCount: x._count.facts })).map((x) => x.id));
    const candidates = candidatesAll.filter((x) => !legacyIntro(x) && !blind.has(x.id));
    if (a.dealId && !candidates.some((x) => x.id === a.dealId)) {
      // the deal the email log pinned, unless it is a legacy intro record (those are never tickets)
      const linked = await prisma.deal.findFirst({ where: { id: a.dealId, stage: { in: [...ACTIVE_STAGES] } }, select: { id: true, propertyName: true, name: true, city: true, state: true, requestedAmount: true, sponsorName: true, hubspotId: true, stage: true, sponsorCompany: { select: { roles: true } }, _count: { select: { investors: true } } } });
      if (linked && !isLegacyIntroTicket({ ...linked, sponsorRoles: linked.sponsorCompany?.roles ?? null, investorCount: linked._count.investors })) candidates.unshift(linked);
    }
    // the deals this firm sits on (the report rows) come first; a record that only came from the mention detector
    // ("Deal Mentioned", nobody on its report) never outranks the ticket the firm was actually sent
    const onReport = new Set(rows.map((r) => r.dealId));
    const stageOf = new Map((await prisma.deal.findMany({ where: { id: { in: candidates.map((x) => x.id) } }, select: { id: true, stage: true } })).map((x) => [x.id, x.stage]));
    const preferReal = (list: typeof candidates) => [...list].sort((x, y) => Number(onReport.has(y.id)) - Number(onReport.has(x.id)) || Number(stageOf.get(x.id) === "Deal Mentioned") - Number(stageOf.get(y.id) === "Deal Mentioned"));
    const byName = preferReal(candidates.filter((x) => subjectMatchesDeal(a.subject, x) || houseSubjectMatches(a.subject, x)));
    let dealId: string | null = a.dealId && candidates.some((x) => x.id === a.dealId) && (onReport.has(a.dealId) || stageOf.get(a.dealId) !== "Deal Mentioned" || !byName.length) ? a.dealId : null;
    if (!dealId) dealId = byName[0]?.id ?? null;
    // an email from before the ticket existed answers some other deal (Oct 12, 2026: the backfill turned May and July replies into asks
    // and Deal Sent rows on September tickets)
    if (dealId) {
      const made = await prisma.deal.findUnique({ where: { id: dealId }, select: { createdAt: true, hubspotId: true } });
      if (made && a.occurredAt.getTime() < made.createdAt.getTime() - (made.hubspotId ? 400 : 45) * DAY) {
        await prisma.lpAskScan.upsert({ where: { externalId: a.externalId! }, create: { externalId: a.externalId!, result: "older than the deal" }, update: { result: "older than the deal", scannedAt: new Date() } }).catch(() => {});
        continue;
      }
    }
    // the sponsor answering about their own deal is not an LP response (Sep 23, 2026: Pearl Capital's "call to discuss gameplan" had
    // landed in Items Needed from Sponsor on its own Galleria Trace report)
    const sponsorOf = await prisma.deal.findFirst({ where: { sponsorCompanyId: a.companyId!, stage: { in: [...ACTIVE_STAGES] } }, select: { id: true } });
    const pinnedSponsor = dealId ? (await prisma.deal.findUnique({ where: { id: dealId }, select: { sponsorCompanyId: true } }))?.sponsorCompanyId === a.companyId : false;
    if (pinnedSponsor || (sponsorOf && !candidates.some((x) => x.id !== sponsorOf.id))) {
      await prisma.lpAskScan.upsert({ where: { externalId: a.externalId! }, create: { externalId: a.externalId!, result: "sponsor" }, update: { result: "sponsor", scannedAt: new Date() } }).catch(() => {});
      continue;
    }
    if (!candidates.length) {
      await prisma.lpAskScan.upsert({ where: { externalId: a.externalId! }, create: { externalId: a.externalId!, result: "no-deal" }, update: { result: "no-deal", scannedAt: new Date() } }).catch(() => {});
      continue;
    }
    // full body from the mailbox that has it
    let body = a.body ?? "";
    const meta = a.meta ? (JSON.parse(a.meta) as { mailbox?: string; to?: { address: string; name?: string }[]; cc?: { address: string; name?: string }[] }) : {};
    if (meta.mailbox) {
      try {
        const r = await graph<{ value: { body: { content: string } }[] }>(`/users/${q(meta.mailbox)}/messages?$filter=${encodeURIComponent(`internetMessageId eq '${a.externalId!.replace(/'/g, "''")}'`)}&$select=body`);
        const html = r.value[0]?.body?.content;
        if (html) body = html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 5000);
      } catch {
        /* preview only */
      }
    }
    let parsed: z.infer<typeof Out> | null = null;
    try {
      const list = candidates.map((x, i) => `${i}. ${x.propertyName ?? x.name}${x.city ? ` (${x.city})` : ""} - sponsor ${x.sponsorName ?? "unknown"}`).join("\n");
      const known = dealId ? `The subject line ties this email to deal ${candidates.findIndex((x) => x.id === dealId)} - use that index unless the body plainly contradicts it.` : "The subject line does not name any of these deals: pick the index only if the body clearly identifies one of them, otherwise -1.";
      const res = await client.messages.parse({
        model: "claude-sonnet-5",
        max_tokens: 500,
        system: `An investor (LP) emailed RJL Capital Advisors, a real estate capital advisor that has sent them the deals listed under DEALS. Decide which deal the email is about (${known}) and extract what they asked for and where they stand on that deal. Only real requests; ignore pleasantries. If the email is an auto-reply or out-of-office, return no asks and stance unclear.\n\nHouse rules for progress reports (Settings > Data rules):\n${(await loadReportRules()).map((r) => "- " + r).join("\n")}`,
        messages: [{ role: "user", content: `DEALS:\n${list}\n\nFrom ${a.company?.name} (${[a.contact?.firstName, a.contact?.lastName].filter(Boolean).join(" ")}), subject "${a.subject ?? ""}":\n\n${body}` }],
        output_config: { format: zodOutputFormat(Out) },
      });
      parsed = res.parsed_output;
    } catch (e) {
      console.error("LP ask read failed", a.externalId, String(e).slice(0, 300));
      parsed = null;
    }
    if (parsed && !dealId) dealId = candidates[parsed.dealIndex]?.id ?? null;
    if (!dealId) {
      await prisma.lpAskScan.upsert({ where: { externalId: a.externalId! }, create: { externalId: a.externalId!, result: parsed ? "other-deal" : "error" }, update: { result: parsed ? "other-deal" : "error", scannedAt: new Date() } }).catch(() => {});
      continue;
    }
    await prisma.lpAskScan.upsert({ where: { externalId: a.externalId! }, create: { externalId: a.externalId!, result: parsed ? `${parsed.asks.length} asks` : "error" }, update: { result: parsed ? `${parsed.asks.length} asks` : "error", scannedAt: new Date() } }).catch(() => {});
    // what they said about their own program ("too small for us", "not our market") goes to Data updates as a criteria proposal
    if (parsed && (parsed.stance === "pass" || parsed.note)) {
      const { proposeCriteriaChanges } = await import("@/lib/criteria-proposals");
      await proposeCriteriaChanges({ companyId: a.companyId!, contactId: a.contactId, text: body, source: "EMAIL", sourceRef: a.externalId }).catch(() => null);
    }
    if (!parsed) continue;
    // progress report: note + status
    const dateTag = a.occurredAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
    // the firm's rows: by firm, by the sender, and by the sender sitting on a colleague's row as an extra recipient (Oct 28, 2026: MLG's
    // Terry Wallen was on Nathan Clayberg's row as an extra; his pass made a second MLG row on St Rose Parkway instead of landing on it)
    let reportRows = await prisma.dealInvestor.findMany({ where: { dealId, OR: [{ contact: { companyId: a.companyId! } }, ...(a.contactId ? [{ contactId: a.contactId }, { extraContactIds: { contains: `"${a.contactId}"` } }] : [])] } });
    if (!reportRows.length && a.contactId) {
      // the firm answered a deal email but was never put on the report (sent by hand): add it as Deal Sent first, but only a
      // capital source, only from a recent email, and never a firm someone took off this report or the sponsor struck from the
      // letter (Jonathan, Oct 12, 2026: MORVAY USA, a sponsor on another deal, was put on Shallow Bay from its own August emails
      // after Mike Chernine had erased it from the list)
      const firm = await prisma.company.findUnique({ where: { id: a.companyId! }, select: { roles: true } });
      const capital = /Investor|Lender/i.test(firm?.roles ?? "");
      const fresh = Date.now() - a.occurredAt.getTime() < LOOKBACK_DAYS * DAY;
      const firmPeople = (await prisma.contact.findMany({ where: { companyId: a.companyId! }, select: { id: true } })).map((p) => p.id);
      const removed = await prisma.trackerRemoval.findFirst({ where: { dealId, contactId: { in: firmPeople } }, select: { id: true } }).catch(() => null);
      const dealDet = (await prisma.deal.findUnique({ where: { id: dealId }, select: { details: true } }))?.details;
      const struck = ((): boolean => { try { return ((JSON.parse(dealDet || "{}").engagementStruck ?? []) as { companyId: string | null }[]).some((s) => s.companyId === a.companyId); } catch { return false; } })();
      if (capital && fresh && !removed && !struck && !(await isSponsorSide(dealId, a.contactId))) await prisma.dealInvestor.create({ data: { dealId, contactId: a.contactId, status: 2, updatedAt: a.occurredAt } }).catch(() => null);
      reportRows = await prisma.dealInvestor.findMany({ where: { dealId, contactId: a.contactId } });
      if (!reportRows.length) continue; // not added: nothing on the report to move
    }
    // Rule: a real reply from an LP means they are looking at it. Confirming receipt is Taking a look, not Sent awaiting
    // response. Only an auto-reply or out-of-office leaves the status alone.
    const autoReply = /^(?:\s*(?:re|fw|fwd)\s*:\s*)*(automatic reply|auto-?reply|autoreply|out of (?:the )?office)/i.test(a.subject ?? "") || /^\s*(i am|i'm) (currently )?out of (the )?office/i.test(body);
    // "please unsubscribe": a pass on the report, and the person is never emailed again (Jonathan, Oct 29, 2026)
    const unsub = !autoReply && asksToUnsubscribe(body);
    if (unsub && a.contactId) await prisma.contact.update({ where: { id: a.contactId }, data: { unsubscribed: true } }).catch(() => null);
    // "please remove Dana from all emails": the colleague named is never emailed again either (Nov 12, 2026)
    if (!autoReply && a.companyId) {
      const askedOff = colleaguesAskedOff(body);
      if (askedOff.length) {
        const firm = await prisma.contact.findMany({ where: { companyId: a.companyId, unsubscribed: false, ...(a.contactId ? { NOT: { id: a.contactId } } : {}) }, select: { id: true, firstName: true, lastName: true, email: true } });
        for (const p of contactsNamed(askedOff, firm)) {
          await prisma.contact.update({ where: { id: p.id }, data: { unsubscribed: true } }).catch(() => null);
          await logActivity({ type: "NOTE", body: `Unsubscribed: ${a.contact?.firstName ?? "their colleague"} asked that ${[p.firstName, p.lastName].filter(Boolean).join(" ") || p.email} be taken off our emails (${a.occurredAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" })}).`, contactId: p.id, companyId: a.companyId, dealId }).catch(() => null);
        }
      }
    }
    const newStatus = unsub || parsed.stance === "pass" ? 8 : parsed.stance === "interested" ? 5 : autoReply ? null : 4;
    // "looping in Sarah": colleagues at the LP's firm on the reply join the row (and the CRM), so the next email reaches them too
    const loopedIn = await loopInColleagues(a.companyId!, a.company?.domain ?? null, a.contactId, [...(meta.to ?? []), ...(meta.cc ?? [])]).catch(() => [] as string[]);
    // A note is written only on the deal it is about. If the LP's words name a different deal the firm is on
    // (its property or its city) and not this one, the note stays off this report; the status still moves.
    // "tomorrow" and "Monday" become calendar dates as of the email (Oct 19, 2026: a report read "Schedule a call tomorrow or Monday (Oct 8)")
    const { absoluteDates } = await import("@/lib/dates-absolute");
    parsed.asks = parsed.asks.map((x) => absoluteDates(x, a.occurredAt));
    parsed.note = absoluteDates(parsed.note ?? "", a.occurredAt);
    const noteText = stripDashes(parsed.note ?? "").trim();
    const here = candidates.find((x) => x.id === dealId);
    const names = (x: { propertyName: string | null; name: string; city: string | null }) => [x.propertyName ?? x.name, x.city].filter((w): w is string => Boolean(w && w.trim().length >= 5)).map((w) => w.toLowerCase());
    const mentionsHere = here ? names(here).some((w) => noteText.toLowerCase().includes(w)) : false;
    const mentionsOther = candidates.filter((x) => x.id !== dealId).some((x) => names(x).some((w) => noteText.toLowerCase().includes(w)));
    const noteForThisDeal = noteText && !(mentionsOther && !mentionsHere) ? noteText : "";
    // what they asked the sponsor for belongs on the report too (Corebridge's nine questions had no note of their own, Sep 22)
    const askLine = parsed.asks.length && parsed.stance !== "pass" ? `Requested: ${parsed.asks.map((x) => stripDashes(x).replace(/\.$/, "")).join("; ")}` : "";
    // an acknowledgement alone ("thanks, received") is not a note; the requests still are (Corebridge, Sep 22)
    const substantive = noteForThisDeal && !/^(confirmed receipt|acknowledged|received|thanks?)\b/i.test(noteForThisDeal) ? noteForThisDeal.replace(/\.$/, "") : "";
    for (const r of reportRows) {
      const cleaned = [substantive, askLine].filter(Boolean).join(". ");
      const note = cleaned ? `${cleaned} (${dateTag})` : null;
      const extras = new Set<string>([...(r.extraContactIds ? (JSON.parse(r.extraContactIds) as string[]) : []), ...loopedIn.filter((id) => id !== r.contactId)]);
      // a pass always lands, whatever the row said before (MLG passed after an intro call and the row stayed at Intro Made, Sep 22);
      // other stances only move a row forward and never past Intro Made
      const moves = newStatus != null && (newStatus === 8 ? r.status !== 8 : newStatus > r.status && r.status < 6);
      const mergedNote = note ? mergeNote(r.note, note) : r.note;
      const finalNote = moves && newStatus === 8 ? passReasonOnly(mergedNote) : mergedNote;
      if (moves && newStatus === 8 && finalNote !== mergedNote) await prisma.activity.create({ data: { type: "NOTE", dealId, contactId: r.contactId, body: `Report notes before the pass (kept off the report): ${mergedNote}` } }).catch(() => null);
      await prisma.dealInvestor.update({ where: { id: r.id }, data: { ...(note ? { noteDate: a.occurredAt } : {}), ...(finalNote !== r.note ? { note: finalNote } : {}), ...(moves ? { status: newStatus } : {}), ...(loopedIn.length ? { extraContactIds: JSON.stringify([...extras]) } : {}), updatedAt: a.occurredAt } });
    }
    if (parsed.asks.length) {
      // anything the sponsor already told us (Questions answered on the ticket) gets surfaced with the ask
      const { factsFor } = await import("@/lib/deal-knowledge");
      const answered: { ask: string; answer: string }[] = [];
      for (const ask of parsed.asks) {
        const hit = (await factsFor(dealId, ask, 1))[0];
        if (hit) answered.push({ ask, answer: hit.answer });
      }
      out.push({ dealId, lpCompanyId: a.companyId!, lpName: a.company!.name, asks: parsed.asks, answered, note: parsed.note, stance: parsed.stance, messageId: a.externalId!, contactId: a.contactId, at: a.occurredAt });
    }
  }
  return out;
}


/** People at the LP's firm on the reply who are not the sender: known ones are returned, new ones are created under the firm. */
async function loopInColleagues(companyId: string, domain: string | null, senderContactId: string | null, parties: { address: string; name?: string }[]): Promise<string[]> {
  const out: string[] = [];
  const dom = domain?.toLowerCase() ?? null;
  for (const p of parties) {
    const email = p.address?.toLowerCase();
    if (!email || /@(rjlcapadvisors|rjlequities)\.com$/i.test(email)) continue;
    if (dom && !email.endsWith(`@${dom}`)) continue;
    if (!dom) continue;
    const existing = await prisma.contact.findUnique({ where: { email }, select: { id: true, companyId: true, roles: true } });
    if (existing) {
      if (existing.id !== senderContactId) out.push(existing.id);
      if (!existing.companyId) await prisma.contact.update({ where: { id: existing.id }, data: { companyId, roles: JSON.stringify(await inheritRoles(parseList(existing.roles), companyId)) } }).catch(() => null);
      continue;
    }
    const parts = (p.name ?? "").replace(/["']/g, "").split(/\s+/).filter(Boolean);
    const created = await prisma.contact.create({ data: { email, firstName: parts[0] ?? null, lastName: parts.slice(1).join(" ") || null, companyId, roles: JSON.stringify(await inheritRoles([], companyId)) } }).catch(() => null);
    if (created) out.push(created.id);
  }
  return out;
}
