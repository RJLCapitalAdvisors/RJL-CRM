"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { Building2, Users, KanbanSquare, LayoutDashboard, Mail, FileText, Search, ClipboardList, Settings, MessageSquare, Home, ListChecks, BookOpen, Table2, Inbox, Map, Trash2, Coins, Sparkles, Calculator, PenLine, Send, History } from "lucide-react";
import { NavLink } from "@/components/nav-link";
import { ClaudeMeter } from "@/components/claude-meter";
import { DealContextNav } from "@/components/deal-context-nav";
import { ApartmentContextNav } from "@/components/apartment-context-nav";
import { isAcquisitionsPath, isIsraelPath } from "@/lib/workspace";

const CA_NAV = [
  { href: "/ask", label: "Ask the CRM", icon: MessageSquare },
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/deals", label: "Deals", icon: KanbanSquare },
  { href: "/companies", label: "Companies", icon: Building2 },
  { href: "/contacts", label: "Contacts", icon: Users },
  { href: "/investors", label: "Investor search", icon: Search },
  { href: "/sponsors", label: "Sponsor search", icon: Building2 },
  { href: "/reports", label: "Active progress reports", icon: ClipboardList },
  { href: "/campaigns", label: "Email blasts", icon: Mail },
  { href: "/templates", label: "Templates", icon: FileText },
  // investors' names and payments: shown to Jonathan alone (and in the local preview, which has no sign-in); the page checks again
  { href: "/distributions", label: "Distribution calculator", icon: Calculator, ownerOnly: true },
  { href: "/settings", label: "Settings", icon: Settings },
];

