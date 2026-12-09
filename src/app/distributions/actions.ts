"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireUsersAdmin } from "@/lib/current-user";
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
