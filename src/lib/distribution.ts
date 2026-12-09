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
