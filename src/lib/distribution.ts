/**
 * The distribution calculator (Jonathan, Dec 9, 2026): type a deal's total distribution and get what each class and each investor
 * is paid. Pure; the setup (classes, investors, shares, fees) is data, kept in Setting `distributionCalc`.
 *
 * The rules were read off four paid distributions in the investor portal and reproduce every payment in them to the cent:
 *  1. The total is split between the classes by each class's percent, in whole dollars (the portal's class totals were all whole
 *     dollars). Leftover dollars go to the classes with the largest fractions, so the class totals always add back to the total.
 *  2. A class with a management fee pays that percent of its total to the fee's recipient first.
 *  3. What is left is paid on the amount each investor has in the class: a rate per dollar invested, cut at 8 decimals, times the
 *     investor's amount, rounded DOWN to the cent. The few cents this leaves are not paid out (the portal shows 8,758.95 paid on
 *     a class total of 8,759).
 * Money is whole cents throughout; BigInt keeps the multiplications exact.
 */
export type DistInvestor = { name: string; position?: string; invested: number };
export type DistClass = { name: string; percent: number; feePct: number; feeTo?: string; feePosition?: string; investors: DistInvestor[] };
export type DistDeal = { id: string; name: string; classes: DistClass[]; example?: number };
export type DistConfig = { deals: DistDeal[] };

export const DIST_KEY = "distributionCalc";

const big = (n: number, scale: number) => BigInt(Math.round(n * scale));

/** "13,315" or "$13,315.50" as cents; null when it is not an amount. */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
export const money = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const percentText = (p: number, places = 3) => `${p.toFixed(places)}%`;

/** Rule 1: the total between the classes. Whole dollars when the total is whole dollars, cents otherwise. */
export function splitTotal(totalCents: number, percents: number[]): number[] {
  if (!percents.length) return [];
  const step = totalCents % 100 === 0 ? BigInt(100) : BigInt(1);
  const units = BigInt(totalCents) / step;
  const w = percents.map((p) => big(Math.max(0, p), 1e6));
  const sum = w.reduce((a, b) => a + b, BigInt(0));
  if (sum === BigInt(0)) return percents.map(() => 0);
  const base = w.map((x) => (units * x) / sum);
  const rem = w.map((x, i) => ({ i, r: (units * x) % sum }));
  let left = units - base.reduce((a, b) => a + b, BigInt(0));
  rem.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of rem) {
    if (left <= BigInt(0)) break;
    base[i] += BigInt(1);
    left -= BigInt(1);
  }
  return base.map((b) => Number(b * step));
}

export type ClassResult = { total: number; fee: number; payments: number[]; shares: number[]; paid: number; leftover: number };

/** Rules 2 and 3: one class's total between its fee and its investors. `shares` is each investor's percent of the class total. */
export function classPayments(totalCents: number, cls: Pick<DistClass, "feePct" | "investors">): ClassResult {
  const fee = Number((BigInt(totalCents) * big(Math.max(0, cls.feePct), 1e4)) / BigInt(1e6));
  const net = totalCents - fee;
  const invested = cls.investors.map((i) => big(Math.max(0, i.invested), 100));
  const pool = invested.reduce((a, b) => a + b, BigInt(0));
  const E8 = BigInt(1e8);
  const rate = pool > BigInt(0) ? (BigInt(net) * E8) / pool : BigInt(0);
  const payments = invested.map((a) => Number((a * rate) / E8));
  const poolN = Number(pool);
  const shares = invested.map((a) => (poolN ? (Number(a) / poolN) * (100 - cls.feePct) : 0));
  const paid = fee + payments.reduce((a, b) => a + b, 0);
  return { total: totalCents, fee, payments, shares, paid, leftover: totalCents - paid };
}

/** A deal's whole distribution: the class totals (or the ones typed over them), then each class. */
export function dealPayments(totalCents: number, deal: DistDeal, typed: (number | null | undefined)[] = []): ClassResult[] {
  const split = splitTotal(totalCents, deal.classes.map((c) => c.percent));
  return deal.classes.map((c, i) => classPayments(typed[i] ?? split[i] ?? 0, c));
}

