"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireUsersAdmin } from "@/lib/current-user";
import { dealPayments, isPlainDate, money, snapshotClasses } from "@/lib/distribution";
import { DIST_KEY, parseDistConfig, type DistDeal } from "@/lib/distribution";
import { loadDistConfig } from "@/lib/distribution-access";

/** Save one deal's setup (classes, shares, fees, investors). Jonathan only; the other deals are left as they are. */
export async function saveDistributionDeal(deal: DistDeal): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await requireUsersAdmin();
  } catch {
    return { ok: false, error: "Only Jonathan, signed in, can change the setup. Nothing was saved." };
  }
  // through the same tidying as a read, so what is stored is always what the calculator can open
  const clean = parseDistConfig(JSON.stringify({ deals: [deal] })).deals[0];
  if (!clean) return { ok: false, error: "That setup could not be read. Nothing was saved." };
  clean.classes = clean.classes.map((c) => ({ ...c, name: c.name.trim(), investors: c.investors.filter((i) => i.name.trim() || i.invested > 0).map((i) => ({ ...i, name: i.name.trim() })) }));
  const config = await loadDistConfig();
  const at = config.deals.findIndex((d) => d.id === clean.id);
  if (at >= 0) config.deals[at] = clean;
  else config.deals.push(clean);
  const value = JSON.stringify(config);
  await prisma.setting.upsert({ where: { key: DIST_KEY }, create: { key: DIST_KEY, value }, update: { value } });
  revalidatePath("/distributions");
  return { ok: true };
}

/**
 * Record a distribution as paid. The payments are worked out again here from the stored setup (the browser sends only the deal,
 * the total, any class totals typed over, a name and the date), and kept as a snapshot for the year report.
 */
export async function recordDistribution(input: { dealId: string; totalCents: number; typed: (number | null)[]; name: string; paidOn: string }): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  let me;
  try {
    me = await requireUsersAdmin();
  } catch {
    return { ok: false, error: "Only Jonathan, signed in, can record a distribution. Nothing was recorded." };
  }
  if (!isPlainDate(input.paidOn)) return { ok: false, error: "Pick the date it was paid." };
  const total = Math.round(Number(input.totalCents));
  if (!Number.isFinite(total) || total <= 0 || total > 2_000_000_000) return { ok: false, error: "Type the total first." };
  const deal = (await loadDistConfig()).deals.find((d) => d.id === input.dealId);
  if (!deal) return { ok: false, error: "That deal is not set up." };
  const typed = deal.classes.map((_, i) => (typeof input.typed?.[i] === "number" && Number.isFinite(input.typed[i]) && input.typed[i]! >= 0 ? Math.round(input.typed[i]!) : null));
  const results = dealPayments(total, deal, typed);
  const classSum = results.reduce((a, r) => a + r.total, 0);
  const same = await prisma.distributionRecord.findFirst({ where: { dealId: deal.id, paidOn: input.paidOn, totalCents: classSum }, select: { id: true } });
  if (same) return { ok: false, error: `${money(classSum)} on that date is already recorded for ${deal.name}. Delete that record first if it was a mistake.` };
  const row = await prisma.distributionRecord.create({
    data: { dealId: deal.id, dealName: deal.name, name: input.name.trim().slice(0, 120), paidOn: input.paidOn, totalCents: classSum, classes: JSON.stringify(snapshotClasses(deal, results, typed)), by: me.name },
    select: { id: true },
  });
  revalidatePath("/distributions");
  return { ok: true, id: row.id };
}

/** Take a recorded distribution off the books (one recorded by mistake). Jonathan only. */
export async function deleteDistribution(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await requireUsersAdmin();
  } catch {
    return { ok: false, error: "Only Jonathan, signed in, can delete a record." };
  }
  await prisma.distributionRecord.delete({ where: { id } }).catch(() => null);
  revalidatePath("/distributions");
  return { ok: true };
}
