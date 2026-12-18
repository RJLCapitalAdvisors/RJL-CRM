/**
 * Who is ticked at a firm on the Send page before anyone touches it there (Jonathan, Dec 1, 2026: Aviel ticks and stars people on
 * the company page while building a reach out, and "the contacts receiving are not always matching"). The company page's
 * "on deal emails" ticks are the list, all of them: a reach out used to tick only the first of them and a deal at most three.
 * With no ticks on the company page the usual people are ticked as before (three at most; one on a reach out).
 * A firm whose people were changed by hand on the Send page keeps that choice; so does a firm the email already went to.
 */
export type PickFirm = { rowId: string; status: number; people: { id: string }[]; primaryContactId: string; extraContactIds: string[]; defaultContactIds: string[]; picks?: string[]; addressTo?: string[] };

export const MAX_AUTO_TO = 3; // same as MAX_AUTO_RECIPIENTS in send-deal.ts

const here = (f: PickFirm, ids: string[]) => ids.filter((id, i, all) => all.indexOf(id) === i && f.people.some((p) => p.id === id));
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The people the CRM picks by itself: the row's own extra people, else the usual recipients; never more than three on a deal email, everyone on a follow-up. */
export const usualTo = (f: PickFirm, followup: boolean) => {
  const ids = here(f, f.extraContactIds.length ? [f.primaryContactId, ...f.extraContactIds] : f.defaultContactIds);
  return followup ? ids : ids.slice(0, MAX_AUTO_TO);
};

/** The people ticked "on deal emails" on the company page who can be written to. People put on this row by hand for this deal come first, so then there are none. */
export const companyPicks = (f: PickFirm) => (f.extraContactIds.length ? [] : here(f, f.picks ?? []));

/** The people ticked at a firm before anyone touches it on the Send page. */
export const autoTo = (f: PickFirm, followup: boolean) => {
  const picks = followup ? [] : companyPicks(f);
  return picks.length ? picks : usualTo(f, followup);
};

/** Was this firm's list of people changed by hand on the Send page? A page saved before Dec 1, 2026 did not record it: there, a saved list that is not what the CRM picked by itself was a hand's. */
export const touchedByHand = (f: PickFirm, savedTo: string[] | undefined, touched: string[] | undefined) => (touched ? touched.includes(f.rowId) : Boolean(savedTo) && !same(here(f, savedTo!), usualTo(f, false)));

/** Does the saved list of people stand for this firm, or does the company page decide? */
export const keepsSaved = (f: PickFirm, savedTo: string[] | undefined, touched: string[] | undefined) => {
  if (!savedTo) return false;
  if (f.status > 1) return true; // the email went out: the page shows who was picked for it
  if (!companyPicks(f).length) return true; // nothing ticked on the company page to follow
  return touchedByHand(f, savedTo, touched);
};

/**
 * Who a follow-up's greeting names before anyone touches it (Jonathan, Dec 16, 2026: the reach out went to two starred people and
 * opened "Hi A/B", and the follow-up to the same two opened "Hi B"). A follow-up is a reply on the email that went out, so it
 * greets the people that email greeted: the stars as they stood on its Send page, else the people starred on the company page.
 * Only people the email went to count. With nobody left the answer is empty, and the greeting falls back to the row's person
 * (autoGreet), or to everyone the email went to when that person was not among them.
 */
export const followupAddressTo = (sentTo: string[], starredOnSend: string[] | undefined, starredOnCompany: string[]) => {
  const among = (ids: string[]) => ids.filter((id, i, all) => all.indexOf(id) === i && sentTo.includes(id));
  const fromSend = among(starredOnSend ?? []);
  return fromSend.length ? fromSend : among(starredOnCompany);
};

/** The people the greeting names before anyone touches it: starred on the company page, else the row's person. */
/**
 * An email with no words in its body is not an edit, whatever it was saved as (Dec 18, 2026: the Follow ups page sat waiting on
 * its template, a click in the still-empty editor was taken for an edit, and the page saved an empty General marked "edited",
 * which then kept the template out every time the page opened: no subject, no text).
 */
export const emptyEmail = (d: { html?: string | null } | null | undefined): boolean => !(d?.html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#8203;|[\u200b\u00a0]/g, " ").trim();

export const autoGreet = (f: PickFirm) => (f.addressTo?.length ? f.addressTo : [f.primaryContactId]);
