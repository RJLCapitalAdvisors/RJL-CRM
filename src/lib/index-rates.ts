import { after } from "next/server";
import { prisma } from "@/lib/db";
import { RATE_INDEXES, parseForwardCurve, setForwardCurve, setIndexTable, type IndexTable, type RateIndex } from "@/lib/rates";
export const CURVE_SETTING_KEY = "sofrForwardCurve";

/**
 * The day's SOFR, Prime and treasury yields, from FRED (public CSV, no key), kept in IndexRate rows and refreshed
 * once a day by the cron. Every server render calls `ensureIndexRates` first so the pure helpers in rates.ts can
 * price a floating loan; the deal form gets the table as a prop.
 *
 * A page never waits on FRED (Dec 18, 2026: FRED took 8 to 10 seconds a series, the table was a day old, and the Follow ups
 * page sat with a blank email for two minutes while six downloads ran one after another inside its render). A stale table
 * is used as it stands and refreshed behind the page; only a table with nothing in it is waited for. The six downloads run
 * side by side, each gives up after 20 seconds, and one refresh runs at a time.
 */
const FRED: Record<RateIndex, string> = { SOFR: "SOFR", Prime: "DPRIME", "2 Year Treasury": "DGS2", "5 Year Treasury": "DGS5", "7 Year Treasury": "DGS7", "10 Year Treasury": "DGS10" };

let cached: { table: IndexTable; at: number } | null = null;

export const FRED_TIMEOUT_MS = 20_000;

/** Pull the latest reading of every index from FRED and store it. Returns how many indices were updated. */
export async function refreshIndexRates(): Promise<number> {
  const done = await Promise.all(
    RATE_INDEXES.map(async (index) => {
      try {
        const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${FRED[index]}`, { cache: "no-store", signal: AbortSignal.timeout(FRED_TIMEOUT_MS) });
        if (!res.ok) return 0;
        const lines = (await res.text()).trim().split(/\r?\n/).slice(1).filter((l) => !/,\.?$/.test(l));
        const last = lines[lines.length - 1]?.split(",");
        const value = last ? Number(last[1]) : NaN;
        if (!last || !Number.isFinite(value)) return 0;
        await prisma.indexRate.upsert({ where: { index }, create: { index, value, asOf: new Date(last[0]) }, update: { value, asOf: new Date(last[0]) } });
        return 1;
      } catch (e) {
        console.error("index rate refresh failed", index, String(e).slice(0, 120));
        return 0;
      }
    }),
  );
  cached = null;
  return done.reduce((a: number, b) => a + b, 0);
}

let refreshing: Promise<number> | null = null;
/** One refresh at a time in this process, however many pages ask for it. */
const refreshOnce = () => (refreshing ??= refreshIndexRates().catch(() => 0).finally(() => { refreshing = null; }));
/** Run it once the page has been sent; outside a request (a script, the cron's own code) just start it. */
function behindThePage(run: () => Promise<unknown>) {
  try {
    after(run);
  } catch {
    void run();
  }
}
/** A table older than this is refreshed. */
export const RATES_STALE_MS = 26 * 3_600_000;
export const ratesAreStale = (rows: { updatedAt: Date }[], now = Date.now()) => !rows.length || rows.some((r) => now - r.updatedAt.getTime() > RATES_STALE_MS);

/** The table from the database (refreshed when empty or older than a day), also handed to rates.ts for this process. */
export async function ensureIndexRates(): Promise<IndexTable> {
  if (cached && Date.now() - cached.at < 10 * 60_000) {
    setIndexTable(cached.table);
    return cached.table;
  }
  // the SOFR forward curve pasted under Settings > Rate curve rides along with the day's indices (Oct 19, 2026)
  const curveRow = await prisma.setting.findUnique({ where: { key: CURVE_SETTING_KEY } }).catch(() => null);
  setForwardCurve(parseForwardCurve(curveRow?.value ?? ""));
  let rows = await prisma.indexRate.findMany();
  if (!rows.length) {
    // nothing on file at all: the one time a page waits
    await refreshOnce();
    rows = await prisma.indexRate.findMany();
  } else if (ratesAreStale(rows)) behindThePage(refreshOnce); // yesterday's reading serves this page; the next one gets today's
  const table: IndexTable = Object.fromEntries(rows.map((r) => [r.index, { value: r.value, asOf: r.asOf.toISOString().slice(0, 10) }]));
  cached = { table, at: Date.now() };
  setIndexTable(table);
  return table;
}

/** For the cron: a refresh once a day. */
export async function refreshIndexRatesIfStale(): Promise<number> {
  const newest = await prisma.indexRate.findFirst({ orderBy: { updatedAt: "desc" }, select: { updatedAt: true } });
  if (newest && Date.now() - newest.updatedAt.getTime() < 20 * 3_600_000) return 0;
  return refreshIndexRates();
}
