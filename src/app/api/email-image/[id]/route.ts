import { prisma } from "@/lib/db";

/**
 * One picture of an email blast, for the reader's mail client: no sign-in (src/proxy.ts lets this path through), and cached for
 * a year at the edge and in the client, so the database is read once per picture rather than once per open (a picture never
 * changes; a new upload is a new id).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const img = await prisma.emailImage.findUnique({ where: { id }, select: { type: true, bytes: true } }).catch(() => null);
  if (!img) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(img.bytes), { headers: { "Content-Type": img.type, "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
}
