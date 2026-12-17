import { test } from "node:test";
import assert from "node:assert/strict";
import { engagementHtml } from "../src/lib/engagement";

// the standard letter is the one Jonathan sent on Dec 16, 2026 (fictional sponsor, address and groups here)
const html = engagementHtml({ firstName: "Dana", sponsor: "Example Sponsor", address: "1 Example St, Springfield, IL", groups: ["Beta Capital", "Alpha Partners"], signature: "<p>Signature</p>" });
const bullets = [...html.matchAll(/<li[^>]*><b>([^<]+):<\/b>/g)].map((m) => m[1]);

test("the engagement letter has seven bullets and no separate time period bullet", () => {
  assert.deepEqual(bullets, ["Address", "Sponsor", "Fees", "Carveouts", "Non-disclosure of list", "Non-circumvention", "Indemnity"]);
  assert.ok(!html.includes("Time Period Of Carveout"));
  assert.ok(html.includes("the following equity groups for a period of 30 days."));
});

test("non-circumvention is the one sentence, and the opening thanks the sponsor", () => {
  const nc = html.match(/<b>Non-circumvention:<\/b>([^<]*)</)?.[1].trim();
  assert.equal(nc, "During the engagement, Sponsor agrees not to engage in communications with any of the equity groups listed above without prior written consent from RJL Capital Advisors.");
  assert.ok(html.includes('by replying "confirmed." Thank you!'));
  assert.ok(html.includes("Beta Capital") && html.includes("Alpha Partners"));
});
