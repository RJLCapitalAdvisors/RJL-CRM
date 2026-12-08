import { test } from "node:test";
import assert from "node:assert/strict";
import { audienceRoles, inAudience } from "../src/lib/blast-audience";

test("a blast may go to an ordinary address, whatever letters it has", async () => {
  const { blastAddressOk } = await import("../src/lib/blasts");
  // until Dec 8, 2026 the check had lost its backslashes and threw out any address with an s before the last dot
  for (const e of ["sam.ross@sunrise.example.com", "jess@example.com", "pat@example.co", "info@example-capital.com", "ir@example.org", "First.Last@Example.COM "]) assert.ok(blastAddressOk(e), e);
});

test("a blast never goes to an address that is not one, the team's own, or one nobody reads", async () => {
  const { blastAddressOk } = await import("../src/lib/blasts");
  for (const e of ["no at sign", "two words@example.com", "pat@example", "pat@example.com.com", "aviel@rjlcapadvisors.com", "noreply@example.com", "mailer-daemon@example.com"]) assert.ok(!blastAddressOk(e), e);
  assert.ok(blastAddressOk("pat@examplecom.com")); // "com" inside a name is not a doubled ending
});

test("the audience: sponsors, investors, both, or everyone with or without a label", () => {
  assert.deepEqual(audienceRoles("Both"), ["Sponsor", "Investor"]);
  assert.deepEqual(audienceRoles("All"), []);
  // a person is an investor by their own label or their firm's: blasts go to people, labels are often on the firm
  assert.ok(inAudience("Investor", [], ["Investor"]));
  assert.ok(inAudience("Investor", ["Investor"], []));
  assert.ok(!inAudience("Investor", ["Sponsor"], ["Broker"]));
  assert.ok(inAudience("Both", ["Sponsor"], []) && inAudience("Both", [], ["Investor"]));
  assert.ok(!inAudience("Both", [], []) && !inAudience("Both", ["Broker"], ["Lender"]));
  assert.ok(inAudience("All", [], []) && inAudience("All", ["Broker"], [])); // everyone includes the unlabelled
});

test("only a dead address removes a contact; a full mailbox or a server that is down does not", async () => {
  const { passingBounce } = await import("../src/lib/departures");
  assert.equal(passingBounce({ type: "Permanent", subType: "General", message: "550 5.1.1 user unknown" }), false);
  assert.equal(passingBounce({ type: "Permanent", subType: "Suppressed" }), false);
  assert.equal(passingBounce(null), false);
  assert.equal(passingBounce({ type: "Transient", subType: "General" }), true);
  assert.equal(passingBounce({ type: "Permanent", subType: "MailboxFull" }), true);
  assert.equal(passingBounce({ message: "452 4.2.2 over quota, try again later" }), true);
});
