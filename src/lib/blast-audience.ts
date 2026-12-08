/**
 * Who a blast goes to (Jonathan, Dec 8, 2026: "every contact in our system should be included in email blasts. However, the first
 * filter should be Sponsor, Investor, Both, or Everyone (which would include unlabeled contacts)"). A person counts as an
 * investor or a sponsor by their own label or their firm's ("email blasts target contacts, not companies"): Both is everyone
 * with either label, Everyone adds the people with neither. Pure, so the blast form (a client page) can use it too.
 */
export type BlastAudience = "Sponsor" | "Investor" | "Both" | "All";
export const BLAST_AUDIENCES: { key: BlastAudience; label: string; words: string }[] = [
  { key: "Sponsor", label: "Sponsors", words: "sponsors" },
  { key: "Investor", label: "Investors", words: "investors" },
  { key: "Both", label: "Both", words: "sponsors and investors" },
  { key: "All", label: "Everyone", words: "everyone" },
];
/** The labels an audience looks for; none means no label is asked for at all. */
export const audienceRoles = (a: BlastAudience): string[] => (a === "All" ? [] : a === "Both" ? ["Sponsor", "Investor"] : [a]);
/** Is this person in the audience, given their own labels and their firm's? */
export const inAudience = (a: BlastAudience, own: string[], firm: string[]) => { const want = audienceRoles(a); return !want.length || want.some((r) => own.includes(r) || firm.includes(r)); };

/** The asset class token for a firm with no asset class on file (Jonathan, Dec 8, 2026: "MF and undefined, just in case our data isn't complete"). */
export const NO_CLASS = "Undefined";
/**
 * Does a firm with these asset classes on file belong in a blast narrowed to `want`? Nothing picked: everybody. A firm with none on
 * file is in only when Undefined is picked. Otherwise one of its classes has to be picked; a firm on file as agnostic matches any class.
 */
export function inClasses(have: string[], want: string[]): boolean {
  if (!want.length) return true;
  if (!have.length) return want.includes(NO_CLASS);
  const named = want.filter((w) => w !== NO_CLASS);
  return named.length > 0 && have.some((h) => named.includes(h) || /agnostic|all asset|any/i.test(h));
}
