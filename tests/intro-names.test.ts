import { test } from "node:test";
import assert from "node:assert/strict";
import { introParties, isBlindIntro, isNamedIntro } from "../src/lib/taxonomy";

test("a name with INTRO in front is an intro, however it is punctuated", () => {
  assert.equal(isNamedIntro("INTRO | Alder Capital | Birch Partners"), true);
  assert.equal(isNamedIntro("Intro - Alder Capital | Birch Partners"), true);
  assert.equal(isNamedIntro("intro: Alder Capital | Birch Partners"), true);
  assert.equal(isNamedIntro("Alder Capital | Birch Partners"), false);
  assert.equal(isNamedIntro("Alder Capital | Introductory Plaza"), false);
  assert.equal(isNamedIntro("Intro - Self Storage Operator"), false);
});

test("an INTRO ticket stays an intro after it picks up facts, files, an address or loses its import id", () => {
  const grown = { name: "INTRO | Alder Capital | Birch Partners", propertyName: "Birch Partners", propertyAddress: "1 Example Road", hubspotId: null, fileCount: 2, factCount: 9 };
  assert.equal(isBlindIntro(grown), true);
  assert.deepEqual(introParties(grown.name), ["Alder Capital", "Birch Partners"]);
  assert.deepEqual(introParties("Intro - Alder Capital | Birch Partners"), ["Alder Capital", "Birch Partners"]);
});

test("without the word in front, the old reading holds: two firms and nothing that makes it a deal", () => {
  const bare = { name: "Alder Capital | Birch Partners", propertyName: "Birch Partners", propertyAddress: null, hubspotId: "123", fileCount: 0, factCount: 0 };
  assert.equal(isBlindIntro(bare), true);
  assert.equal(isBlindIntro({ ...bare, factCount: 4 }), false);
  assert.equal(isBlindIntro({ ...bare, hubspotId: null }), false);
  assert.equal(isBlindIntro({ ...bare, name: "Alder Capital | 100 Main Street", propertyName: "100 Main Street" }), false);
});
