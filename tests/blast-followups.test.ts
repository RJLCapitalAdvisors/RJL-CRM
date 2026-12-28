import { test } from "node:test";
import assert from "node:assert/strict";
import { followUpNudge, followUpWindowOpen, usHoliday } from "../src/lib/blast-run";

// New York is UTC-5 in winter and UTC-4 in summer
const ny = (iso: string) => new Date(iso);

test("follow-ups go on weekdays, 9 to 5 New York", () => {
  assert.equal(followUpWindowOpen(ny("2026-12-28T14:00:00Z")), true); // Monday 9:00 AM
  assert.equal(followUpWindowOpen(ny("2026-12-28T13:59:00Z")), false); // Monday 8:59 AM
  assert.equal(followUpWindowOpen(ny("2026-12-28T21:59:00Z")), true); // Monday 4:59 PM
  assert.equal(followUpWindowOpen(ny("2026-12-28T22:00:00Z")), false); // Monday 5:00 PM
  assert.equal(followUpWindowOpen(ny("2026-12-25T04:00:00Z")), false); // 11 PM on Dec 24: what used to happen
  assert.equal(followUpWindowOpen(ny("2026-12-26T16:00:00Z")), false); // Saturday
  assert.equal(followUpWindowOpen(ny("2026-12-27T16:00:00Z")), false); // Sunday
  // summer: the same wall clock, an hour earlier in UTC
  assert.equal(followUpWindowOpen(ny("2026-07-06T13:00:00Z")), true); // Monday 9:00 AM EDT
  assert.equal(followUpWindowOpen(ny("2026-07-06T21:00:00Z")), false); // Monday 5:00 PM EDT
  // late on a weekday evening in UTC is still that weekday's afternoon in New York
  assert.equal(followUpWindowOpen(ny("2026-12-18T21:30:00Z")), true); // Friday 4:30 PM
  assert.equal(followUpWindowOpen(ny("2026-12-19T02:30:00Z")), false); // Friday 9:30 PM
});

test("no follow-ups on the six holidays", () => {
  assert.equal(followUpWindowOpen(ny("2026-12-25T15:00:00Z")), false); // Christmas Day, a Friday
  assert.equal(followUpWindowOpen(ny("2027-01-01T15:00:00Z")), false); // New Year's Day, a Friday
  assert.equal(followUpWindowOpen(ny("2026-11-26T15:00:00Z")), false); // Thanksgiving
  assert.equal(followUpWindowOpen(ny("2026-11-27T15:00:00Z")), true); // the day after is a working day
  assert.ok(usHoliday(2026, 5, 25) && !usHoliday(2026, 5, 18)); // Memorial Day: the last Monday of May
  assert.ok(usHoliday(2027, 5, 31));
  assert.ok(usHoliday(2026, 9, 7) && !usHoliday(2026, 9, 14)); // Labor Day: the first Monday of September
  assert.ok(usHoliday(2026, 7, 4) && usHoliday(2026, 11, 26) && !usHoliday(2026, 11, 19));
  assert.ok(!usHoliday(2026, 12, 28));
});

test("the line a follow-up opens with", () => {
  assert.match(followUpNudge(1), /^Following up/);
  assert.match(followUpNudge(2), /^Circling back/);
});

test("a bounce that says the address does not exist, and one that does not", async () => {
  const { deadAddressBounce, PASSING_BOUNCES_ALLOWED } = await import("../src/lib/departures");
  for (const dead of [
    "Your message to pat@example.com couldn't be delivered. pat wasn't found at example.com.\nThe email address couldn't be found",
    "550 5.1.1 The email account that you tried to reach does not exist.",
    "Your message to pat@example.com couldn't be delivered. pat wasn't found at example.com , or the mailbox is unavailable",
    "Your message couldn't be delivered to multiple recipients. The recipients weren't found at example.com .",
    "Delivery has failed to these recipients or groups: pat@example.com The email address you entered couldn't be found.",
    "Recipient address rejected: User unknown in virtual mailbox table",
    "550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup",
    "The recipient's mailbox does not exist",
    "This account has been disabled",
    "The domain example.org couldn't be found",
  ]) assert.ok(deadAddressBounce(dead), dead);
  for (const alive of [
    "The recipient's mailbox is full and can't accept messages now.",
    "Your message wasn't delivered because the recipient's email provider rejected it: message size exceeds fixed limit",
    "Remote server returned '554 5.7.1 blocked using a spam filter'",
    "452 4.2.2 over quota, try again later",
    "Delivery is delayed to these recipients",
    "Your message couldn't be delivered. Despite repeated attempts to deliver your message, the recipient's email system refused to accept a connection",
    "Your message to pat@example.com couldn't be delivered. jordan is not authorized to relay messages through the server",
    "Recipient address rejected: Access denied by policy",
    "",
  ]) assert.ok(!deadAddressBounce(alive), alive);
  assert.equal(deadAddressBounce(null), false);
  assert.equal(PASSING_BOUNCES_ALLOWED, 1); // a second blast bouncing "for now" keeps the address off blasts
});
