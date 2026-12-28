import { sendDueBlasts } from "@/lib/blasts";
import { syncAllMailboxes } from "@/lib/mail-sync";
import { servesSide } from "@/lib/side";

export const maxDuration = 300;

/** Scheduled blasts go out. Guarded by CRON_SECRET. Also runs from page loads (kickBlasts). Follow-ups have their own job, /api/cron/blast-followups, every ten minutes in business hours (Dec 28, 2026). */
export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const key = new URL(req.url).searchParams.get("key");
  const secret = process.env.CRON_SECRET;
  if (!secret || (auth !== `Bearer ${secret}` && key !== secret)) return new Response("Unauthorized", { status: 401 });
  if (!servesSide("CA") && !servesSide("IL")) return Response.json({ ok: true, skipped: "no blasts on this side" }); // Shawn's deployment (Oct 7, 2026)
  await syncAllMailboxes().catch(() => ({})); // replies to blasts are found in the team mailboxes
  const sent = await sendDueBlasts().catch((e) => String(e));
  return Response.json({ ok: true, blastsSent: sent });
}
