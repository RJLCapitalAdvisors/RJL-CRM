import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCriteria, nextReachContact } from "../src/lib/reach-rotation";

const day = (n: number) => Date.UTC(2026, 10, n);

test("a firm that stayed quiet gets the next person on file, not the one already written to", () => {
  assert.equal(nextReachContact(["ann", "bob", "cal"], new Map([["ann", day(2)]])), "bob");
  assert.equal(nextReachContact(["ann", "bob", "cal"], new Map([["ann", day(2)], ["bob", day(9)]])), "cal");
});

test("the usual person keeps the email when they were never the one tried", () => {
  // the earlier reach out went to someone picked by hand; the best-ranked person has not had it yet
  assert.equal(nextReachContact(["ann", "bob"], new Map([["bob", day(2)]])), "ann");
});

test("with everyone tried it goes back to whoever was written to longest ago", () => {
  assert.equal(nextReachContact(["ann", "bob", "cal"], new Map([["ann", day(2)], ["bob", day(9)], ["cal", day(16)]])), "ann");
  assert.equal(nextReachContact(["ann", "bob", "cal"], new Map([["ann", day(23)], ["bob", day(9)], ["cal", day(16)]])), "bob");
});

test("one person at the firm: it stays with them; nobody to write to: nobody", () => {
  assert.equal(nextReachContact(["ann"], new Map([["ann", day(2)]])), "ann");
  assert.equal(nextReachContact([], new Map([["ann", day(2)]])), null);
});

test("someone tried who can no longer be written to is passed over", () => {
  // bob left or unsubscribed since: he is not in the order any more, so he is never the pick, even as the oldest
  assert.equal(nextReachContact(["ann", "cal"], new Map([["bob", day(1)], ["ann", day(2)]])), "cal");
  assert.equal(nextReachContact(["ann", "cal"], new Map([["bob", day(1)], ["ann", day(2)], ["cal", day(9)]])), "ann");
});

test("a name listed twice (usual recipient, then again among everyone) counts once", () => {
  assert.equal(nextReachContact(["ann", "ann", "bob"], new Map([["ann", day(2)]])), "bob");
});

test("criteria on file: a row of empty lists and blanks is none; anything filled in is some", () => {
  assert.equal(hasCriteria(null), false);
  assert.equal(hasCriteria({ id: "x", companyId: "c", contactId: null, updatedAt: new Date(), assetClasses: "[]", checkSizes: "[]", strategy: null, otherInfo: "  ", ozInterest: null, checkMinMM: null }), false);
  assert.equal(hasCriteria({ id: "x", assetClasses: '["Multifamily"]' }), true);
  assert.equal(hasCriteria({ id: "x", assetClasses: "[]", checkMinMM: 5 }), true);
  assert.equal(hasCriteria({ id: "x", assetClasses: "[]", ozInterest: false }), true); // "no OZ" is something they told us
  assert.equal(hasCriteria({ id: "x", otherInfo: "Southeast only" }), true);
});
