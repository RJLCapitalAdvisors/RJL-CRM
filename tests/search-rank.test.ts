import { test } from "node:test";
import assert from "node:assert/strict";
import { byMatch, matchRank } from "../src/lib/search-rank";

test("what starts with the words typed comes first, then a word inside, then the middle of a word", () => {
  assert.equal(matchRank("rem", ["Remington Partners"]), 0);
  assert.equal(matchRank("rem", ["North Remington"]), 1);
  assert.equal(matchRank("rem", ["Supreme Holdings"]), 2);
  assert.equal(matchRank("rem", ["Oak Capital"]), 3);
  assert.equal(matchRank("REM", ['"Remington" Partners']), 0); // a quote before the name does not count
  const firms = ["Supreme Holdings", "Advalorem Group", "North Remington", "Remington Partners", "Rembrandt Capital"];
  assert.deepEqual(byMatch("rem", firms, (f) => [f]), ["Remington Partners", "Rembrandt Capital", "North Remington", "Supreme Holdings", "Advalorem Group"]);
});

test("a person matches by first name, last name, email or firm, whichever starts with it", () => {
  assert.equal(matchRank("rem", ["Pat", "Remy", "pat@example.com", "Oak Capital"]), 0);
  assert.equal(matchRank("rem", ["Pat", "Example", "pat@example.com", "Supreme Holdings"]), 2);
  assert.equal(matchRank("pat rem", ["Pat", "Example", "pat@example.com", "Remington Partners"]), 0); // each word typed starts something
  assert.ok(matchRank("pat rem", ["Pat", "Example", "pat@example.com", "Supreme Holdings"]) > 0);
});

test("matches in the middle of a word show only when nothing starts with what was typed", async () => {
  const { startsFirst } = await import("../src/lib/search-rank");
  const firms = ["Supreme Holdings", "Advalorem Group", "North Remington", "Remington Partners"];
  assert.deepEqual(startsFirst("rem", firms, (f) => [f]), ["Remington Partners", "North Remington"]);
  assert.deepEqual(startsFirst("lorem", ["Supreme Holdings", "Advalorem Group"], (f) => [f]), ["Advalorem Group", "Supreme Holdings"]); // nothing starts with it: the middle match leads
});
