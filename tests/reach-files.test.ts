import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanFileName, REACH_FILE_MAX_BYTES, REACH_PART_BYTES, reachFileParts, reachFileProblem } from "../src/lib/reach-files";

test("a PDF under the limit may be added; other kinds, empty and oversized files are refused in words", () => {
  assert.equal(reachFileProblem("Maple Group Overview.pdf", 900_000), null);
  assert.equal(reachFileProblem("Track record.XLSX", 40_000), null);
  assert.match(reachFileProblem("photo.png", 40_000) ?? "", /PDF, Word, Excel or PowerPoint/);
  assert.match(reachFileProblem("run.exe", 40_000) ?? "", /PDF, Word, Excel or PowerPoint/);
  assert.match(reachFileProblem("empty.pdf", 0) ?? "", /empty/);
  assert.match(reachFileProblem("big.pdf", REACH_FILE_MAX_BYTES + 1) ?? "", /under 20 MB/);
});

test("a name already going out is refused, whatever its capitals; a sixth file beside the brochure is refused", () => {
  const brochure = "Firm Brochure.pdf";
  assert.match(reachFileProblem("firm brochure.PDF", 1000, [brochure]) ?? "", /already on this reach out/);
  assert.equal(reachFileProblem("Other.pdf", 1000, [brochure]), null);
  const full = [brochure, "a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf"];
  assert.match(reachFileProblem("f.pdf", 1000, full) ?? "", /up to 5 files/);
  assert.equal(reachFileProblem("e.pdf", 1000, full.slice(0, 5)), null);
});

test("the name drops its path and the characters a mailbox refuses", () => {
  assert.equal(cleanFileName("C:\\Users\\someone\\Desktop\\One: Pager?.pdf"), "One Pager.pdf");
  assert.equal(cleanFileName("  spaced   out.pdf "), "spaced out.pdf");
});

test("a file is cut into parts a request can carry", () => {
  assert.equal(reachFileParts(1), 1);
  assert.equal(reachFileParts(REACH_PART_BYTES), 1);
  assert.equal(reachFileParts(REACH_PART_BYTES + 1), 2);
  assert.equal(reachFileParts(REACH_FILE_MAX_BYTES), 7);
});
