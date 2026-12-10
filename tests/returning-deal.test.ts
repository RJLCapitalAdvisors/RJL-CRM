import { test } from "node:test";
import assert from "node:assert/strict";
import { firmSearchWord, returningNames, sameFirm } from "../src/lib/returning-deal";

test("a deal that comes back takes today's sponsor and property name, not the imported ticket's", () => {
  // an imported ticket "Person | Firm | Place": the person as the sponsor, "Firm | Place" as the property, no firm linked
  const imported = { propertyName: "Maple Group | Springfield, IL", sponsorName: "Pat Example", sponsorCompanyId: null };
  const firm = { id: "firm1", name: "Maple Group Inc" };
  assert.deepEqual(returningNames(imported, { propertyName: "Preserve at Oak Ridge", sponsorName: "The Maple Group" }, firm), { propertyName: "Preserve at Oak Ridge", sponsorCompanyId: "firm1", sponsorName: "Maple Group Inc" });
  // no firm on file by that name: the documents' own words
  assert.deepEqual(returningNames(imported, { propertyName: "Preserve at Oak Ridge", sponsorName: "The Maple Group" }, null), { propertyName: "Preserve at Oak Ridge", sponsorName: "The Maple Group" });
});

test("what a person set is left alone, and nothing is invented", () => {
  const linked = { propertyName: "Preserve at Oak Ridge", sponsorName: "Maple Group Inc", sponsorCompanyId: "firm1" };
  assert.deepEqual(returningNames(linked, { propertyName: "preserve at oak ridge", sponsorName: "Birch Partners" }, { id: "firm2", name: "Birch Partners" }), {}); // a linked firm is never replaced
  const loose = { propertyName: null, sponsorName: "Maple Group", sponsorCompanyId: null };
  assert.deepEqual(returningNames(loose, { propertyName: null, sponsorName: null }, null), {}); // the documents name nothing
  assert.deepEqual(returningNames(loose, { propertyName: null, sponsorName: "The Maple Group, LLC" }, null), {}); // the same firm in other words
  assert.deepEqual(returningNames(loose, { propertyName: null, sponsorName: "RJL Capital Advisors" }, null), {}); // RJL is never the sponsor
});

test("one firm under two spellings, and the word to look it up by", () => {
  assert.ok(sameFirm("The Maple Group", "Maple Group Inc"));
  assert.ok(!sameFirm("Maple Group", "Birch Group"));
  assert.ok(!sameFirm("", ""));
  assert.equal(firmSearchWord("The Maple Group Inc"), "maple");
  assert.equal(firmSearchWord(null), "");
});
