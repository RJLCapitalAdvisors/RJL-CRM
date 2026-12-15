import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeReturnProfiles, RETURN_PROFILES } from "../src/lib/taxonomy";

test("Yield driven is a return profile, after the five risk buckets", () => {
  assert.deepEqual([...RETURN_PROFILES], ["Core", "Core+", "Light value-add", "Heavy value-add", "Opportunistic", "Yield driven"]);
});

test("an imported value lands on it however it is written, beside the others", () => {
  assert.deepEqual(normalizeReturnProfiles("Core+; Yield-Driven"), ["Core+", "Yield driven"]);
  assert.deepEqual(normalizeReturnProfiles("yield driven"), ["Yield driven"]);
  assert.deepEqual(normalizeReturnProfiles("Something else"), []);
});
