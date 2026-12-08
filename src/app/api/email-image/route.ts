import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/current-user";

export const maxDuration = 30;
const TYPES = ["image/png", "image/jpeg", "image/gif"]; // what every mail client shows; the designer converts anything else before it uploads
const MAX_BYTES = 3 * 1024 * 1024; // a Vercel request carries 4.5 MB; the designer scales a picture down to email size first

/**
 * Pictures for the email blast designer (Jonathan, Dec 8, 2026). POST takes one picture as the request body
 * (?name=&type=&width=&height=) and answers with the address the email will show it from; GET lists the latest ones so a
 * picture can be used again. Both are behind the sign-in gate. The picture itself is served by ./[id]/route.ts, without one.
 */
export async function POST(req: Request) {
  const me = await currentUser();
  if (!me) return Response.json({ ok: false, error: "Sign in with Microsoft first." }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  const type = (sp.get("type") ?? "").toLowerCase();
  const name = (sp.get("name") ?? "picture").replace(/[^\w.\- ]+/g, "").slice(0, 120) || "picture";
  if (!TYPES.includes(type)) return Response.json({ ok: false, error: "Use a PNG, JPG or GIF picture." }, { status: 400 });
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return Response.json({ ok: false, error: "The picture came through empty." }, { status: 400 });
  if (bytes.length > MAX_BYTES) return Response.json({ ok: false, error: "That picture is over 3 MB even after scaling; use a smaller one." }, { status: 413 });
  const num = (k: string) => { const n = Number(sp.get(k)); return Number.isInteger(n) && n > 0 && n < 20000 ? n : null; };
  const row = await prisma.emailImage.create({ data: { name, type, bytes, size: bytes.length, width: num("width"), height: num("height"), by: me.email }, select: { id: true, width: true, height: true } });
  return Response.json({ ok: true, id: row.id, src: `/api/email-image/${row.id}`, width: row.width, height: row.height });
}

export async function GET() {
  if (!(await currentUser())) return Response.json({ ok: false, error: "Sign in with Microsoft first." }, { status: 401 });
  const rows = await prisma.emailImage.findMany({ orderBy: { createdAt: "desc" }, take: 40, select: { id: true, name: true, size: true, width: true, height: true, createdAt: true } });
  return Response.json({ ok: true, images: rows.map((r) => ({ ...r, src: `/api/email-image/${r.id}` })) });
}
