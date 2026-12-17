import { claude, failure } from "@/lib/claude";
import { isoDay } from "@/lib/format";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ACTIVE_STAGES } from "@/lib/taxonomy";
import { investorLabel } from "@/lib/tracker";

/**
 * Deal momentum: where is a deal stuck waiting on somebody?
 *   SPONSOR_ITEMS  we asked the sponsor for something and have not heard back
 *   INTRO          an intro was made and one side is slow to set up the call
 *   ACTION         an action item from a call is still open
 * The email log gives us the threads; Claude reads the last few messages of each and says who owes whom.
 * Results are cached in Momentum rows and only re-read when the thread has a newer message.
 */

const DAY = 86_400_000;
const QUIET_DAYS = 2;
const INTERNAL = /@(rjlcapadvisors|rjlequities)\.com$/i;

const Read = z.object({
  waitingOn: z.enum(["sponsor", "lp", "us", "nobody"]).describe("Who owes the next move. 'us' means RJL owes a reply; 'nobody' when the thread is resolved or purely informational."),
  summary: z.string().describe("One short line, analyst tone, naming what is outstanding, e.g. 'Rent roll and T12 requested Aug 26; no reply' or 'Call times proposed to LP Sep 2; awaiting their pick'. Empty if nobody."),
});

type Thread = { subject: string | null; direction: string | null; occurredAt: Date; body: string | null; from: string; externalId: string | null; contactId: string | null };

async function readThread(kind: "sponsor" | "intro", dealName: string, party: string, msgs: Thread[]) {
  const client = claude("deal-momentum");
  const text = msgs
    .slice(-6)
    .map((m) => `[${isoDay(m.occurredAt)}] ${m.direction === "OUTBOUND" ? "RJL" : party} (${m.from}): ${m.subject ?? ""}\n${(m.body ?? "").slice(0, 600)}`)
    .join("\n\n");
  const res = await client.messages.parse({
    model: "claude-sonnet-5",
    max_tokens: 400,
    system:
      kind === "sponsor"
        ? "You read the recent emails between RJL Capital Advisors (a real estate capital advisor) and a deal sponsor. Decide whether RJL is waiting on the sponsor for something (documents, answers, a model, a decision), whether RJL owes the sponsor a reply, or whether nothing is outstanding. Previews may be truncated; judge from what is there."
        : "You read recent emails after RJL Capital Advisors introduced an investor (LP) to a deal sponsor. Decide who is slow: the LP (owes times/response), the sponsor (owes times/response), RJL, or nobody (call set or thread resolved). Previews may be truncated.",
    messages: [{ role: "user", content: `Deal: ${dealName}\nCounterparty: ${party}\n\n${text}` }],
    output_config: { format: zodOutputFormat(Read) },
  });
  return res.parsed_output;
}

async function upsert(dealId: string, kind: string, party: string, dataIn: { companyId?: string | null; contactId?: string | null; summary: string; waitingSince: Date; lastMessageId?: string | null }) {
  const data = { ...dataIn, summary: (await import("@/lib/dates-absolute")).absoluteDates(dataIn.summary, new Date()) }; // calendar dates, never "tomorrow" (Oct 19, 2026)
  const existing = await prisma.momentum.findUnique({ where: { dealId_kind_party: { dealId, kind, party } } });
  if (existing?.status === "DISMISSED" && existing.lastMessageId === (data.lastMessageId ?? null)) return; // he dismissed this exact state
  if (existing?.status === "DONE" && existing.lastMessageId && existing.lastMessageId === (data.lastMessageId ?? null)) return; // handled and sent; nothing new since
  await prisma.momentum.upsert({ where: { dealId_kind_party: { dealId, kind, party } }, create: { dealId, kind, party, status: "OPEN", ...data }, update: { ...data, status: "OPEN" } });
}

async function close(dealId: string, kind: string, party: string) {
  await prisma.momentum.updateMany({ where: { dealId, kind, party, status: "OPEN" }, data: { status: "DONE" } });
}

/**
 * Claude read the thread and nobody is being waited on: remember that against the thread's latest email, so the same emails are
 * not read again until a newer one arrives (Jonathan, Nov 23, 2026: deal momentum was most of the Claude bill). Until now only a
 * "waiting" verdict was kept, so every other thread, about seventy of them, was re-read on every refresh, some twenty times a day.
 * An open item closes; a dismissed one stays dismissed; with no row yet, a closed one is written to hold the marker.
 */
