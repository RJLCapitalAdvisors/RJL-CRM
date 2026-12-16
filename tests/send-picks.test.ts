import { test } from "node:test";
import assert from "node:assert/strict";
import { autoGreet, autoTo, followupAddressTo, keepsSaved, touchedByHand, type PickFirm } from "../src/lib/send-picks";

// Dec 1, 2026: the people ticked "on deal emails" on the company page are who the Send page ticks, all of them
const firm = (over: Partial<PickFirm> = {}): PickFirm => ({ rowId: "row", status: 1, people: ["a", "b", "c", "d", "e"].map((id) => ({ id })), primaryContactId: "a", extraContactIds: [], defaultContactIds: ["a"], ...over });

test("the company page's ticks are the list, every one of them", () => {
  assert.deepEqual(autoTo(firm({ picks: ["b", "c"] }), false), ["b", "c"]);
  // a reach out handed the page one usual person; four ticked on the company page are all four
  assert.deepEqual(autoTo(firm({ picks: ["b", "c", "d", "e"], defaultContactIds: ["b"] }), false), ["b", "c", "d", "e"]);
  // someone ticked who is not among the firm's people on the page (left, no email) is not ticked
  assert.deepEqual(autoTo(firm({ picks: ["b", "gone"] }), false), ["b"]);
});

test("with nobody ticked on the company page the usual people are ticked, three at most", () => {
  assert.deepEqual(autoTo(firm({ defaultContactIds: ["a", "b", "c", "d"] }), false), ["a", "b", "c"]);
  assert.deepEqual(autoTo(firm(), false), ["a"]);
});

test("a follow-up goes to the people the deal email went to, whatever the company page says", () => {
  assert.deepEqual(autoTo(firm({ picks: ["d"], defaultContactIds: ["a", "b"] }), true), ["a", "b"]);
});

test("people put on the row by hand for this deal come before the company page", () => {
  assert.deepEqual(autoTo(firm({ extraContactIds: ["c"], picks: ["d", "e"] }), false), ["a", "c"]);
});

test("a firm nobody touched on the Send page follows the company page, even with a saved list", () => {
  const f = firm({ picks: ["b", "c"] });
  assert.equal(keepsSaved(f, ["a"], []), false);
  // touched by hand there: the saved list stands
  assert.equal(keepsSaved(f, ["a", "d"], ["row"]), true);
  // already sent: the saved list stands
  assert.equal(keepsSaved(firm({ picks: ["b", "c"], status: 2 }), ["a"], []), true);
  // nothing ticked on the company page: the saved list stands
  assert.equal(keepsSaved(firm(), ["a", "b"], []), true);
  // nothing saved: nothing to keep
  assert.equal(keepsSaved(f, undefined, []), false);
});

test("a page saved before the change: a list the CRM picked by itself is not a hand's", () => {
  const f = firm({ picks: ["b", "c"], defaultContactIds: ["b"] });
  assert.equal(touchedByHand(f, ["b"], undefined), false);
  assert.equal(keepsSaved(f, ["b"], undefined), false);
  assert.equal(touchedByHand(f, ["b", "e"], undefined), true);
  assert.equal(keepsSaved(f, ["b", "e"], undefined), true);
});

test("the greeting names the people starred on the company page, else the row's person", () => {
  assert.deepEqual(autoGreet(firm({ addressTo: ["c"] })), ["c"]);
  assert.deepEqual(autoGreet(firm()), ["a"]);
});

// Dec 16, 2026: the reach out went to two starred people and opened "Hi A/B"; the follow-up to the same two opened "Hi B"
test("a follow-up greets the people the email that went out greeted", () => {
  // both were starred on the Send page when it went out: both are greeted again, in that order
  assert.deepEqual(followupAddressTo(["a", "b"], ["a", "b"], []), ["a", "b"]);
  // the Send page's stars are not on file (an older reach out): the company page's stars, among the people it went to
  assert.deepEqual(followupAddressTo(["a", "b"], undefined, ["b", "a", "c"]), ["b", "a"]);
  // the Send page had one person starred: the follow-up greets that one, whatever was starred on the company page since
  assert.deepEqual(followupAddressTo(["a", "b"], ["b"], ["a", "b"]), ["b"]);
});

test("a follow-up never greets someone the email did not go to", () => {
  assert.deepEqual(followupAddressTo(["a"], ["a", "b"], []), ["a"]);
  // the starred person was not written to at all: nobody is named here, and the page falls back to the row's person or everyone it went to
  assert.deepEqual(followupAddressTo(["c"], ["a"], ["b"]), []);
  assert.deepEqual(autoGreet(firm({ addressTo: followupAddressTo(["c"], ["a"], ["b"]) })), ["a"]);
});