/** What one name receives across a deal (an investor in one class who also collects another class's fee). */
export function recipientTotals(deal: DistDeal, results: ClassResult[]): { name: string; cents: number; parts: number }[] {
  const by = new Map<string, { name: string; cents: number; parts: number }>();
  const add = (name: string | undefined, cents: number) => {
    const key = (name ?? "").trim().toLowerCase();
    if (!key || !cents) return;
    const row = by.get(key) ?? { name: name!.trim(), cents: 0, parts: 0 };
    row.cents += cents;
    row.parts += 1;
    by.set(key, row);
  };
  deal.classes.forEach((c, ci) => {
    const r = results[ci];
    if (!r) return;
    add(c.feeTo, r.fee);
    c.investors.forEach((inv, ii) => add(inv.name, r.payments[ii] ?? 0));
  });
  return [...by.values()].filter((r) => r.parts > 1);
}

// ---------- recorded distributions and the year report (for K-1 season; Dec 9, 2026) ----------

/**
 * A distribution that was paid, kept exactly as it was worked out on the day: a later change to the setup (an investor added, a
 * share changed) never rewrites what was recorded. `paidOn` is a plain date, "2026-11-10".
 */
export type RecordedLine = { position?: string; name: string; invested: number; cents: number };
export type RecordedClass = { name: string; percent: number; feePct: number; feeTo?: string; feePosition?: string; total: number; fee: number; typed: boolean; lines: RecordedLine[] };
export type RecordedDistribution = { id: string; dealId: string; dealName: string; name: string; paidOn: string; totalCents: number; classes: RecordedClass[]; by?: string | null };

export const isPlainDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
/** "2026-11-10" as "Nov 10, 2026". */
export const dateText = (s: string) => (isPlainDate(s) ? new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : s);

/** What gets stored when a distribution is recorded. */
export function snapshotClasses(deal: DistDeal, results: ClassResult[], typed: (number | null | undefined)[] = []): RecordedClass[] {
  return deal.classes.map((c, ci) => {
    const r = results[ci];
    return {
      name: c.name,
      percent: c.percent,
      feePct: c.feePct,
      feeTo: c.feeTo,
      feePosition: c.feePosition,
      total: r?.total ?? 0,
      fee: r?.fee ?? 0,
      typed: typed[ci] != null,
      lines: c.investors.map((inv, ii) => ({ position: inv.position, name: inv.name, invested: inv.invested, cents: r?.payments[ii] ?? 0 })),
    };
  });
}
export const recordedPaid = (classes: RecordedClass[]) => classes.reduce((a, c) => a + c.fee + c.lines.reduce((x, l) => x + l.cents, 0), 0);
export const recordedFees = (classes: RecordedClass[]) => classes.reduce((a, c) => a + c.fee, 0);

export function parseRecordedClasses(value: string | null | undefined): RecordedClass[] {
  try {
    const j = JSON.parse(value || "[]") as unknown;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
    const str = (x: unknown) => (typeof x === "string" ? x : "");
    return (Array.isArray(j) ? (j as Partial<RecordedClass>[]) : []).map((c) => ({
      name: str(c?.name),
      percent: num(c?.percent),
      feePct: num(c?.feePct),
      feeTo: str(c?.feeTo) || undefined,
      feePosition: str(c?.feePosition) || undefined,
      total: num(c?.total),
      fee: num(c?.fee),
      typed: Boolean(c?.typed),
      lines: (Array.isArray(c?.lines) ? c.lines : []).map((l) => ({ position: str(l?.position) || undefined, name: str(l?.name), invested: num(l?.invested), cents: num(l?.cents) })),
    }));
  } catch {
    return [];
  }
}

export type ReportRow = { key: string; kind: "fee" | "investor"; position?: string; name: string; invested: number | null; cents: number[]; total: number };
export type ReportClass = { name: string; rows: ReportRow[]; totals: number[]; total: number };
export type YearReport = { columns: { id: string; paidOn: string; name: string }[]; classes: ReportClass[]; total: number; fees: number };

/**
 * The year on one page: for each class, a row per investor (and one for the management fee) with a column per distribution in
 * date order, and the year's total. Someone is the same row across distributions by position and name within the class; the amount
 * in the class shown is the one on the latest distribution.
 */
