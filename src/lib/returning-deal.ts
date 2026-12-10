/**
 * A deal that was lost and comes back is read as today's deal: its figures were already replaced from the new documents, and
 * its sponsor and property name are too (Jonathan, Dec 10, 2026). The tickets imported from HubSpot were named
 * "Person | Firm | Place": the person was kept as the sponsor and "Firm | Place" as the property. When one of them came
 * back with a new model, 40 fields were re-read and the deal email still opened "representing <the person, who had since
 * left the firm>... for the purchase of <Firm | Place>". Pure, so it is tested without a database.
 */
const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/\b(the|llc|inc|group|capital|partners|properties|property|real estate|holdings|company|companies|co|ltd)\b/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** "The Maple Group" and "Maple Group Inc" are one firm. */
export const sameFirm = (a: string | null | undefined, b: string | null | undefined) => norm(a) !== "" && norm(a) === norm(b);

/** The word to look a firm up by: the longest one left once "The", "Group", "Inc" and the like are gone. */
export const firmSearchWord = (name: string | null | undefined) => norm(name).split(" ").sort((a, b) => b.length - a.length)[0] ?? "";

export type ReturningNames = { propertyName?: string; sponsorName?: string; sponsorCompanyId?: string };

/**
 * What changes on the ticket. `firm` is the firm on file that the documents' sponsor names, when there is one.
 * A sponsor firm a person linked to the ticket is never replaced; RJL is never a sponsor.
 */
export function returningNames(
  deal: { propertyName: string | null; sponsorName: string | null; sponsorCompanyId: string | null },
  read: { propertyName: string | null; sponsorName: string | null },
  firm: { id: string; name: string } | null,
): ReturningNames {
  const out: ReturningNames = {};
  const property = (read.propertyName ?? "").trim();
  if (property && property.toLowerCase() !== (deal.propertyName ?? "").trim().toLowerCase()) out.propertyName = property;
  const sponsor = (read.sponsorName ?? "").trim();
  if (sponsor && !deal.sponsorCompanyId && !/^rjl\b/i.test(sponsor)) {
    if (firm) {
      out.sponsorCompanyId = firm.id;
      if (firm.name !== deal.sponsorName) out.sponsorName = firm.name;
    } else if (!sameFirm(deal.sponsorName, sponsor)) out.sponsorName = sponsor;
  }
  return out;
}
