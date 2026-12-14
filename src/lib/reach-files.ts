/**
 * A file added to one reach out (Jonathan, Dec 14, 2026: "a way in reach out emails to attach a new or specific pdf, in
 * addition to the brochure"). The brochure is one file for every reach out; these belong to the reach out they were added on
 * and go on its emails only. Pure rules here (what may be added, how it is cut into parts); the upload itself is in
 * outreach.ts, the route is /api/outreach/files and the button is on the Send page of a reach out.
 */

/** Graph upload sessions take ranges in multiples of 320 KiB; ten of them stay under the 4.5 MB a Vercel request may carry. */
export const REACH_PART_BYTES = 327_680 * 10;
/** With the brochure beside it the email has to stay well under the 35 MB at which Exchange refuses a message. */
export const REACH_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** How many files one reach out may carry beside the brochure. */
export const REACH_FILES_MAX = 5;

const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?)$/i;

/** The name as it is kept and as the recipient sees it: no path, none of the characters a mailbox or Windows refuses. */
export const cleanFileName = (name: string) => (name.split(/[\\/]/).pop() ?? "").replace(/[:*?"<>|]+/g, " ").replace(/\s+/g, " ").replace(/\s+(\.[a-z0-9]+)$/i, "$1").trim();

export const reachFileParts = (size: number) => Math.max(1, Math.ceil(size / REACH_PART_BYTES));

/** Why this file cannot be added, in words for the person, or null when it can. `have` is the names already going out (the brochure included). */
export function reachFileProblem(name: string, size: number, have: string[] = []): string | null {
  const clean = cleanFileName(name);
  if (!clean) return "The file has no name.";
  if (!DOCUMENT.test(clean)) return "Add a PDF, Word, Excel or PowerPoint file.";
  if (!(size > 0)) return "The file is empty.";
  if (size > REACH_FILE_MAX_BYTES) return `The file must be under 20 MB (this one is ${(size / 1_000_000).toFixed(1)} MB).`;
  if (have.some((n) => n.trim().toLowerCase() === clean.toLowerCase())) return `"${clean}" is already on this reach out. Remove it first to replace it.`;
  if (have.length > REACH_FILES_MAX) return `A reach out carries up to ${REACH_FILES_MAX} files beside the brochure. Remove one first.`;
  return null;
}
