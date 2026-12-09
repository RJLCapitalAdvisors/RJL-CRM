import { PageHeader } from "@/components/ui";
import { loadDistConfig, loadDistRecords, mayOpenDistributions } from "@/lib/distribution-access";
import { DistributionCalculator } from "./calculator";

export const metadata = { title: "Distribution calculator" };
export const dynamic = "force-dynamic";

/** Type a deal's total distribution; see what each class and each investor is paid (src/lib/distribution.ts has the rules). */
export default async function DistributionsPage() {
  if (!(await mayOpenDistributions())) {
    return (
      <>
        <PageHeader title="Distribution calculator" />
        <div className="px-8 py-6 text-sm text-muted">This page is Jonathan&apos;s. Sign in with his account to open it.</div>
      </>
    );
  }
  const [config, records] = await Promise.all([loadDistConfig(), loadDistRecords()]);
  // today in New York, as a plain date, for the "paid on" box
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  return (
    <>
      <PageHeader title="Distribution calculator" subtitle="Type the total; each class and each investor's payment is worked out the way the investor portal pays it." />
      <div className="px-6 py-5">
        {config.deals.length ? <DistributionCalculator deals={config.deals} records={records} today={today} /> : <div className="text-sm text-muted">No deals are set up yet.</div>}
      </div>
    </>
  );
}
