import Link from "next/link";
import { ClaudeMark } from "@/components/claude-mark";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { engagementGroups } from "@/lib/send-deal";
import { AgreedGroups } from "./agreed-groups";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await prisma.deal.findUnique({ where: { id }, select: { name: true, propertyName: true } });
  return { title: `Agreed groups ${d ? d.propertyName ?? d.name : ""}` };
}

export const dynamic = "force-dynamic";

/** Agreed groups: the step between the engagement letter and sending the deal. */
export default async function AgreedGroupsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const deal = await prisma.deal.findUnique({ where: { id }, select: { id: true, name: true, propertyName: true, stage: true, details: true, sponsorName: true } });
  if (!deal) notFound();
  const name = deal.propertyName ?? deal.name;
  const groups = (await engagementGroups(deal.id)).filter((g) => g.companyId).map((g) => ({ companyId: g.companyId, name: g.name, status: g.status }));
  const details = ((): Record<string, unknown> => {
    try {
      return JSON.parse(deal.details || "{}");
    } catch {
      return {};
    }
  })();
  const struck = (details.engagementStruck as { name: string; companyId: string | null; how: string; at: string; by: string | null }[] | undefined) ?? [];
  // on the letter and not on this list (a firm with nobody on file gets no row): shown, never dropped quietly (Dec 28, 2026)
  const letterIds = (details.engagementGroupIds as string[] | undefined) ?? [];
  const letterNames = (details.engagementGroups as string[] | undefined) ?? [];
  const here = new Set([...groups.map((g) => g.companyId), ...struck.map((s) => s.companyId ?? "")]);
  const hereNames = new Set([...groups.map((g) => g.name), ...struck.map((s) => s.name)]);
  const onLetter = letterIds.length || letterNames.length ? await prisma.company.findMany({ where: letterIds.length ? { id: { in: letterIds.filter((x) => !here.has(x)) } } : { name: { in: letterNames.filter((n) => !hereNames.has(n)) } }, select: { id: true, name: true, contacts: { where: { email: { not: null }, departedAt: null, unsubscribed: false }, select: { id: true }, take: 1 } } }) : [];
  const missing = onLetter.filter((c) => !here.has(c.id) && !hereNames.has(c.name));
  // one taken off the report by hand is not missing
  const byHand = missing.length ? new Set((await prisma.contact.findMany({ where: { id: { in: (await prisma.trackerRemoval.findMany({ where: { dealId: deal.id }, select: { contactId: true } })).map((r) => r.contactId) } }, select: { companyId: true } })).map((c) => c.companyId)) : new Set<string | null>();
  const offList = missing.filter((c) => !byHand.has(c.id)).map((c) => ({ name: c.name, nobody: c.contacts.length === 0 })).sort((a, b) => a.name.localeCompare(b.name));
  const confirmedAt = typeof details.engagementConfirmedAt === "string" ? details.engagementConfirmedAt : null;
  const confirmedBy = typeof details.engagementConfirmedBy === "string" ? details.engagementConfirmedBy : null;
  const signed = deal.stage !== "Engagement Letter Sent" && groups.length > 0 && !["Deal Mentioned", "Deal Received", "Deal Underwritten"].includes(deal.stage);
  return (
    <>
      <PageHeader
        title={`Agreed groups · ${name}`}
        subtitle={`${deal.stage}${deal.sponsorName ? ` · ${deal.sponsorName}` : ""} · ${groups.length} groups on the deal${struck.length ? `, ${struck.length} struck` : ""}`}
        actions={
          <>
            <Link href={`/investors?dealId=${deal.id}&mode=engagement`} className="btn-secondary">
              Engagement letter
              <ClaudeMark />
            </Link>
            <Link href={`/deals/${deal.id}/send`} className="btn-primary">
              Send deal
            </Link>
            <Link href={`/deals/${deal.id}`} className="btn-secondary">
              Back to deal
            </Link>
          </>
        }
      />
      <AgreedGroups dealId={deal.id} groups={groups} struck={struck} offList={offList} confirmed={confirmedAt ? { at: confirmedAt, by: confirmedBy } : null} signed={signed} />
    </>
  );
}
