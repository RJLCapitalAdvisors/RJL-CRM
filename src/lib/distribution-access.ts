import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/current-user";
import { DIST_KEY, parseDistConfig, type DistConfig } from "@/lib/distribution";

/**
 * The distribution calculator holds investors' names and what each is paid, so on the live site it opens for Jonathan alone
 * (the same list as Settings > Users). The local preview has no sign-in at all and opens it, read-only: saving always needs him.
 */
export async function mayOpenDistributions(): Promise<boolean> {
  const gated = Boolean(process.env.APP_PASSWORD || process.env.AZURE_CLIENT_ID);
  if (!gated) return true;
  return Boolean((await currentUser())?.canManageUsers);
}

export async function loadDistConfig(): Promise<DistConfig> {
  const row = await prisma.setting.findUnique({ where: { key: DIST_KEY } }).catch(() => null);
  return parseDistConfig(row?.value);
}
