import type { Metadata } from "next";
import { headers } from "next/headers";
import { currentUser } from "@/lib/current-user";
// Inter, served from the CRM itself (no outside font service): the one typeface of every page (design cleanup, Dec 30, 2026)
import "@fontsource-variable/inter/wght.css";
import "./globals.css";
import { WorkspaceSidebar } from "@/components/workspace-sidebar";
import { ClaudeCreditBanner } from "@/components/claude-meter";
import { SIDES } from "@/lib/side";
import { isAcquisitionsPath, isIsraelPath } from "@/lib/workspace";
import { kickAcquisitionsMailSync } from "@/lib/acquisitions-mail";
import { kickMailSync } from "@/lib/mail-sync";
import { kickIsraelMailSync } from "@/lib/israel-mail";

export const metadata: Metadata = {
  title: { default: "RJL CRM", template: "%s · RJL CRM" },
  description: "RJL Capital Advisors CRM",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [user, pathname] = await Promise.all([currentUser().catch(() => null), headers().then((h) => h.get("x-pathname") ?? "")]);
  // any page someone opens refreshes that side's email log in the background (throttled), so an email a teammate just
  // sent shows on the contact and company pages without waiting for the daily cron or a dashboard visit
  if (user && !pathname.startsWith("/api")) {
    if (isIsraelPath(pathname)) kickIsraelMailSync();
    else if (isAcquisitionsPath(pathname)) kickAcquisitionsMailSync();
    else kickMailSync();
  }
  return (
    <html lang="en">
      <body className={`flex min-h-screen ${isIsraelPath(pathname) ? "israel" : isAcquisitionsPath(pathname) ? "acquisitions" : ""}`}>
        <WorkspaceSidebar user={user ? { name: user.name, owner: user.canManageUsers, workspaces: user.workspaces, granted: user.granted, accounts: user.accounts } : null} sides={SIDES} />
        <main className="min-w-0 flex-1">
          <ClaudeCreditBanner />
          {children}
        </main>
      </body>
    </html>
  );
}