const AQ_NAV = [
  { href: "/acquisitions/ask", label: "Ask the CRM", icon: MessageSquare },
  { href: "/acquisitions", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/acquisitions/contacts", label: "Contacts", icon: Users },
  { href: "/acquisitions/companies", label: "Companies", icon: Building2 },
  { href: "/acquisitions/properties", label: "Properties", icon: Home, except: ["/acquisitions/properties/map"] },
  { href: "/acquisitions/properties/map", label: "Map View", icon: Map },
  { href: "/acquisitions/deals", label: "Deals", icon: KanbanSquare },
  { href: "/acquisitions/pipeline", label: "Pipeline", icon: ListChecks },
  { href: "/acquisitions/junk", label: "Junk", icon: Trash2 },
  { href: "/acquisitions/settings", label: "Settings", icon: Settings },
];

const IL_NAV = [
  { href: "/israel/ask", label: "Ask the CRM", icon: MessageSquare },
  { href: "/israel", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/israel/queue", label: "The Que", icon: Inbox },
  { href: "/israel/rents", label: "The Rents", icon: Coins },
  { href: "/israel/projects", label: "Projects", icon: Building2 },
  { href: "/israel/apartments", label: "Apartments", icon: Building2 },
  { href: "/israel/houses", label: "Houses", icon: Home, except: ["/israel/houses/map"] },
  { href: "/israel/houses/map", label: "Map View", icon: Map },
  { href: "/israel/companies", label: "Companies", icon: Building2 },
  { href: "/israel/contacts", label: "Contacts", icon: Users },
  { href: "/israel/deals", label: "Deals", icon: KanbanSquare },
  { href: "/israel/campaigns", label: "Email blasts", icon: Mail },
  { href: "/israel/templates", label: "Templates", icon: FileText },
  { href: "/israel/settings", label: "Settings", icon: Settings },
];

/**
 * One sidebar for both businesses. The two logos always sit side by side at the top; the one you are in is
 * highlighted and its pages are listed underneath. The body carries the `israel` class while you are in
 * RJL Israel so the accent turns royal blue.
 */
export function WorkspaceSidebar({ user, sides = [] }: { user: { name: string; owner?: boolean; workspaces?: string[]; granted?: string[]; accounts?: Partial<Record<"CA" | "IL" | "AQ", string>> } | null; sides?: ("CA" | "IL" | "AQ")[] }) {
  // a deployment that serves one side (Shawn's, CRM_SIDE=AQ) shows only that side's tile (Oct 7, 2026)
  const serves = (s: "CA" | "IL" | "AQ") => sides.length === 0 || sides.includes(s);
  // both logos always sit at the top. A side is faded until you sign in with the account for it (an
  // @rjlcapadvisors.com account for RJL Capital Advisors, an @rjlisrael.com account for RJL Israel); clicking a
  // faded tile starts that sign-in. Someone with both signs in twice. The team password opens both.
  const ws = user ? user.workspaces ?? [] : ["CA", "IL", "AQ"];
  const openCA = ws.includes("CA"), openIL = ws.includes("IL"), openAQ = ws.includes("AQ");
  // the Acquisitions tile shows for anyone granted that side, faded until its sign-in (same @rjlcapadvisors.com account) unlocks it here
  const showAQ = serves("AQ") && (openAQ || !user || (user.granted ?? []).includes("AQ"));
  const showCA = serves("CA"), showIL = serves("IL");
  const single = [showCA, showIL, showAQ].filter(Boolean).length === 1;
  const pathname = usePathname();
  const israel = isIsraelPath(pathname);
  const acquisitions = isAcquisitionsPath(pathname);
  const ca = !israel && !acquisitions;
  useEffect(() => {
    document.body.classList.toggle("israel", israel);
    document.body.classList.toggle("acquisitions", acquisitions);
  }, [israel, acquisitions]);

  const tile = (active: boolean, open: boolean) => `flex h-14 items-center justify-center rounded-lg border px-2 transition ${!open ? "border-dashed border-line opacity-35 grayscale hover:opacity-60" : active ? "border-sky-600 shadow-sm ring-2 ring-sky/40" : "border-line opacity-60 hover:opacity-100"}`;
  const signIn = (b: "CA" | "IL" | "AQ", next: string) => `/login?business=${b}&next=${encodeURIComponent(next)}`;
  return (
    <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line bg-cream">
      <div className={`grid gap-2 px-3 pt-4 ${single ? "grid-cols-1" : "grid-cols-2"}`}>
        {showCA && (
          <a href={openCA ? "/" : signIn("CA", "/")} aria-current={ca && openCA ? "page" : undefined} title={openCA ? "RJL Capital Advisors" : "Sign in with your @rjlcapadvisors.com account to open RJL Capital Advisors"} className={`${tile(ca, openCA)} bg-white`}>
            <Image src="/logo.png" alt="RJL Capital Advisors" width={180} height={64} priority className="h-auto w-full" />
          </a>
        )}
        {showIL && (
          <a href={openIL ? "/israel" : signIn("IL", "/israel")} aria-current={israel && openIL ? "page" : undefined} title={openIL ? "RJL Israel" : "Sign in with your @rjlisrael.com or @liviemisrael.com account to open RJL Israel"} className={`${tile(israel, openIL)} bg-[#161b21]`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/israel-logo.svg" alt="RJL Israel" className="h-auto w-full" />
          </a>
        )}
        {showAQ && (
          <a href={openAQ ? "/acquisitions" : signIn("AQ", "/acquisitions")} aria-current={acquisitions && openAQ ? "page" : undefined} title={openAQ ? "RJL Acquisitions" : "Sign in with your @rjlcapadvisors.com account to open RJL Acquisitions"} className={`${tile(acquisitions, openAQ)} ${single ? "mx-auto w-2/3" : "col-span-2 mx-auto w-1/2"}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/acquisitions-logo.svg" alt="RJL Acquisitions" className="h-auto w-full" />
          </a>
        )}
      </div>
      {user && !single && showCA && showIL && !(openCA && openIL) && <div className="px-4 pt-2 text-[11px] leading-snug text-muted">{openCA ? "RJL Israel is faded until you sign in with your @rjlisrael.com account. Click its logo." : "RJL Capital Advisors is faded until you sign in with your @rjlcapadvisors.com account. Click its logo."}</div>}
      {user && showAQ && !single && !openAQ && <div className="px-4 pt-2 text-[11px] leading-snug text-muted">RJL Acquisitions is faded until you click its logo and sign in once with your @rjlcapadvisors.com account.</div>}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3">{israel ? <Nav items={IL_NAV} apartmentSteps /> : acquisitions ? <Nav items={AQ_NAV} propertySteps /> : <Nav items={CA_NAV.filter((n) => !n.ownerOnly || !user || user.owner)} dealSteps />}</div>
      <div className="px-5 py-4 text-xs text-muted">
        {user ? (
          <>
            <div className="font-medium text-ink">{user.name}</div>
            {user.accounts?.CA && <div className="truncate" title={user.accounts.CA}>{user.accounts.CA}</div>}
            {user.accounts?.IL && <div className="truncate" title={user.accounts.IL}>{user.accounts.IL}</div>}
            {user.accounts?.AQ && user.accounts.AQ !== user.accounts.CA && <div className="truncate" title={user.accounts.AQ}>{user.accounts.AQ}</div>}
            <a href="/api/auth/logout" className="hover:underline">
              Sign out
            </a>
          </>
        ) : (
          <a href="/login" className="hover:underline">
            Sign in with Microsoft
          </a>
        )}
      </div>
      <ClaudeMeter />
    </aside>
  );
}

function Nav({ items, dealSteps = false, apartmentSteps = false, propertySteps = false }: { items: { href: string; label: string; icon: React.ComponentType<{ className?: string }>; exact?: boolean; except?: string[] }[]; dealSteps?: boolean; apartmentSteps?: boolean; propertySteps?: boolean }) {
  return (
    <nav className="flex flex-col gap-1 pb-2">
      {items.map((n) => (
        <div key={n.href}>
          <NavLink href={n.href} exact={n.exact} except={n.except}>
            <n.icon className="h-4 w-4" />
            {n.label}
          </NavLink>
          {dealSteps && n.href === "/templates" && <TemplatesSubnav />}
          {dealSteps && n.href === "/campaigns" && (
            <Suspense fallback={null}>
              <BlastSubnav />
            </Suspense>
          )}
          {dealSteps && n.href === "/settings" && <SettingsSubnav />}
          {dealSteps && n.href === "/deals" && (
            <Suspense fallback={null}>
              <DealContextNav section="deals" />
            </Suspense>
          )}
          {dealSteps && n.href === "/investors" && (
            <Suspense fallback={null}>
              <DealContextNav section="investors" />
            </Suspense>
          )}
          {dealSteps && n.href === "/sponsors" && (
            <Suspense fallback={null}>
              <DealContextNav section="sponsors" />
            </Suspense>
          )}
          {apartmentSteps && n.href === "/israel/templates" && <IlTemplatesSubnav />}
          {apartmentSteps && n.href === "/israel/settings" && <SideSettingsSubnav base="/israel/settings" />}
          {propertySteps && n.href === "/acquisitions/settings" && <SideSettingsSubnav base="/acquisitions/settings" />}
          {propertySteps && n.href === "/acquisitions/pipeline" && <AqPipelineSubnav />}
          {propertySteps && n.href === "/acquisitions/junk" && <AqJunkSubnav />}
          {propertySteps && n.href === "/acquisitions/contacts" && (
            <Suspense fallback={null}>
              <AqContactsSubnav />
            </Suspense>
          )}
          {apartmentSteps && n.href === "/israel/apartments" && (
            <Suspense fallback={null}>
              <ApartmentContextNav section="apartments" />
            </Suspense>
          )}
          {apartmentSteps && n.href === "/israel/houses" && (
            <Suspense fallback={null}>
              <ApartmentContextNav section="houses" />
            </Suspense>
          )}
        </div>
      ))}
    </nav>
  );
}

/**
 * Under Email blasts: the two pages of a blast, so it is plain which one is open (Jonathan, Dec 9, 2026). Page one is the email
 * and who gets it; page two is the send page. From page two, page one reopens that blast to change it; from a new blast, page two
 * is greyed until the draft exists. "Previous blasts" under them is the list of every blast with its numbers (Dec 10, 2026).
 */
function BlastSubnav() {
  const pathname = usePathname();
  const sp = useSearchParams();
  if (!pathname.startsWith("/campaigns")) return null;
  const onBuild = pathname === "/campaigns/new";
  const onList = pathname === "/campaigns";
  const sendId = !onBuild && pathname !== "/campaigns" ? pathname.split("/")[2] ?? null : null;
  const id = sendId ?? (onBuild ? sp.get("edit") : null);
  const row = "flex items-center gap-2 rounded px-2 py-1 text-xs";
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      <Link href={id ? `/campaigns/new?edit=${id}` : "/campaigns/new"} className={`${row} ${onBuild ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`} aria-current={onBuild ? "step" : undefined}>
        <PenLine className="h-3.5 w-3.5" />
        1. The email and who gets it
      </Link>
      {id ? (
        <Link href={`/campaigns/${id}`} className={`${row} ${sendId ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`} aria-current={sendId ? "step" : undefined}>
          <Send className="h-3.5 w-3.5" />
          2. Send
        </Link>
      ) : (
        <span className={`${row} cursor-default text-muted opacity-60`} title="Opens once the draft is created or scheduled on page one">
          <Send className="h-3.5 w-3.5" />
          2. Send
        </span>
      )}
      <Link href="/campaigns?list=1" className={`${row} ${onList ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`} aria-current={onList ? "page" : undefined}>
        <History className="h-3.5 w-3.5" />
        Previous blasts
      </Link>
    </div>
  );
}

/** Under Templates: the two things kept there. Shows while you are on either page. */
function TemplatesSubnav() {
  const pathname = usePathname();
  if (!pathname.startsWith("/templates")) return null;
  const onLists = pathname.startsWith("/templates/required-items");
  const items = [
    { href: "/templates", label: "Email templates", icon: Mail, on: !onLists },
    { href: "/templates/required-items", label: "Required Items Lists", icon: ListChecks, on: onLists },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${s.on ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <s.icon className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}

/** Under Settings: your own settings, and the people who use the CRM. Shows while you are on either page. */
function SettingsSubnav() {
  const pathname = usePathname();
  if (!pathname.startsWith("/settings")) return null;
  const onUsers = pathname.startsWith("/settings/users");
  const onRules = pathname.startsWith("/settings/underwriting");
  const onData = pathname.startsWith("/settings/data-rules");
  const onClaude = pathname.startsWith("/settings/claude-usage");
  const items = [
    { href: "/settings", label: "Settings", icon: Settings, on: !onUsers && !onRules && !onData && !onClaude },
    { href: "/settings/users", label: "Users", icon: Users, on: onUsers },
    { href: "/settings/underwriting", label: "Underwriting rules", icon: BookOpen, on: onRules },
    { href: "/settings/data-rules", label: "Data rules", icon: Table2, on: onData },
    { href: "/settings/claude-usage", label: "Claude usage", icon: Sparkles, on: onClaude },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${s.on ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <s.icon className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}

/** Under Pipeline on the Acquisitions side, always open: the Buyers, Operators and Deals pipeline lists (Jonathan, Sep 24, 2026); the Deals board is its own entry. */
function AqPipelineSubnav() {
  const pathname = usePathname();
  const items = [
    { href: "/acquisitions/pipeline/buyers", label: "Buyers Pipeline" },
    { href: "/acquisitions/pipeline/operators", label: "Operators Pipeline" },
    { href: "/acquisitions/pipeline/deals", label: "Deals Pipeline" },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${pathname.startsWith(s.href) ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <ListChecks className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}

/** Under Junk on the Acquisitions side, always open (Oct 5, 2026): the properties and the phone numbers sent to junk. */
function AqJunkSubnav() {
  const pathname = usePathname();
  const items = [
    { href: "/acquisitions/junk/properties", label: "Junk Properties", icon: Home },
    { href: "/acquisitions/junk/phones", label: "Junk Phone Numbers", icon: Trash2 },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${pathname.startsWith(s.href) ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <s.icon className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}

/** Under Contacts on the Acquisitions side, always open: Owners, Operators and Buyers, the list filtered to that role (Jonathan, Sep 22, 2026). */
function AqContactsSubnav() {
  const pathname = usePathname();
  const params = useSearchParams();
  const onContacts = pathname === "/acquisitions/contacts";
  const roles = onContacts ? params.getAll("role") : [];
  const items = [
    { href: "/acquisitions/contacts?role=Owner", label: "Owners", on: roles.length === 1 && roles[0] === "Owner" },
    { href: "/acquisitions/contacts?role=Operator", label: "Operators", on: roles.length === 1 && roles[0] === "Operator" },
    { href: "/acquisitions/contacts?role=Buyer", label: "Buyers", on: roles.length === 1 && roles[0] === "Buyer" },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${s.on ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <Users className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}

/** Under Settings on the Israel and Acquisitions sides: Users (the settings page itself) and Data rules. Shows while you are on either page. */
function SideSettingsSubnav({ base }: { base: string }) {
  const pathname = usePathname();
  if (!pathname.startsWith(base)) return null;
  const onData = pathname.startsWith(base + "/data-rules");
  const onImport = pathname.startsWith(base + "/import-instructions");
  const onClaude = pathname.startsWith(base + "/claude-usage");
  const items = [
    { href: base, label: "Users", icon: Users, on: !onData && !onImport && !onClaude },
    { href: base + "/data-rules", label: "Data rules", icon: Table2, on: onData },
    // Acquisitions only (Oct 5, 2026): the standing instructions every imported call list is read with
    ...(base.startsWith("/acquisitions") ? [{ href: base + "/import-instructions", label: "Import instructions", icon: BookOpen, on: onImport }] : []),
    { href: base + "/claude-usage", label: "Claude usage", icon: Sparkles, on: onClaude },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${s.on ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <s.icon className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}

/** Under Templates on the Israel side: email templates and the Required Items Lists. Shows while you are on either page. */
function IlTemplatesSubnav() {
  const pathname = usePathname();
  if (!pathname.startsWith("/israel/templates") && !pathname.startsWith("/israel/required-items")) return null;
  const onLists = pathname.startsWith("/israel/required-items");
  const onForms = pathname.startsWith("/israel/templates/forms");
  const items = [
    { href: "/israel/templates", label: "Email templates", icon: Mail, on: !onLists && !onForms },
    { href: "/israel/required-items", label: "Required Items Lists", icon: ListChecks, on: onLists },
    // the public forms a developer or broker fills in to submit a project, an apartment or a house (Jonathan, Oct 6, 2026)
    { href: "/israel/templates/forms", label: "Submission forms", icon: ClipboardList, on: onForms },
  ];
  return (
    <div className="ml-3 mt-0.5 mb-1 border-l-2 border-sky-600 pl-2">
      {items.map((s) => (
        <Link key={s.href} href={s.href} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${s.on ? "bg-sky text-ink font-medium" : "text-ink-soft hover:bg-sky/40"}`}>
          <s.icon className="h-3.5 w-3.5" />
          {s.label}
        </Link>
      ))}
    </div>
  );
}
