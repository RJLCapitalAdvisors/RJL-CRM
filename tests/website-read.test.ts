import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blanksLeft, worthReading } from "../src/lib/enrich";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 15);
const full = {
  roles: '["Sponsor"]',
  website: "https://www.example.com",
  description: "Develops apartments in the Southeast.",
  streetAddress: "1 Main Street",
  city: "Atlanta",
  state: "GA",
  phone: "404 555 0100",
  linkedin: "https://www.linkedin.com/company/example",
  yearFounded: 1998,
  criteria: { assetClasses: '["Multifamily"]', geographyNotes: "Southeast" },
};

test("a company never read is read once", () => {
  assert.equal(worthReading({ ...full, enrichedAt: null }, NOW), true);
});

test("an email the week after a read does not read the website again", () => {
  const co = { ...full, criteria: { assetClasses: "[]", geographyNotes: null }, enrichedAt: new Date(NOW - 6 * DAY) };
  assert.equal(worthReading(co, NOW), false);
});

test("a sponsor still missing asset classes is read again after 30 days", () => {
  const co = { ...full, criteria: { assetClasses: "[]", geographyNotes: "Southeast" }, enrichedAt: new Date(NOW - 31 * DAY) };
  assert.deepEqual(blanksLeft(co), ["assetClasses"]);
  assert.equal(worthReading(co, NOW), true);
});

test("a record with nothing left to fill is never read again on its own", () => {
  assert.deepEqual(blanksLeft(full), []);
  assert.equal(worthReading({ ...full, enrichedAt: new Date(NOW - 400 * DAY) }, NOW), false);
});

test("an investor's criteria are not a reason to read: only a sponsor's asset classes come off a website", () => {
  const investor = { ...full, roles: '["Investor"]', criteria: null };
  assert.deepEqual(blanksLeft(investor), []);
  const both = { ...full, roles: '["Sponsor","Investor"]', criteria: { assetClasses: "[]", geographyNotes: null } };
  assert.deepEqual(blanksLeft(both), []);
});

test("an email to a sponsor does not force a fresh read", () => {
  const src = readFileSync("src/lib/activity.ts", "utf8");
  assert.ok(!/enrichCompany\([^)]*force/.test(src), "logActivity must leave the 30 day rule to enrichCompany");
});

test("the call read leaves room to finish its answer", () => {
  const src = readFileSync("src/lib/fireflies.ts", "utf8");
  const cap = Number((src.match(/max_tokens:\s*([\d_]+)/)?.[1] ?? "0").replace(/_/g, ""));
  assert.ok(cap >= 12_000, "thinking counts against max_tokens; 3,000 cut off 285 of 302 reads");
});
