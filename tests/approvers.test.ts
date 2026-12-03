import { test } from "node:test";
import assert from "node:assert/strict";
import { canEditCriteria, canManageUsers } from "../src/lib/session";

// Dec 3, 2026: Aviel's changes take effect without Jonathan's approval and he approves Data updates; who opens the CRM stays Jonathan's
test("Jonathan and Aviel change and approve the CRM's data; nobody else does", () => {
  assert.equal(canEditCriteria("jonathan@rjlcapadvisors.com"), true);
  assert.equal(canEditCriteria("Aviel@RJLCapAdvisors.com"), true);
  assert.equal(canEditCriteria("sample.person@rjlcapadvisors.com"), false);
  assert.equal(canEditCriteria(null), false);
});

test("who opens the CRM is Jonathan's alone", () => {
  assert.equal(canManageUsers("jonathan@rjlcapadvisors.com"), true);
  assert.equal(canManageUsers("aviel@rjlcapadvisors.com"), false);
  assert.equal(canManageUsers(undefined), false);
});
