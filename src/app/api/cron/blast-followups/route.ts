import { prisma } from "@/lib/db";
import { followUpsDue, runFollowUps } from "@/lib/blasts";
import { BLAST_RUN_MS, followUpWindowOpen } from "@/lib/blast-run";
import { syncAllMailboxes } from "@/lib/mail-sync";
import { servesSide } from "@/lib/side";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Blast follow-ups, every ten minutes on weekdays (vercel.json; Dec 28, 2026). Everything due goes out the day it is due,
 * 9 to 5 New York, in runs of a few minutes until nobody is left. With nothing due, or outside those hours, it asks the
 * database one small question and stops. Guarded by CRON_SECRET.
 */
export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const key = new URL(req.url).searchParams.get("key");
  const secret = process.env.CRON_SECRET;
  if (!secret || (auth !== `Bearer ${secret}` && key !== secret)) return new Response("Unauthorized", { status: 401 });
  if (!servesSide("CA") && !servesSide("IL")) return Response.json({ ok: true, skipped: "no blasts on this side" });
  if (!followUpWindowOpen(new Date())) return Response.json({ ok: true, skipped: "outside weekday business hours in New York" });
  const started = Date.now();
  const due = await followUpsDue();
  if (!due) return Response.json({ ok: true, due: 0 });
  // someone who answered gets no follow-up, and answers are found in the team mailboxes: read them first unless they were read in the last 20 minutes
  const read = await prisma.user.aggregate({ where: { active: true }, _max: { mailSyncedAt: true } });
  if (!read._max.mailSyncedAt || Date.now() - read._max.mailSyncedAt.getTime() > 20 * 60_000) await syncAllMailboxes().catch(() => ({}));
  const budget = Math.min(BLAST_RUN_MS, 270_000 - (Date.now() - started));
  if (budget < 30_000) return Response.json({ ok: true, due, skipped: "reading the mailboxes took this run; the next one sends" });
  const followUps = await runFollowUps({ budgetMs: budget }).catch((e) => String(e));
  console.log("blast follow-ups:", JSON.stringify(followUps), "of", due, "due");
  return Response.json({ ok: true, due, followUps });
}
