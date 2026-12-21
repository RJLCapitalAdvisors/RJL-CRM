export function fullName(c: { firstName?: string | null; lastName?: string | null; email?: string | null }) {
  const n = [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
  return n || c.email || "(no name)";
}

/**
 * The CRM keeps New York time everywhere (Jonathan, Dec 17, 2026: an email sent at 4:11 PM showed as 9:11 PM). The server's
 * own clock is UTC (Vercel), so every date or time put on a page, in an email or in front of Claude names this zone.
 */
export const NY = "America/New_York";
const DAY_MS = 86_400_000;
/**
 * The zone to read a date in. A day typed into a date box (a call back day, a close date) is stored as midnight UTC exactly
 * and is that calendar day wherever it is read; anything else is a real moment and is read on the New York clock.
 */
export const dateZone = (d: Date) => (d.getTime() % DAY_MS === 0 ? "UTC" : NY);
const asDate = (d: Date | string) => (typeof d === "string" ? new Date(d) : d);

export function fmtDate(d: Date | string | null | undefined) {
  if (!d) return "";
  const dt = asDate(d);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleDateString("en-US", { timeZone: dateZone(dt), month: "short", day: "numeric", year: "numeric" });
}

/** "Oct 26, 2026, 5:17 PM" in New York time, whatever the server's clock zone (Vercel runs in UTC). */
export function fmtDateTime(d: Date | string | null | undefined) {
  if (!d) return "";
  const dt = asDate(d);
  return dt.toLocaleString("en-US", { timeZone: NY, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "Thursday, December 17, 2026 4:08 PM" in New York time: the "Sent:" line as Outlook writes it above a quoted email. */
export function outlookSent(d: Date | string): string {
  const dt = asDate(d);
  const day = dt.toLocaleDateString("en-US", { timeZone: NY, weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const time = dt.toLocaleTimeString("en-US", { timeZone: NY, hour: "numeric", minute: "2-digit" }).replace(/[\u202f\u00a0]/g, " ");
  return `${day} ${time}`;
}

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/**
 * The quoted header of a reply Microsoft drafts for us reads "Sent: Thursday, 17 December 2026 22:19:23": day before month, a 24 hour
 * clock with seconds, and on the UTC clock, so a 5:19 PM email looked sent at 22:19 (Jonathan, Dec 21, 2026). This rewrites that
 * line, the first one only (the ones further down were written by whoever sent those emails), the way Outlook writes it when he
 * replies by hand: "Sent: Thursday, December 17, 2026 5:19 PM", New York time. Anything it cannot read is left as it is.
 */
export function nyQuotedSent(html: string): string {
  return html.replace(/(<b>\s*Sent:\s*<\/b>\s*)(?:[A-Za-z]+,\s*)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?=\s*<)/i, (all: string, lead: string, d: string, mon: string, y: string, h: string, m: string, sec?: string) => {
    const month = MONTH_NAMES.indexOf(mon.toLowerCase());
    if (month < 0 || +h > 23 || +m > 59) return all;
    return lead + outlookSent(new Date(Date.UTC(+y, month, +d, +h, +m, +(sec ?? 0))));
  });
}

/** The New York wall clock at a moment, as numbers (month 1 to 12, hour 0 to 23). */
export function nyParts(d: Date, zone: string = NY) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second) };
}

/** The New York calendar day a moment falls on, as that day's midnight UTC: the same shape a typed date is stored in, so the two compare. */
export function nyDay(d: Date): number {
  const p = nyParts(d);
  return Date.UTC(p.year, p.month - 1, p.day);
}

const two = (n: number) => String(n).padStart(2, "0");

/** "2026-12-17": the New York day of a moment, or the day itself for a typed date. */
export function isoDay(d: Date | string | null | undefined): string {
  if (!d) return "";
  const dt = asDate(d);
  if (Number.isNaN(dt.getTime())) return "";
  const p = nyParts(dt, dateZone(dt));
  return `${p.year}-${two(p.month)}-${two(p.day)}`;
}

/** A moment as the value of a date-and-time box ("2026-12-17T16:11"), on the New York clock. */
export function nyInput(d: Date | string): string {
  const p = nyParts(asDate(d));
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

/** The moment a date-and-time box names when its value is read on the New York clock, whatever zone the browser is in. */
export function fromNyInput(value: string): Date | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const wallAt = (t: number) => { const p = nyParts(new Date(t)); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute); };
  let t = wall - (wallAt(wall) - wall); // first guess: today's offset
  t = wall - (wallAt(t) - t); // settled against the offset in force at that moment (the days the clocks change)
  return new Date(t);
}

export function fmtMoney(n: number | null | undefined) {
  if (n == null) return "";
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}MM`;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export function fmtPct(n: number | null | undefined) {
  if (n == null) return "";
  return `${n}%`;
}

export function str(v: string | string[] | undefined): string {
  return Array.isArray(v) ? v[0] ?? "" : v ?? "";
}

/** Dollars and cents for the Claude meter and usage page: "$1,204.50", and "under $0.01" for a real cost that rounds to nothing. */
export function fmtUsd(n: number): string {
  if (n > 0 && n < 0.005) return "under $0.01";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
