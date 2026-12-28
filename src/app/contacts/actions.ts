"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { toJson } from "@/lib/taxonomy";
import { inheritRoles } from "@/lib/roles";

const s = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

async function contactData(fd: FormData) {
  const acc = s(fd, "accredited");
  const companyId = s(fd, "companyId");
  const roles = await inheritRoles(fd.getAll("roles").map(String), companyId);
  return {
    firstName: s(fd, "firstName"),
    lastName: s(fd, "lastName"),
    email: s(fd, "email")?.toLowerCase() ?? null,
    phone: s(fd, "phone"),
    title: s(fd, "title"),
    linkedin: s(fd, "linkedin"),
    roles: toJson(roles),
    accredited: acc == null ? null : acc === "yes",
    streetAddress: s(fd, "streetAddress"),
    notes: s(fd, "notes"),
    companyId,
    ownerId: s(fd, "ownerId"),
    marketingContact: fd.get("marketingContact") === "on",
    unsubscribed: fd.get("unsubscribed") === "on",
  };
}

export async function createContact(fd: FormData) {
  const c = await prisma.contact.create({ data: await contactData(fd) });
  revalidatePath("/contacts");
  redirect(`/contacts/${c.id}`);
}

export async function updateContact(id: string, fd: FormData) {
  const data = await contactData(fd);
  // a corrected address is a new address: the bounce on the old one says nothing about it (a removed contact stays removed)
  const before = await prisma.contact.findUnique({ where: { id }, select: { email: true, bounceReason: true, departedAt: true } });
  const corrected = Boolean(before?.bounceReason && !before.departedAt && data.email && data.email !== (before.email ?? "").toLowerCase());
  await prisma.contact.update({ where: { id }, data: { ...data, ...(corrected ? { bounceReason: null } : {}) } });
  revalidatePath(`/contacts/${id}`);
  revalidatePath("/contacts");
}

export async function addContactNote(id: string, fd: FormData) {
  const body = s(fd, "body");
  if (!body) return;
  await logActivity({ type: "NOTE", body, contactId: id });
  revalidatePath(`/contacts/${id}`);
}

export async function searchCompanies(q: string) {
  if (!q.trim()) return [];
  return prisma.company.findMany({ where: { name: { contains: q.trim() } }, select: { id: true, name: true, city: true, state: true }, take: 10, orderBy: { name: "asc" } });
}
