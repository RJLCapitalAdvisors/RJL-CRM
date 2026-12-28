import { test } from "node:test";
import assert from "node:assert/strict";
import { removalNamesGroup } from "../src/lib/engagement-reply";

// Fictional firms. A sponsor who asks for one group out takes only that group out (Dec 28, 2026).
const g = (name: string, domain: string | null = null) => ({ name, companyId: name, domain });
const harbor = g("Harborline Real Estate Partners", "harborline.example");
const partners = g("Partners Collective");
const real = g("Real Yield Solutions");
const heron = g("Blue Heron Capital");
const anchor = g("Blue Anchor Group");

test("one group asked out does not take others that share a common word", () => {
  const asked = "Harborline Real Estate Partners";
  assert.equal(removalNamesGroup(asked, harbor), true);
  assert.equal(removalNamesGroup(asked, partners), false);
  assert.equal(removalNamesGroup(asked, real), false);
});

test("the sponsor's shorter ways of writing a group still find it", () => {
  for (const asked of ["Harborline", "Harborline Real Estate", "Harborline RE", "Harborline Partners", "Harborline Real Estate Partners LLC"]) assert.equal(removalNamesGroup(asked, harbor), true, asked);
  assert.equal(removalNamesGroup("Partners Collective", partners), true);
  assert.equal(removalNamesGroup("Real Yield", real), true);
});

test("a shared first word is not enough, and a common word alone names nobody", () => {
  assert.equal(removalNamesGroup("Blue Heron", heron), true);
  assert.equal(removalNamesGroup("Blue Heron", anchor), false);
  assert.equal(removalNamesGroup("Blue Anchor Group", heron), false);
  for (const asked of ["Real Estate", "Capital", "Estate Partners", "Group", ""]) for (const x of [harbor, real, heron, anchor]) assert.equal(removalNamesGroup(asked, x), false, `${asked} / ${x.name}`);
});
