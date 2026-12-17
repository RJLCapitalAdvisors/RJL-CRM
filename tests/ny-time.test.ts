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
