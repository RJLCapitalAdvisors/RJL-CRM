import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { PageHeader, Empty } from "@/components/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { blastSummaries, kickBlasts } from "@/lib/blasts";

export const metadata = { title: "Previous blasts" };

export const dynamic = "force-dynamic";

const tone: Record<string, string> = {
  DRAFT: "bg-cream text-ink border-line",
  SCHEDULED: "bg-sky-50 text-ink border-sky",
  SENDING: "bg-sky text-ink border-sky",
  IN_PROGRESS: "bg-sky-50 text-ink border-sky",
  SENT: "bg-emerald-100 text-emerald-900 border-emerald-200",
  PARTIAL: "bg-amber-100 text-amber-900 border-amber-200",
};
const word: Record<string, string> = { DRAFT: "Draft", SCHEDULED: "Scheduled", SENDING: "Sending", IN_PROGRESS: "In progress", SENT: "Sent", PARTIAL: "Part way" };

/**
 * Previous blasts (Jonathan, Dec 10, 2026: "see previous email blasts that I've done and check in on the stats from them"):
 * every blast with where it stands and its numbers; the name opens its own page. Numbers come from `blastSummaries`, the same
 * ones its page shows. The one-at-a-time deal sends of the old send page are listed under them when there are any.
 */
export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Email blasts in the sidebar opens straight onto a new blast; this list is "Previous blasts" under it (?list=1)
  const sp = await searchParams;
  if (sp.list === undefined) redirect("/campaigns/new");
  kickBlasts();
  const [campaigns, stats] = await Promise.all([
    prisma.campaign.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, mode: true, status: true, roleFilter: true, createdAt: true, sentAt: true, scheduledAt: true, followUpDays: true, deal: { select: { id: true, name: true, propertyName: true } }, template: { select: { name: true } }, _count: { select: { recipients: true } } },
    }),
    blastSummaries(),
  ]);
  const blasts = campaigns.filter((c) => c.mode === "BLAST");
  const others = campaigns.filter((c) => c.mode !== "BLAST");
  const n = (x: number) => x.toLocaleString("en-US");
  const pct = (x: number, of: number) => (of > 0 && x > 0 ? ` (${((x / of) * 100).toFixed(x / of < 0.1 ? 1 : 0)}%)` : "");

  return (
    <>
      <PageHeader
        title="Previous blasts"
        subtitle="Every email blast, where it stands and its numbers. Open one for its page."
        actions={
          <Link href="/campaigns/new" className="btn-primary">
            New email blast
          </Link>
        }
      />
      <div className="space-y-8 px-8 py-6">
        {blasts.length === 0 ? (
          <Empty>
            No blast yet. <strong>New email blast</strong> starts one.
          </Empty>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-paper">
            <table className="table w-full">
              <thead>
                <tr>
                  <th>Blast</th>
                  <th>Status</th>
                  <th>When</th>
                  <th className="text-right">Recipients</th>
                  <th className="text-right">Sent</th>
                  <th className="text-right" title="People who have written to us since their copy went out. Automatic replies (out of office) are not counted.">
                    Replied
                  </th>
                  <th className="text-right">Bounced</th>
                  <th className="text-right">Unsubscribed</th>
                  <th className="text-right" title="Follow-up emails sent to people who had not replied">
                    Follow-ups
                  </th>
                  <th className="text-right">Still to go</th>
                </tr>
              </thead>
              <tbody>
                {blasts.map((c) => {
                  const s = stats.get(c.id);
                  const reached = (s?.sent ?? 0) + (s?.bounced ?? 0);
                  return (
                    <tr key={c.id}>
                      <td>
                        <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">
                          {c.name}
                        </Link>
                        <div className="text-xs text-muted">
                          {c.roleFilter ?? "Everyone"}
                          {c.followUpDays ? ` · follow-up on day ${c.followUpDays.split(",").join(" and ")}` : ""}
                        </div>
                      </td>
                      <td>
                        <span className={`chip border ${tone[c.status] ?? tone.DRAFT}`}>{word[c.status] ?? c.status}</span>
                      </td>
                      <td className="whitespace-nowrap text-muted">{c.sentAt ? fmtDateTime(c.sentAt) : c.status === "SCHEDULED" && c.scheduledAt ? `for ${fmtDateTime(c.scheduledAt)}` : `made ${fmtDate(c.createdAt)}`}</td>
                      <td className="whitespace-nowrap text-right">{n(s?.total ?? 0)}</td>
                      <td className="whitespace-nowrap text-right">{n(s?.sent ?? 0)}</td>
                      <td className="whitespace-nowrap text-right">
                        {n(s?.replied ?? 0)}
                        <span className="text-xs text-muted">{pct(s?.replied ?? 0, s?.sent ?? 0)}</span>
                      </td>
                      <td className="whitespace-nowrap text-right">
                        {n(s?.bounced ?? 0)}
                        <span className="text-xs text-muted">{pct(s?.bounced ?? 0, reached)}</span>
                      </td>
                      <td className="whitespace-nowrap text-right">
                        {n(s?.unsubscribed ?? 0)}
                        <span className="text-xs text-muted">{pct(s?.unsubscribed ?? 0, s?.sent ?? 0)}</span>
                      </td>
                      <td className="whitespace-nowrap text-right">{n(s?.followUps ?? 0)}</td>
                      <td className="whitespace-nowrap text-right">{n((s?.pending ?? 0) + (s?.held ?? 0) + (s?.failed ?? 0))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {others.length > 0 && (
          <div>
            <h2 className="mb-2 text-sm font-semibold">One-at-a-time deal sends</h2>
            <div className="overflow-hidden rounded-lg border border-line bg-paper">
              <table className="table w-full">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Deal</th>
                    <th>Audience</th>
                    <th>Status</th>
                    <th className="text-right">Recipients</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {others.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">
                          {c.name}
                        </Link>
                        <div className="text-xs text-muted">{c.template?.name}</div>
                      </td>
                      <td>
                        {c.deal && (
                          <Link href={`/deals/${c.deal.id}`} className="hover:underline">
                            {c.deal.propertyName ?? c.deal.name}
                          </Link>
                        )}
                      </td>
                      <td>{c.roleFilter ?? "All roles"}</td>
                      <td>
                        <span className={`chip border ${tone[c.status] ?? tone.DRAFT}`}>{word[c.status] ?? c.status.replace("_", " ")}</span>
                      </td>
                      <td className="whitespace-nowrap text-right">{n(c._count.recipients)}</td>
                      <td className="whitespace-nowrap text-muted">{fmtDate(c.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