async function settled(dealId: string, kind: string, party: string, at: { companyId?: string | null; contactId?: string | null; waitingSince: Date; lastMessageId: string | null }) {
  const existing = await prisma.momentum.findUnique({ where: { dealId_kind_party: { dealId, kind, party } }, select: { id: true, status: true } });
  if (existing) await prisma.momentum.update({ where: { id: existing.id }, data: { lastMessageId: at.lastMessageId, ...(existing.status === "OPEN" ? { status: "DONE" } : {}) } });
  else await prisma.momentum.create({ data: { dealId, kind, party, companyId: at.companyId ?? null, contactId: at.contactId ?? null, summary: "", waitingSince: at.waitingSince, lastMessageId: at.lastMessageId, status: "DONE" } });
}

/** The latest forty emails matching, oldest first. (Asking for the first forty oldest-first read a busy sponsor's thread as it stood weeks ago.) */
async function latestEmails(where: Record<string, unknown>) {
  const rows = await prisma.activity.findMany({ where: { ...where, type: "EMAIL" }, orderBy: { occurredAt: "desc" }, take: 40, select: { subject: true, direction: true, occurredAt: true, body: true, meta: true, externalId: true, contactId: true } });
  return rows.reverse();
}

/** Two wordings of one ask ("Roof age and last repair dates" / "Roof age / when the last time these were repaired"): same after normalizing, one inside the other, or most words shared. */
export function sameAsk(a: string, b: string): boolean {
  const STOP = new Set(["the", "a", "an", "and", "or", "of", "for", "to", "in", "on", "at", "is", "are", "what", "how", "which", "with", "per", "list", "provide", "confirm", "clarify", "please"]);
  const words = (x: string) => new Set(x.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 2 && !STOP.has(w)));
  const ka = [...words(a)], kb = [...words(b)];
  if (!ka.length || !kb.length) return false;
  const na = ka.join(" "), nb = kb.join(" ");
  if (na === nb) return true;
  if ((na.includes(nb) && kb.length >= 3) || (nb.includes(na) && ka.length >= 3)) return true;
  const shared = ka.filter((w) => kb.includes(w)).length;
  return shared / Math.min(ka.length, kb.length) >= 0.7 && shared >= 2;
}

/** The asks an LP_ASK item carries: outstanding ones, and the ones already answered from the ticket. */
export function parseAsks(summary: string | null): { asks: string[]; answered: string[] } {
  if (!summary) return { asks: [], answered: [] };
  const [open, done] = summary.replace(/^.*?asks:\s*/, "").split(/\s*\|\s*Already on the ticket:\s*/);
  const clean = (x: string) => x.replace(/^\s*\|?\s*(Already on the ticket:\s*)+/i, "").trim();
  return { asks: (open ?? "").split(";").map(clean).filter((x) => x && !/^already on the ticket/i.test(x)), answered: (done ?? "").split(" / ").map(clean).filter(Boolean) };
}
/**
 * The dashboard's view of a momentum item, at most eight lines (Jonathan, Oct 12, 2026: "too wordy"). An LP ask shows the open asks
 * as short bullets (at most five, each cut to one line) and a count of the asks the ticket already answers, never the answers
 * themselves; anything else shows its summary cut to the same length. The full text stays on hover.
 */
