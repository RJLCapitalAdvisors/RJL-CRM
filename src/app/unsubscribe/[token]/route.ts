import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { verifyContactToken } from "@/lib/tokens";
import { UNSUBSCRIBED_NOTE } from "@/lib/blast-run";

/**
 * The unsubscribe link in every blast. Opening the link ASKS (a page with one button); pressing the button, or a mail
 * program's own one-click unsubscribe (RFC 8058, a POST), takes the person off.
 *
 * Why opening it no longer unsubscribes (Dec 10, 2026): mail security scanners open every link in an email the moment it
 * arrives. On the first blast (5,300 people) 914 contacts were marked unsubscribed, 730 of them within a minute of their
 * copy going out and 810 within five: scanners, not people. A scanner does not press a button.
 */
const shell = (title: string, inner: string) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"></head>
<body style="font-family:Helvetica,Arial,sans-serif;background:#f6f9fc;color:#1a2321;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
<div style="max-width:420px;padding:32px;background:#fff;border:1px solid #e6e2d3;border-radius:12px;text-align:center">
<h1 style="font-size:20px;margin:0 0 8px">${title}</h1>${inner}
<p style="margin:24px 0 0;font-size:12px;color:#6b716e">RJL Capital Advisors</p></div></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
const page = (title: string, body: string) => shell(title, `<p style="margin:0;color:#6b716e">${body}</p>`);
const ask = (body: string) =>
  shell(
    "Unsubscribe?",
    `<p style="margin:0 0 20px;color:#6b716e">${body}</p>
<form method="post"><button type="submit" style="font:inherit;font-weight:600;padding:10px 22px;border-radius:8px;border:0;background:#1a2321;color:#fff;cursor:pointer">Unsubscribe me</button></form>`
  );

type Who = { kind: "il" | "ca"; id: string; unsubscribed: boolean } | null;
async function find(token: string): Promise<Who | "bad"> {
  const id = verifyContactToken(token);
  if (!id) return "bad";
  if (id.startsWith("il:")) {
    const il = await prisma.ilContact.findUnique({ where: { id: id.slice(3) }, select: { id: true, unsubscribed: true } });
    return il ? { kind: "il", id: il.id, unsubscribed: il.unsubscribed } : null;
  }
  const c = await prisma.contact.findUnique({ where: { id }, select: { id: true, unsubscribed: true } });
  return c ? { kind: "ca", id: c.id, unsubscribed: c.unsubscribed } : null;
}
const done = (who: { kind: "il" | "ca" }) => page("You're unsubscribed", who.kind === "il" ? "You will no longer receive emails from us." : "You will no longer receive deal emails from us.");

/** Opening the link: nothing changes; the page asks. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const who = await find((await params).token);
  if (who === "bad") return page("Link not valid", "This unsubscribe link is not valid.");
  if (!who) return page("Link not valid", "We could not find this subscription.");
  if (who.unsubscribed) return done(who);
  return ask("Press the button and you will no longer receive emails from RJL Capital Advisors.");
}

/** The button on that page, and a mail program's one-click unsubscribe: the person comes off. */
export async function POST(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const who = await find((await params).token);
  if (who === "bad") return page("Link not valid", "This unsubscribe link is not valid.");
  if (!who) return page("Link not valid", "We could not find this subscription.");
  if (who.unsubscribed) return done(who);
  if (who.kind === "il") {
    // an RJL Israel contact: off the Israel blasts
    await prisma.ilContact.update({ where: { id: who.id }, data: { unsubscribed: true } });
    await prisma.ilCampaignRecipient.updateMany({ where: { contactId: who.id, status: "PENDING" }, data: { status: "UNSUBSCRIBED" } });
    await prisma.ilNote.create({ data: { contactId: who.id, body: "Unsubscribed from email blasts via link" } }).catch(() => null);
    return done(who);
  }
  await prisma.contact.update({ where: { id: who.id }, data: { unsubscribed: true } });
  await prisma.campaignRecipient.updateMany({ where: { contactId: who.id, status: "PENDING" }, data: { status: "UNSUBSCRIBED" } });
  await logActivity({ type: "NOTE", body: UNSUBSCRIBED_NOTE, contactId: who.id });
  return done(who);
}
