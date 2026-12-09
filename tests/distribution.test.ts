import { test } from "node:test";
import assert from "node:assert/strict";
import { classPayments, dealPayments, parseDistConfig, parseMoney, recipientTotals, splitTotal, type DistDeal } from "../src/lib/distribution";

// The numbers are the four paid distributions the rules were read from (Dec 9, 2026); the names are made up.
let n = 0;
const inv = (amounts: number[]) => amounts.map((invested) => ({ name: `Investor ${++n}`, invested }));
const K = 25000;
const first: DistDeal = {
  id: "first",
  name: "First deal",
  classes: [
    { name: "Class A", percent: 34.217, feePct: 0, investors: [{ name: "Manager LLC", invested: 3 * K }, ...inv([4, 2, 1, 1, 1, 1, 2, 1].map((u) => u * K))] },
    { name: "Class B", percent: 65.783, feePct: 3, feeTo: "Manager LLC", investors: inv([4, 1, 1, 4, 2.4, 3, 4, 4, 3, 2.4, 2].map((u) => u * K)) },
  ],
};
const second: DistDeal = {
  id: "second",
  name: "Second deal",
  classes: [
    { name: "Class A", percent: 23.325, feePct: 0, investors: inv([8, 8, 8, 1, 3, 4, 6.5].map((u) => u * K)) },
    { name: "Class B", percent: 73.645, feePct: 3, feeTo: "Manager LLC", investors: inv([8, 20, 5, 8, 18, 12, 17, 4, 7, 4, 6, 20, 5, 80, 16, 13].map((u) => u * 12500)) },
    { name: "Class C", percent: 3.03, feePct: 4, feeTo: "Manager LLC", investors: inv([2, 1, 2].map((u) => u * K)) },
  ],
};
const cents = (dollars: number[]) => dollars.map((d) => Math.round(d * 100));

test("the total is split between the classes in whole dollars that add back to the total", () => {
  assert.deepEqual(splitTotal(1331500, [34.217, 65.783]), [455600, 875900]);
  assert.deepEqual(splitTotal(2564200, [23.325, 73.645, 3.03]), [598100, 1888400, 77700]);
  for (const total of [100, 1234500, 999900, 2000000]) assert.equal(splitTotal(total, [23.325, 73.645, 3.03]).reduce((a, b) => a + b, 0), total);
  assert.equal(splitTotal(1234567, [50, 50]).reduce((a, b) => a + b, 0), 1234567); // a total with cents is split in cents
  assert.deepEqual(splitTotal(100000, [0, 0]), [0, 0]);
});

test("the first deal's November distribution, to the cent", () => {
  const [a, b] = dealPayments(1331500, first);
  assert.deepEqual(a.payments, cents([854.25, 1139, 569.5, 284.75, 284.75, 284.75, 284.75, 569.5, 284.75]));
  assert.equal(a.fee, 0);
  assert.equal(a.paid, 455600);
  assert.deepEqual(b.payments, cents([1103.4, 275.85, 275.85, 1103.4, 662.04, 827.55, 1103.4, 1103.4, 827.55, 662.04, 551.7]));
  assert.equal(b.fee, 26277);
  assert.equal(b.paid, 875895); // five cents are lost to rounding down, as in the portal
  assert.equal(b.leftover, 5);
});

test("the second deal's third quarter distribution, to the cent", () => {
  const [a, b, c] = dealPayments(2564200, second);
  assert.deepEqual(a.payments, cents([1242.8, 1242.8, 1242.8, 155.35, 466.05, 621.4, 1009.77]));
  assert.equal(a.paid, 598097);
  assert.deepEqual(b.payments, cents([603.04, 1507.61, 376.9, 603.04, 1356.84, 904.56, 1281.46, 301.52, 527.66, 301.52, 452.28, 1507.61, 376.9, 6030.44, 1206.08, 979.94]));
  assert.equal(b.fee, 56652);
  assert.equal(b.paid, 1888392);
  assert.deepEqual(c.payments, cents([298.36, 149.18, 298.36]));
  assert.equal(c.fee, 3108);
  assert.equal(c.paid, 77698);
});

test("nobody is ever paid more than the class has, whatever the total", () => {
  for (const total of [1, 99, 100, 123457, 5000000, 98765432]) {
    for (const deal of [first, second]) for (const r of dealPayments(total, deal)) assert.ok(r.leftover >= 0 && r.leftover < 100 && r.paid <= r.total, `${deal.name} ${total}`);
  }
});

test("a class total typed by hand is used as it is", () => {
  const [a, b] = dealPayments(1331500, first, [null, 900000]);
  assert.equal(a.total, 455600);
  assert.equal(b.total, 900000);
  assert.equal(b.fee, 27000);
});

test("the shares are each investor's percent of the class total, net of the fee", () => {
  const r = classPayments(100000, { feePct: 3, investors: inv([75000, 25000]) });
  assert.deepEqual(r.shares.map((s) => Number(s.toFixed(4))), [72.75, 24.25]);
});

test("someone paid in two places gets one total", () => {
  const rows = recipientTotals(first, dealPayments(1331500, first));
  assert.deepEqual(rows, [{ name: "Manager LLC", cents: 85425 + 26277, parts: 2 }]);
});

test("amounts typed with a dollar sign and commas are read; anything else is not an amount", () => {
  assert.equal(parseMoney("$13,315"), 1331500);
  assert.equal(parseMoney("13315.5"), 1331550);
  assert.equal(parseMoney(""), null);
  assert.equal(parseMoney("12.345"), null);
  assert.equal(parseMoney("abc"), null);
});

test("a setup that is missing or damaged opens as an empty one", () => {
  assert.deepEqual(parseDistConfig(null), { deals: [] });
  assert.deepEqual(parseDistConfig("not json"), { deals: [] });
  const c = parseDistConfig(JSON.stringify({ deals: [{ name: "X", classes: [{ name: "A", percent: "oops", feePct: 3, investors: [{ name: "P", invested: -4 }] }] }] }));
  assert.equal(c.deals[0].classes[0].percent, 0);
  assert.equal(c.deals[0].classes[0].investors[0].invested, 0);
});
