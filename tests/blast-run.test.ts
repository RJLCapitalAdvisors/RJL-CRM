import { test } from "node:test";
import assert from "node:assert/strict";
import { batchFailure, runNote, statusAfterRun } from "../src/lib/blast-run";
import { resendTime } from "../src/lib/mailer";

test("a refused batch: a quota or the key stops the run, a busy second is tried again, a dead line holds people", () => {
  const quota = batchFailure('Resend batch 429: {"message":"You have reached your daily email sending quota.","name":"daily_quota_exceeded","statusCode":429}');
  assert.equal(quota.kind, "refused");
  assert.equal(batchFailure('Resend batch 429: {"name":"monthly_quota_exceeded"}').kind, "refused");
  assert.equal(batchFailure('Resend batch 429: {"name":"rate_limit_exceeded"}').kind, "busy");
  assert.equal(batchFailure('Resend batch 403: {"name":"validation_error","message":"The domain is not verified"}').kind, "refused");
  assert.equal(batchFailure('Resend batch 401: {"name":"invalid_api_key"}').kind, "refused");
  assert.equal(batchFailure("Resend batch 500: oops").kind, "unsure");
  assert.equal(batchFailure("fetch failed").kind, "unsure"); // the line dropped: Resend may have taken it
  assert.equal(batchFailure('Resend batch 422: {"name":"validation_error"}').kind, "bad");
});

test("where a blast stands after a run", () => {
  assert.equal(statusAfterRun({ left: 3100, held: 0, failed: 0, stopped: false }), "SENDING"); // out of time: the next run carries on
  assert.equal(statusAfterRun({ left: 3100, held: 0, failed: 0, stopped: true }), "PARTIAL"); // refused: waits for the person
  assert.equal(statusAfterRun({ left: 0, held: 5, failed: 0, stopped: true }), "PARTIAL");
  assert.equal(statusAfterRun({ left: 0, held: 0, failed: 2, stopped: false }), "PARTIAL");
  assert.equal(statusAfterRun({ left: 0, held: 0, failed: 0, stopped: false }), "SENT");
});

test("the line the send page shows after a run", () => {
  assert.equal(runNote({ sent: 2100, failed: 0, skipped: 0, left: 3200, held: 0, stopped: null }), "Sent 2,100, 3,200 still to go.");
  assert.equal(runNote({ sent: 0, failed: 0, skipped: 0, left: 5303, held: 0, stopped: "Resend's daily sending limit was reached." }), "Sent 0, 5,303 still to go. Resend's daily sending limit was reached.");
  assert.equal(runNote({ sent: 12, failed: 1, skipped: 2, left: 0, held: 0, stopped: null }), "Sent 12, 1 failed, 2 skipped.");
});

test("Resend's times are read the same everywhere, and a time that cannot be read is an error, not a guess", () => {
  assert.equal(resendTime("2026-12-09 19:18:12.123456+00").toISOString(), "2026-12-09T19:18:12.123Z");
  assert.equal(resendTime("2026-12-09T19:18:12.000Z").toISOString(), "2026-12-09T19:18:12.000Z");
  assert.throws(() => resendTime("yesterday"));
});

test("only the live site sends a blast: a laptop's server would send dead pictures and a dead unsubscribe link", async () => {
  const { sendsFromLiveSite } = await import("../src/lib/blast-run");
  assert.ok(sendsFromLiveSite("https://crm.example.com"));
  assert.ok(sendsFromLiveSite("https://crm.example.com/"));
  for (const url of ["http://localhost:3000", "https://localhost:3000", "http://127.0.0.1:3123", "http://crm.example.com", "", undefined, "not a url"]) assert.ok(!sendsFromLiveSite(url), String(url));
});

test("an automatic reply is not a reply", async () => {
  const { AUTO_REPLY } = await import("../src/lib/blast-run");
  const auto = new RegExp(AUTO_REPLY, "i");
  for (const s of ["Automatic reply: Capital Spotlight", "Auto-Reply: away", "AutoReply", "Out of Office: back Monday", "Out of the office"]) assert.ok(auto.test(s), s);
  for (const s of ["Re: Capital Spotlight", "RE: out of office space in Dallas", "Interested", ""]) assert.ok(!auto.test(s), s);
});
