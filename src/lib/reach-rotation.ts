/**
 * Who a reach out turns to at a firm that never answered (Jonathan, Dec 8, 2026: "If we don't have criteria on a group, and the
 * contact doesn't answer, I want it to automatically default to the next contact we have at the company for our next reach out").
 * The pure half: the database half is `reachRotation` in outreach.ts.
 *
 * A firm rotates when all of this holds: it is an investor reach out; the firm has no criteria on file; nobody is ticked for deal
 * emails on its company page (a person's choice stands); and an earlier reach out to it is still quiet (sent or followed up, no
 * answer). Then the people written to on those quiet reach outs are passed over for the next person on file, and once everyone
 * there has been tried it goes back to whoever was written to longest ago.
 */

/** Does a criteria row say anything? A row of empty lists and blanks is no criteria. */
export function hasCriteria(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  return Object.entries(row).some(([k, v]) => {
    if (k === "id" || k === "companyId" || k === "contactId" || k === "updatedAt") return false;
    if (v == null) return false;
    if (typeof v === "string") {
      const s = v.trim();
      if (!s) return false;
      if (s.startsWith("[")) {
        try {
          const a = JSON.parse(s);
          return !Array.isArray(a) || a.length > 0;
        } catch {
          return true;
        }
      }
      return true;
    }
    return true; // a number or a yes/no that was filled in
  });
}

/**
 * The next person at a firm: the first of `order` (the people who can be written to, best first) not yet tried; with everyone
 * tried, the one written to longest ago. `tried` maps a person to when they were last written to on a quiet reach out.
 */
export function nextReachContact(order: string[], tried: Map<string, number>): string | null {
  const people = order.filter((id, i) => order.indexOf(id) === i);
  if (!people.length) return null;
  const fresh = people.find((id) => !tried.has(id));
  if (fresh) return fresh;
  return [...people].sort((a, b) => tried.get(a)! - tried.get(b)!)[0];
}
