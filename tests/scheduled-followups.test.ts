import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dueNow, scheduleTime } from "../src/lib/launch-queue";
import { fromNyInput } from "../src/lib/format";
import { ratesAreStale } from "../src/lib/index-rates";

const NOW = Date.UTC(2026, 11, 18, 19, 30); // Friday Dec 18, 2026, 2:30 PM in New York

test("Monday at 11 in the box is Monday at 11 in New York", () => {
  const at = fromNyInput("2026-12-21T11:00")!;
  assert.equal(at.toISOString(), "2026-12-21T16:00:00.000Z");
  const r = scheduleTime(at.toISOString(), NOW);
  assert.ok(r && "at" in r);
  assert.equal(r.at.getTime(), at.getTime());
});

test("no time asked for means send now", () => {
  assert.equal(scheduleTime(null, NOW), null);
  assert.equal(scheduleTime("", NOW), null);
});

test("a time that has passed, is a minute away, cannot be read, or is over thirty days out is refused with a reason", () => {
  for (const iso of [new Date(NOW - 3_600_000).toISOString(), new Date(NOW + 30_000).toISOString(), "not a time", new Date(NOW + 40 * 86_400_000).toISOString()]) {
    const r = scheduleTime(iso, NOW);
    assert.ok(r && "error" in r, iso);
    assert.ok(r.error.length > 20);
  }
});

test("an email set for later is in nobody's line until its time", () => {
  const w = dueNow();
  assert.deepEqual(w.OR[0], { scheduledFor: null });
  assert.ok(w.OR[1].scheduledFor && w.OR[1].scheduledFor.lte instanceof Date);
  // every place that counts or picks waiting emails leaves the scheduled ones out, so they hold up no other campaign
  // and the minute scheduler stays quiet until they are due
  const queue = readFileSync("src/lib/launch-queue.ts", "utf8");
  const picks = queue.split("\n").filter((l) => /status: "QUEUED"/.test(l) && /findFirst|findMany|count\(/.test(l) && !/rowId: row\.id|lastSendMark|claimedAt: \{ not: null \}/.test(l));
  assert.ok(picks.length >= 5);
  for (const l of picks) assert.ok(/dueNow\(\)|ready\(mailbox\)/.test(l), l.trim().slice(0, 140));
  const pump = readFileSync("src/app/api/launch/pump/route.ts", "utf8");
  for (const l of pump.split("\n").filter((x) => /status: "QUEUED"/.test(x))) assert.ok(/dueNow\(\)/.test(l), l.trim().slice(0, 140));
});

test("a day-old rate table is stale, and a page does not wait for the refresh", () => {
  const at = (h: number) => ({ updatedAt: new Date(NOW - h * 3_600_000) });
  assert.equal(ratesAreStale([at(1), at(2)], NOW), false);
  assert.equal(ratesAreStale([at(1), at(30)], NOW), true);
  assert.equal(ratesAreStale([], NOW), true);
  const src = readFileSync("src/lib/index-rates.ts", "utf8");
  assert.ok(/AbortSignal\.timeout\(FRED_TIMEOUT_MS\)/.test(src), "every download from the rate source gives up after a set time");
  assert.ok(/else if \(ratesAreStale\(rows\)\) behindThePage\(refreshOnce\)/.test(src), "a stale table is used as it stands and refreshed behind the page");
});

test("an email with no words in it is not an edit to keep", async () => {
  const { emptyEmail } = await import("../src/lib/send-picks");
  assert.equal(emptyEmail(null), true);
  assert.equal(emptyEmail({ html: "" }), true);
  assert.equal(emptyEmail({ html: "<div><p>&nbsp;</p><p><br></p></div>" }), true);
  assert.equal(emptyEmail({ html: "<div><p>Hi &#8203; - let me know if we could catch up.</p></div>" }), false);
  // the page never takes typing for an edit before the General email has arrived, and never keeps an empty one
  const src = readFileSync("src/app/deals/[id]/send/send-client.tsx", "utf8");
  assert.ok(!/html: g\?\.html \?\? ""/.test(src) && !/subject: g\?\.subject \?\? ""/.test(src), "no General email is made out of nothing");
  assert.ok(/saved\?\.general && !emptyEmail\(saved\.general\)/.test(src));
});
