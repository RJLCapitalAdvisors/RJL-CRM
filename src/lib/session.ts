/**
 * Signed session cookie for Microsoft sign-in. Payload is base64url JSON {u: userId, e: email, n: name, x: expiresMs};
 * signature is HMAC-SHA256(APP_SECRET, payload) as hex. Implemented with Web Crypto so the same code runs in
 * the proxy (edge-style runtime) and in server actions.
 */
export const SESSION_COOKIE = "rjl_user";
export const SESSION_DAYS = 30;

/** w: businesses unlocked in this browser (each by its own sign-in); a: the account that unlocked each one. */
export type Session = { u: string; e: string; n: string; x: number; w?: string[]; a?: Partial<Record<"CA" | "IL" | "AQ", string>> };

const enc = new TextEncoder();
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const unb64url = (s: string) => Buffer.from(s, "base64url").toString("utf8");

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signSession(s: Session, secret = process.env.APP_SECRET ?? "dev-secret") {
  const payload = b64url(JSON.stringify(s));
  return `${payload}.${await hmac(secret, payload)}`;
}

export async function verifySession(cookie: string | undefined, secret = process.env.APP_SECRET ?? "dev-secret"): Promise<Session | null> {
  if (!cookie) return null;
  const [payload, sig] = cookie.split(".");
  if (!payload || !sig) return null;
  const expected = await hmac(secret, payload);
  if (expected.length !== sig.length || expected !== sig) return null;
  try {
    const s = JSON.parse(unb64url(payload)) as Session;
    return s.x > Date.now() ? s : null;
  } catch {
    return null;
  }
}

/**
 * People whose changes to the CRM's data take effect at once and who approve everyone else's: investor criteria, roles, asset
 * classes and markets on a company, and everything under Data updates (criteria corrections, departures, deals marked lost,
 * duplicate tickets). Jonathan, and Aviel since Dec 3, 2026 ("I trust Aviel's judgement on everything pertaining to the CRM.
 * Could we allow him to make edits without me approving from now on?"). The CRM itself still never writes these without a person.
 */
export const CRITERIA_ADMINS = (process.env.CRITERIA_ADMINS ?? "jonathan@rjlcapadvisors.com,aviel@rjlcapadvisors.com").toLowerCase().split(/[,\s]+/).filter(Boolean);
/**
 * People who decide who opens the CRM (Settings > Users on each side: adding and removing people, invitations, which side a person
 * opens, whose mailbox is read). Jonathan only: this was one list with the one above until Dec 3, 2026, and approving data is not
 * handing out access.
 */
export const USER_ADMINS = (process.env.USER_ADMINS ?? "jonathan@rjlcapadvisors.com").toLowerCase().split(/[,\s]+/).filter(Boolean);
export const canManageUsers = (email: string | null | undefined) => Boolean(email && USER_ADMINS.includes(email.toLowerCase()));
export const canEditCriteria = (email: string | null | undefined) => Boolean(email && CRITERIA_ADMINS.includes(email.toLowerCase()));