export function momentumLines(kind: string, summary: string | null): { lines: string[]; more: string | null } {
  const short = (x: string, n = 90) => (x.length > n ? `${x.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : x);
  const key = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (kind === "LP_ASK") {
    const { asks, answered } = parseAsks(summary);
    const answeredKeys = new Set(answered.map((a) => key(a.split(" -> ")[0])));
    const open = asks.filter((a, i) => !answeredKeys.has(key(a)) && asks.findIndex((b) => key(b) === key(a)) === i);
    const done = answered.filter((a, i) => answered.findIndex((b) => key(b.split(" -> ")[0]) === key(a.split(" -> ")[0])) === i).length;
    const lines = open.slice(0, 5).map((a) => `• ${short(a)}`);
    const extra = open.length - lines.length;
    const tail = [extra > 0 ? `+${extra} more ask${extra === 1 ? "" : "s"}` : null, done ? `${done} already answered on the ticket` : null].filter(Boolean).join(" · ");
    return { lines: lines.length ? lines : ["Nothing open: the ticket answers everything asked"], more: tail || null };
  }
  const text = (summary ?? "").replace(/\s+/g, " ").trim();
  return { lines: text ? [short(text, 360)] : [], more: null };
}

/** Earlier open asks plus the new ones (no repeats); an ask now answered from the ticket moves to the answered list. */
export function mergeAsks(existingSummary: string | null, asks: string[], answered: { ask: string; answer: string }[]): { asks: string[]; answered: string[] } {
  const prev = parseAsks(existingSummary);
  const key = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const answeredKeys = new Set(answered.map((a) => key(a.ask)));
  const out: string[] = [];
  for (const a of [...prev.asks, ...asks]) if (!answeredKeys.has(key(a)) && !out.some((o) => key(o) === key(a))) out.push(a);
  const done = [...prev.answered, ...answered.map((x) => `${x.ask} -> ${x.answer.slice(0, 120)}`)].filter((x, i, arr) => arr.findIndex((y) => key(y) === key(x)) === i);
  return { asks: out, answered: done };
}

export async function refreshMomentum(): Promise<{ checked: number; open: number }> {
  if (!process.env.ANTHROPIC_API_KEY) return { checked: 0, open: 0 };
  // deals sponsors mentioned in email but never sent become "Deal Mentioned" tickets first
  await import("@/lib/mentions").then((m) => m.detectMentionedDeals()).catch(() => ({ threads: 0, created: [] }));
  // sponsor answers and engagement confirmations that arrived in team mailboxes
  await import("@/lib/engagement").then((m) => m.syncEngagementDrafts()).catch(() => 0);
  await import("@/lib/sponsor-replies").then((m) => m.processSponsorReplies()).catch(() => null);
  const now = Date.now();
  const deals = await prisma.deal.findMany({
    where: { stage: { in: [...ACTIVE_STAGES] }, OR: [{ hubspotId: null }, { stage: { notIn: ["Deal Received", "Deal Mentioned"] } }, { investors: { some: {} } }] },
    include: { sponsorCompany: { select: { id: true, name: true } }, investors: { where: { status: 6 }, include: { contact: { include: { company: { select: { id: true, name: true } } } } } } },
  });
  let checked = 0;
  // a read that failed (Claude down, out of credits) decides nothing: the item stays as it was and the thread is read again next
  // time. It used to close the item. Out of credits ends the reading for this run, so a dry account is not asked a hundred times.
  let noCredits = false;
  const read = (kind: "sponsor" | "intro", dealName: string, party: string, thread: Thread[]) =>
    readThread(kind, dealName, party, thread).catch((e) => {
      if (failure(e).outOfCredits) noCredits = true;
      return null;
    });

  for (const d of deals) {
    const name = d.propertyName ?? d.name;

    // 1) sponsor: the latest thread with the sponsor company
    if (d.sponsorCompany) {
      const msgs = await latestEmails({ companyId: d.sponsorCompany.id, occurredAt: { gte: new Date(now - 90 * DAY) } });
      if (msgs.length) {
        const last = msgs[msgs.length - 1];
        const party = d.sponsorCompany.name;
        const existing = await prisma.momentum.findUnique({ where: { dealId_kind_party: { dealId: d.id, kind: "SPONSOR_ITEMS", party } } });
        const stale = now - last.occurredAt.getTime() >= QUIET_DAYS * DAY;
        if (!stale) await close(d.id, "SPONSOR_ITEMS", party);
        else if ((!existing || existing.lastMessageId !== last.externalId) && !noCredits) {
          checked++;
          const thread: Thread[] = msgs.slice(-6).map((m) => ({ ...m, from: (JSON.parse(m.meta ?? "{}").from?.address as string) ?? "" }));
          const r = await read("sponsor", name, party, thread);
          if (!r) {
            // no verdict: nothing changes
          } else if (r.waitingOn === "sponsor") await upsert(d.id, "SPONSOR_ITEMS", party, { companyId: d.sponsorCompany.id, contactId: last.contactId, summary: r.summary, waitingSince: last.occurredAt, lastMessageId: last.externalId });
          else await settled(d.id, "SPONSOR_ITEMS", party, { companyId: d.sponsorCompany.id, contactId: last.contactId, waitingSince: last.occurredAt, lastMessageId: last.externalId });
        }
      }
    }

    // 2) intros: LP rows at "Intro Made"
    for (const r of d.investors) {
      const lpCo = r.contact.company;
      const party = investorLabel(r.contact);
      const msgs = await latestEmails({ occurredAt: { gte: new Date(r.updatedAt.getTime() - 3 * DAY) }, OR: [{ dealId: d.id }, ...(lpCo ? [{ companyId: lpCo.id }] : []), { contactId: r.contactId }] });
      const last = msgs[msgs.length - 1];
      const since = last?.occurredAt ?? r.updatedAt;
      if (now - since.getTime() < QUIET_DAYS * DAY) {
        await close(d.id, "INTRO", party);
        continue;
      }
      const existing = await prisma.momentum.findUnique({ where: { dealId_kind_party: { dealId: d.id, kind: "INTRO", party } } });
      // these same emails were already read (a closed row included; only an intro with no emails at all is looked at again, which costs nothing)
      if (existing && existing.lastMessageId === (last?.externalId ?? null) && (existing.status !== "DONE" || msgs.length > 0)) continue;
      if (msgs.length && noCredits) continue;
      checked++;
      if (!msgs.length) {
        await upsert(d.id, "INTRO", party, { companyId: lpCo?.id, contactId: r.contactId, summary: `Intro made ${r.updatedAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}; no emails since`, waitingSince: r.updatedAt, lastMessageId: null });
        continue;
      }
      const thread: Thread[] = msgs.slice(-6).map((m) => ({ ...m, from: (JSON.parse(m.meta ?? "{}").from?.address as string) ?? "" }));
      const verdict = await read("intro", name, `${party} / ${d.sponsorName ?? "sponsor"}`, thread);
      if (!verdict) continue; // no verdict: nothing changes
      if (verdict.waitingOn !== "nobody" && verdict.waitingOn !== "us") await upsert(d.id, "INTRO", party, { companyId: lpCo?.id, contactId: r.contactId, summary: `${verdict.waitingOn === "lp" ? "LP" : "Sponsor"} slow: ${verdict.summary}`, waitingSince: last.occurredAt, lastMessageId: last.externalId });
      else await settled(d.id, "INTRO", party, { companyId: lpCo?.id, contactId: r.contactId, waitingSince: last.occurredAt, lastMessageId: last.externalId });
    }
  }

  // 3) a sponsor mentioned a deal and never sent it (mentions the sponsor promised to send, or that Jonathan logged himself)
  const mentionedAll = await prisma.deal.findMany({ where: { stage: "Deal Mentioned", updatedAt: { lte: new Date(now - QUIET_DAYS * DAY) } }, include: { sponsorCompany: { select: { id: true, name: true } } } });
  const mentioned = mentionedAll.filter((d) => {
    try {
      const det = JSON.parse(d.details || "{}") as { promised?: boolean; mentionedIn?: string };
      return det.mentionedIn ? det.promised !== false : true;
    } catch {
      return true;
    }
  });
  for (const d of mentioned) {
    const party = d.sponsorName ?? d.sponsorCompany?.name ?? "Sponsor";
    const last = d.sponsorCompany ? await prisma.activity.findFirst({ where: { companyId: d.sponsorCompany.id, type: "EMAIL" }, orderBy: { occurredAt: "desc" }, select: { externalId: true, contactId: true } }) : null;
    await upsert(d.id, "MENTIONED", party, { companyId: d.sponsorCompany?.id, contactId: last?.contactId, summary: `Mentioned ${d.updatedAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}; deal never sent`, waitingSince: d.updatedAt, lastMessageId: last?.externalId ?? null });
  }
  await prisma.momentum.updateMany({ where: { kind: "MENTIONED", status: "OPEN", NOT: { dealId: { in: mentioned.map((d) => d.id) } } }, data: { status: "DONE" } });

  // 3a) engagement letter sent and the sponsor has not answered in 18 hours
  const ENGAGEMENT_HOURS = 18;
  const letters = await prisma.deal.findMany({ where: { stage: "Engagement Letter Sent" }, include: { sponsorCompany: { select: { id: true, name: true } } } });
  const liveLetterDeals = new Set<string>();
  for (const d of letters) {
    let det: { engagementSentAt?: string; engagementDraftId?: string; engagementMailbox?: string } = {};
    try { det = JSON.parse(d.details || "{}"); } catch { /* ignore */ }
    if (!det.engagementSentAt) continue;
    const sentAt = new Date(det.engagementSentAt);
    if (now - sentAt.getTime() < ENGAGEMENT_HOURS * 3600_000) continue;
    const reply = d.sponsorCompanyId ? await prisma.activity.findFirst({ where: { companyId: d.sponsorCompanyId, type: "EMAIL", direction: "INBOUND", occurredAt: { gt: sentAt } }, select: { id: true } }) : null;
    if (reply) continue;
    liveLetterDeals.add(d.id);
    const party = d.sponsorName ?? d.sponsorCompany?.name ?? "Sponsor";
    let lastMessageId: string | null = null;
    if (det.engagementDraftId && det.engagementMailbox) {
      const { getMessage } = await import("@/lib/graph");
      lastMessageId = (await getMessage(det.engagementMailbox, det.engagementDraftId, "id,internetMessageId").catch(() => null))?.internetMessageId ?? null;
    }
    const sponsorContact = d.sponsorCompanyId ? await prisma.contact.findFirst({ where: { companyId: d.sponsorCompanyId, email: { not: null } }, orderBy: { lastActivityAt: "desc" }, select: { id: true } }) : null;
    await upsert(d.id, "ENGAGEMENT", party, { companyId: d.sponsorCompanyId, contactId: sponsorContact?.id ?? null, summary: `Engagement letter sent ${sentAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}; no reply from the sponsor`, waitingSince: sentAt, lastMessageId });
  }
  await prisma.momentum.updateMany({ where: { kind: "ENGAGEMENT", status: "OPEN", NOT: { dealId: { in: [...liveLetterDeals] } } }, data: { status: "DONE" } });

  // 3b) an LP asked the sponsor for something: goes to the top of the list, Handle drafts the request to the sponsor
  const { detectLpAsks } = await import("@/lib/lp-asks");
  for (const ask of await detectLpAsks().catch(() => [])) {
    const d = await prisma.deal.findUnique({ where: { id: ask.dealId }, select: { sponsorCompanyId: true, sponsorName: true } });
    // the firm's earlier asks stay on the list until the sponsor answers them: a scheduling note two days later
    // ("Tuesday 9:30 works") must not wipe Monday's seven questions
    const existing = await prisma.momentum.findUnique({ where: { dealId_kind_party: { dealId: ask.dealId, kind: "LP_ASK", party: ask.lpName } }, select: { summary: true, waitingSince: true } });
    // a pass wipes the slate: a firm that passed is owed nothing it asked for earlier, so only what the passing email
    // itself asks for (an intro call, say) stays; with nothing asked, the item closes
    const merged = ask.stance === "pass"
      ? { asks: ask.asks.filter((x, i, arr) => arr.findIndex((y) => y.toLowerCase().trim() === x.toLowerCase().trim()) === i), answered: parseAsks(existing?.summary ?? null).answered }
      : mergeAsks(existing?.summary ?? null, ask.asks, ask.answered);
    if (ask.stance === "pass" && !merged.asks.length) {
      if (existing) await close(ask.dealId, "LP_ASK", ask.lpName);
      continue;
    }
    if (!merged.asks.length && existing) continue; // nothing new asked and nothing outstanding: leave the item as it is
    await upsert(ask.dealId, "LP_ASK", ask.lpName, { companyId: d?.sponsorCompanyId ?? null, contactId: ask.contactId, summary: `${ask.lpName} asks: ${merged.asks.join("; ")}${merged.answered.length ? ` | Already on the ticket: ${merged.answered.join(" / ")}` : ""}`, waitingSince: ask.at, lastMessageId: ask.messageId });
  }

  // 3c) the sponsor answered an LP's questions: an item to pass the answers back to that LP
  await import("@/lib/sponsor-answers").then((m) => m.detectSponsorAnswers()).catch(() => ({ emails: 0, items: 0 }));
  // 3d) whatever the ticket has learned since (answers from any email or call, files) settles the asks that remain
  await import("@/lib/settle-asks").then((m) => m.settleAsksEverywhere()).catch(() => 0);

  // 4) open action items older than QUIET_DAYS (Fireflies will feed these once connected)
  const actions = await prisma.dealAction.findMany({ where: { done: false, createdAt: { lte: new Date(now - QUIET_DAYS * DAY) }, deal: { stage: { in: [...ACTIVE_STAGES] } } }, include: { deal: { select: { id: true, sponsorCompanyId: true, sponsorName: true } } } });
  for (const a of actions) await upsert(a.deal.id, "ACTION", a.text.slice(0, 120), { companyId: a.deal.sponsorCompanyId, summary: a.text, waitingSince: a.createdAt });
  await prisma.momentum.updateMany({ where: { kind: "ACTION", status: "OPEN", NOT: { party: { in: actions.map((a) => a.text.slice(0, 120)) } } }, data: { status: "DONE" } });

  const open = await prisma.momentum.count({ where: { status: "OPEN" } });
  return { checked, open };
}

export async function listMomentum(since?: Date) {
  const rows = await prisma.momentum.findMany({ where: { status: "OPEN", ...(since ? { waitingSince: { gte: since } } : {}) }, orderBy: { waitingSince: "asc" } });
  // a deal that is lost or closed takes its items off the board with it
  const deals = new Map((await prisma.deal.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.dealId))] }, stage: { in: [...ACTIVE_STAGES] } }, select: { id: true, name: true, propertyName: true } })).map((d) => [d.id, d]));
  // LP requests first (newest on top), then everything else oldest-waiting first
  const live = rows.map((r) => ({ ...r, deal: deals.get(r.dealId)! })).filter((r) => r.deal);
  // One matter, one item. The same party can surface several ways (an LP request, a sponsor item, an intro, a
  // "mentioned, never sent"): keep the most actionable one when they are about the same deal, or when one item
  // talks about the deal of the other (Sierra asking Marble to see Core & Main, and the Core & Main mention).
  const RANK: Record<string, number> = { SPONSOR_ANSWER: 0, LP_ASK: 0, SPONSOR_ITEMS: 1, ENGAGEMENT: 1, INTRO: 2, ACTION: 3, MENTIONED: 4 };
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\b(the|llc|group|capital|partners|club|inc)\b/g, " ").replace(/\s+/g, " ").trim();
  const dealWords = (d: { name: string; propertyName: string | null }) => norm(d.propertyName ?? d.name).split(" ").filter((w) => w.length > 3);
  const sameMatter = (x: (typeof live)[number], y: (typeof live)[number]) => {
    if (x.dealId === y.dealId) return true;
    const xw = dealWords(x.deal), yw = dealWords(y.deal);
    const xs = norm(`${x.summary} ${x.deal.propertyName ?? x.deal.name}`), ys = norm(`${y.summary} ${y.deal.propertyName ?? y.deal.name}`);
    if ((yw.length > 0 && yw.filter((w) => xs.includes(w)).length >= Math.ceil(yw.length * 0.6)) || (xw.length > 0 && xw.filter((w) => ys.includes(w)).length >= Math.ceil(xw.length * 0.6))) return true;
    // the two summaries tell the same story (same party, same dates, same ask): an intro item and a sponsor item written about one exchange
    const dates = (t: string) => new Set((t.toLowerCase().match(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/g) ?? []).map((d) => d.replace(/[a-z]+/, (m) => m.slice(0, 3)).replace(/\.\s+/, " ").replace(/\s+/g, " ")));
    const dx = dates(x.summary), dy = dates(y.summary);
    if (dx.size && [...dx].some((d) => dy.has(d))) return true;
    const A = new Set(norm(x.summary).split(" ").filter((w) => w.length > 3)), B = new Set(norm(y.summary).split(" ").filter((w) => w.length > 3));
    let hit = 0;
    for (const w of A) if (B.has(w)) hit++;
    return A.size > 4 && B.size > 4 && hit / Math.min(A.size, B.size) >= 0.5;
  };
  const kept: typeof live = [];
  for (const r of [...live].sort((a, b) => (RANK[a.kind] ?? 9) - (RANK[b.kind] ?? 9) || a.waitingSince.getTime() - b.waitingSince.getTime())) {
    // a "mentioned, never sent" item is redundant once anything else is open on that deal, whoever the party
    if (r.kind === "MENTIONED" && live.some((o) => o.dealId === r.dealId && o.kind !== "MENTIONED")) continue;
    if (kept.some((k) => norm(k.party) === norm(r.party) && sameMatter(k, r))) continue;
    kept.push(r);
  }
  // LP requests first (newest on top), then everything else oldest-waiting first
  const top = (k: string) => k === "LP_ASK" || k === "SPONSOR_ANSWER";
  return kept.sort((a, b) => (top(a.kind) === top(b.kind) ? (top(a.kind) ? b.waitingSince.getTime() - a.waitingSince.getTime() : a.waitingSince.getTime() - b.waitingSince.getTime()) : top(a.kind) ? -1 : 1));
}

export const isInternal = (addr: string) => INTERNAL.test(addr);