export function yearReport(records: RecordedDistribution[]): YearReport {
  const sorted = [...records].sort((a, b) => (a.paidOn === b.paidOn ? a.id.localeCompare(b.id) : a.paidOn.localeCompare(b.paidOn)));
  const n = sorted.length;
  const classes = new Map<string, { name: string; rows: Map<string, ReportRow> }>();
  sorted.forEach((rec, col) => {
    for (const c of rec.classes) {
      const ck = c.name.trim().toLowerCase();
      const cls = classes.get(ck) ?? { name: c.name.trim(), rows: new Map<string, ReportRow>() };
      classes.set(ck, cls);
      const put = (kind: "fee" | "investor", position: string | undefined, name: string, invested: number | null, cents: number) => {
        const key = `${kind}|${(position ?? "").trim()}|${name.trim().toLowerCase()}`;
        const row = cls.rows.get(key) ?? { key, kind, position: position?.trim() || undefined, name: name.trim(), invested, cents: Array.from({ length: n }, () => 0), total: 0 };
        row.cents[col] += cents;
        row.total += cents;
        row.invested = invested;
        cls.rows.set(key, row);
      };
      if (c.fee > 0 || c.feePct > 0) put("fee", c.feePosition, c.feeTo || "Management fee", null, c.fee);
      for (const l of c.lines) put("investor", l.position, l.name, l.invested, l.cents);
    }
  });
  const out: ReportClass[] = [...classes.values()].map((c) => {
    const rows = [...c.rows.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "fee" ? -1 : 1));
    const totals = Array.from({ length: n }, (_, i) => rows.reduce((a, r) => a + r.cents[i], 0));
    return { name: c.name, rows, totals, total: totals.reduce((a, b) => a + b, 0) };
  });
  return { columns: sorted.map((r) => ({ id: r.id, paidOn: r.paidOn, name: r.name })), classes: out, total: out.reduce((a, c) => a + c.total, 0), fees: out.reduce((a, c) => a + c.rows.filter((r) => r.kind === "fee").reduce((x, r) => x + r.total, 0), 0) };
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
/** One line per payment, for the accountant's spreadsheet: every investor's payment and every management fee, by date. */
export function reportCsv(records: RecordedDistribution[]): string {
  const rows: (string | number)[][] = [["Deal", "Distribution", "Paid on", "Class", "Position", "Paid to", "Type", "Amount in the class", "Payment"]];
  const sorted = [...records].sort((a, b) => a.paidOn.localeCompare(b.paidOn));
  for (const r of sorted) {
    for (const c of r.classes) {
      if (c.fee > 0) rows.push([r.dealName, r.name, r.paidOn, c.name, c.feePosition ?? "", c.feeTo ?? "", "Management fee", "", (c.fee / 100).toFixed(2)]);
      for (const l of c.lines) rows.push([r.dealName, r.name, r.paidOn, c.name, l.position ?? "", l.name, "Distribution", l.invested ? l.invested.toFixed(2) : "", (l.cents / 100).toFixed(2)]);
    }
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** The stored setup, tidied: anything missing or odd becomes an empty or zero value rather than a crash. */
export function parseDistConfig(value: string | null | undefined): DistConfig {
  try {
    const j = JSON.parse(value || "{}") as Partial<DistConfig>;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
    const str = (x: unknown) => (typeof x === "string" ? x : "");
    return {
      deals: (Array.isArray(j.deals) ? j.deals : []).map((d, di) => ({
        id: str(d?.id) || `deal${di + 1}`,
        name: str(d?.name) || `Deal ${di + 1}`,
        example: num(d?.example) || undefined,
        classes: (Array.isArray(d?.classes) ? d.classes : []).map((c) => ({
          name: str(c?.name),
          percent: num(c?.percent),
          feePct: Math.min(100, num(c?.feePct)),
          feeTo: str(c?.feeTo) || undefined,
          feePosition: str(c?.feePosition) || undefined,
          investors: (Array.isArray(c?.investors) ? c.investors : []).map((i) => ({ name: str(i?.name), position: str(i?.position) || undefined, invested: num(i?.invested) })),
        })),
      })),
    };
  } catch {
    return { deals: [] };
  }
}
