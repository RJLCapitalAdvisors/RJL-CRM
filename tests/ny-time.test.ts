import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtDate, fmtDateTime, fromNyInput, isoDay, nyDay, nyInput } from "../src/lib/format";

// These hold whatever zone the machine is in: the live server runs on UTC, the office laptops on New York time.

test("a moment is shown on the New York clock", () => {
  assert.equal(fmtDateTime(new Date("2026-12-17T21:11:00Z")), "Dec 17, 2026, 4:11 PM"); // was shown as 9:11 PM
  assert.equal(fmtDateTime(new Date("2026-07-01T21:11:00Z")), "Jul 1, 2026, 5:11 PM"); // daylight time
});

test("an evening email keeps its New York day", () => {
  const ninePm = new Date("2026-12-18T02:00:00Z"); // 9 PM on Dec 17 in New York
  assert.equal(fmtDate(ninePm), "Dec 17, 2026");
  assert.equal(isoDay(ninePm), "2026-12-17");
  assert.equal(nyDay(ninePm), Date.UTC(2026, 11, 17));
});

test("a day typed into a date box stays that day", () => {
  const typed = new Date("2026-12-18"); // midnight UTC, as a date box stores it
  assert.equal(fmtDate(typed), "Dec 18, 2026");
  assert.equal(isoDay(typed), "2026-12-18");
  assert.equal(fmtDate("2026-12-18T00:00:00.000Z"), "Dec 18, 2026");
  assert.equal(fmtDate(null), "");
});

test("a schedule box is read and written in New York time, winter, summer and the days the clocks change", () => {
  assert.equal(fromNyInput("2026-12-18T09:00")?.toISOString(), "2026-12-18T14:00:00.000Z");
  assert.equal(fromNyInput("2026-07-01T09:00")?.toISOString(), "2026-07-01T13:00:00.000Z");
  assert.equal(fromNyInput("2026-03-08T09:00")?.toISOString(), "2026-03-08T13:00:00.000Z"); // clocks went forward at 2 AM
  assert.equal(fromNyInput("2026-11-01T09:00")?.toISOString(), "2026-11-01T14:00:00.000Z"); // clocks went back at 2 AM
  assert.equal(fromNyInput("not a time"), null);
  for (const v of ["2026-12-18T09:00", "2026-07-01T16:45", "2026-03-08T09:00", "2026-11-01T23:30"]) assert.equal(nyInput(fromNyInput(v)!), v);
  assert.equal(nyInput("2026-12-17T21:11:00Z"), "2026-12-17T16:11");
});

// The guard: a date or time written out anywhere in src names its zone, so nothing falls back to the server's UTC clock.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));

test("every date or time format in src names a time zone", () => {
  const loose: string[] = [];
  for (const file of sources("src")) {
    const src = readFileSync(file, "utf8");
    const re = /\.toLocale(Date|Time|)String\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      // the call's own arguments, up to its closing bracket
      let depth = 1, j = re.lastIndex;
      for (; j < src.length && depth > 0; j++) depth += src[j] === "(" ? 1 : src[j] === ")" ? -1 : 0;
      const args = src.slice(re.lastIndex, j - 1);
      const aDate = m[1] !== "" || /\b(month|day|hour|minute|weekday|year|dateStyle|timeStyle)\b/.test(args);
      if (aDate && !/timeZone/.test(args)) loose.push(`${file}:${src.slice(0, m.index).split("\n").length}`);
    }
  }
  assert.deepEqual(loose, [], "these formats have no timeZone (use fmtDate, fmtDateTime or timeZone: NY from src/lib/format.ts)");
});

test("the quoted Sent line of a reply reads the way Outlook writes it, in New York time", async () => {
  const { nyQuotedSent, outlookSent } = await import("../src/lib/format");
  assert.equal(outlookSent(new Date("2026-12-17T21:08:00Z")), "Thursday, December 17, 2026 4:08 PM");
  assert.equal(outlookSent(new Date("2026-07-01T13:05:00Z")), "Wednesday, July 1, 2026 9:05 AM"); // daylight time
  // what Microsoft writes into a reply it drafts: day before month, 24 hour clock with seconds, UTC
  const drafted = `<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif"><b>From:</b> Jonathan Livi<br><b>Sent:</b> Monday, 14 December 2026 21:49:48<br><b>To:</b> Dana Example &lt;dana@example.com&gt;<br><b>Subject:</b> Hello</font></div>`;
  assert.match(nyQuotedSent(drafted), /<b>Sent:<\/b> Monday, December 14, 2026 4:49 PM<br><b>To:<\/b>/);
  // an evening email keeps its New York day: 02:30 UTC on the 18th is 9:30 PM on the 17th
  assert.match(nyQuotedSent("<b>Sent:</b> Friday, 18 December 2026 02:30:00<br>"), /<b>Sent:<\/b> Thursday, December 17, 2026 9:30 PM<br>/);
  // only the first line is Microsoft's; the ones under it were written by whoever sent those emails and stay as they are
  const thread = "<b>Sent:</b> Monday, 14 December 2026 21:49:48<br>text<b>Sent:</b> Friday, 11 December 2026 15:00:00<br>";
  assert.equal(nyQuotedSent(thread), "<b>Sent:</b> Monday, December 14, 2026 4:49 PM<br>text<b>Sent:</b> Friday, 11 December 2026 15:00:00<br>");
  // already right, or not a date it can read: untouched
  const fine = "<b>Sent:</b> Thursday, December 17, 2026 4:08 PM<br>";
  assert.equal(nyQuotedSent(fine), fine);
  assert.equal(nyQuotedSent("<p>no header here</p>"), "<p>no header here</p>");
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync("src/lib/graph.ts", "utf8"), /draft\.body\.content = nyQuotedSent\(draft\.body\.content\)/); // every reply-all draft
});
