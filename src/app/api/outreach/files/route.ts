import { currentUser } from "@/lib/current-user";
import { prisma } from "@/lib/db";
import { receiveReachFilePart, removeReachFile } from "@/lib/outreach";
import { reachFileParts } from "@/lib/reach-files";
import { signFileToken } from "@/lib/tokens";

export const maxDuration = 60;

/**
 * A file added to one reach out, beside the brochure (Jonathan, Dec 14, 2026). POST takes it in parts from the Send page
 * (a Vercel request carries at most 4.5 MB): ?deal=...&part=0&parts=2&name=...&size=...&type=... with the bytes as the
 * body, and answers with the file once the last part is in. DELETE ?deal=...&file=... takes it off. Both are behind the
 * sign-in gate, and a reach out someone else started is theirs to change (Nov 23, 2026).
 */
async function gate(dealId: string): Promise<{ email: string | null } | Response> {
  const me = await currentUser();
  if (!me) return Response.json({ ok: false, error: "Sign in with Microsoft first." }, { status: 401 });
  const deal = await prisma.deal.findUnique({ where: { id: dealId }, select: { stage: true, ownerId: true, owner: { select: { name: true } } } });
  if (!deal || deal.stage !== "Outreach") return Response.json({ ok: false, error: "That is not a reach out." }, { status: 404 });
  if (deal.ownerId && deal.ownerId !== me.id) return Response.json({ ok: false, error: `This reach out is ${deal.owner?.name?.split(" ")[0] ?? "a colleague"}'s; its files are theirs to change.` }, { status: 403 });
  return { email: me.email ?? null };
}

export async function POST(req: Request) {
  const sp = new URL(req.url).searchParams;
  const dealId = sp.get("deal") ?? "";
  const who = await gate(dealId);
  if (who instanceof Response) return who;
  const part = Number(sp.get("part"));
  const parts = Number(sp.get("parts"));
  const size = Number(sp.get("size"));
  const name = sp.get("name") ?? "";
  const contentType = sp.get("type") ?? "application/pdf";
  if (!Number.isInteger(part) || !Number.isInteger(parts) || part < 0 || part >= parts || !(size > 0) || parts !== reachFileParts(size) || !name) return Response.json({ ok: false, error: "bad upload request" }, { status: 400 });
  try {
    const bytes = new Uint8Array(await req.arrayBuffer());
    const r = await receiveReachFilePart(dealId, { part, parts, name, size, contentType, bytes, by: who.email });
    if (!r.file) return Response.json({ ok: true, done: false, received: r.received });
    return Response.json({ ok: true, done: true, file: { key: r.file.key, name: r.file.name, size: r.file.size, removeId: r.file.id, url: `/api/deals/${dealId}/files/${r.file.id}?t=${signFileToken(`file:${r.file.id}`)}&preview=1` } });
  } catch (e) {
    return Response.json({ ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 240) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const sp = new URL(req.url).searchParams;
  const dealId = sp.get("deal") ?? "";
  const who = await gate(dealId);
  if (who instanceof Response) return who;
  const r = await removeReachFile(dealId, sp.get("file") ?? "").catch((e) => ({ ok: false, reason: String(e instanceof Error ? e.message : e).slice(0, 240) }));
  return Response.json({ ok: r.ok, error: r.reason }, { status: r.ok ? 200 : 409 });
}
