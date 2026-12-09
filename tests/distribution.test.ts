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

// ---------- recorded distributions and the year report ----------

test("a recorded distribution keeps what was paid, and the year report adds the year up by investor", async () => {
  const { snapshotClasses, yearReport, recordedPaid, recordedFees, parseRecordedClasses } = await import("../src/lib/distribution");
  const rec = (id: string, paidOn: string, total: number) => ({ id, dealId: first.id, dealName: first.name, name: "Distribution " + id, paidOn, totalCents: total, classes: snapshotClasses(first, dealPayments(total, first)) });
  const nov = rec("b", "2026-11-10", 1331500);
  const aug = rec("a", "2026-08-10", 1000000);
  assert.equal(recordedPaid(nov.classes), 1331495);
  assert.equal(recordedFees(nov.classes), 26277);
  // what is stored reads back the same
  assert.equal(JSON.stringify(parseRecordedClasses(JSON.stringify(nov.classes))), JSON.stringify(nov.classes));
  const y = yearReport([nov, aug]);
  assert.deepEqual(y.columns.map((c) => c.paidOn), ["2026-08-10", "2026-11-10"]); // in date order, whatever order they were recorded in
  assert.equal(y.total, recordedPaid(nov.classes) + recordedPaid(aug.classes));
  assert.equal(y.fees, recordedFees(nov.classes) + recordedFees(aug.classes));
  const [a, b] = y.classes;
  assert.equal(a.rows.length, 9);
  assert.equal(a.rows[0].cents[1], 85425);
  assert.equal(a.rows[0].total, a.rows[0].cents[0] + 85425);
  assert.equal(b.rows[0].kind, "fee"); // the management fee is its own row, first
  assert.equal(b.rows[0].cents[1], 26277);
  assert.deepEqual(b.totals, [recordedPaid([aug.classes[1]]), 875895]);
});

test("an investor added later in the year gets a row with nothing in the earlier columns", async () => {
  const { snapshotClasses, yearReport } = await import("../src/lib/distribution");
  const early = { id: "a", dealId: "x", dealName: "X", name: "", paidOn: "2026-03-01", totalCents: 100000, classes: snapshotClasses({ id: "x", name: "X", classes: [{ name: "Class A", percent: 100, feePct: 0, investors: [{ name: "Pat Example", position: "1", invested: 100 }] }] }, [{ total: 100000, fee: 0, payments: [100000], shares: [100], paid: 100000, leftover: 0 }]) };
  const late = { id: "b", dealId: "x", dealName: "X", name: "", paidOn: "2026-09-01", totalCents: 100000, classes: snapshotClasses({ id: "x", name: "X", classes: [{ name: "Class A", percent: 100, feePct: 0, investors: [{ name: "Pat Example", position: "1", invested: 100 }, { name: "Sam Sample", position: "2", invested: 100 }] }] }, [{ total: 100000, fee: 0, payments: [50000, 50000], shares: [50, 50], paid: 100000, leftover: 0 }]) };
  const rows = yearReport([late, early]).classes[0].rows;
  assert.deepEqual(rows.map((r) => [r.name, r.cents, r.total]), [["Pat Example", [100000, 50000], 150000], ["Sam Sample", [0, 50000], 50000]]);
});

test("the accountant's file has one line per payment, with names that hold a comma kept whole", async () => {
  const { snapshotClasses, reportCsv } = await import("../src/lib/distribution");
  const classes = snapshotClasses({ id: "x", name: "X", classes: [{ name: "Class B", percent: 100, feePct: 3, feeTo: "Manager, LLC", feePosition: "9", investors: [{ name: "Pat Example", position: "1", invested: 25000 }] }] }, [{ total: 100000, fee: 3000, payments: [97000], shares: [97], paid: 100000, leftover: 0 }]);
  const lines = reportCsv([{ id: "a", dealId: "x", dealName: "X", name: "Q1", paidOn: "2026-03-01", totalCents: 100000, classes }]).trim().split("\r\n");
  assert.equal(lines[0], "Deal,Distribution,Paid on,Class,Position,Paid to,Type,Amount in the class,Payment");
  assert.equal(lines[1], 'X,Q1,2026-03-01,Class B,9,"Manager, LLC",Management fee,,30.00');
  assert.equal(lines[2], "X,Q1,2026-03-01,Class B,1,Pat Example,Distribution,25000.00,970.00");
});

test("a paid-on date is a real calendar date", async () => {
  const { isPlainDate, dateText } = await import("../src/lib/distribution");
  assert.ok(isPlainDate("2026-11-10") && !isPlainDate("2026-02-30") && !isPlainDate("11/10/2026") && !isPlainDate(""));
  assert.equal(dateText("2026-11-10"), "Nov 10, 2026");
});
