"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function NavLink({ href, children, exact = false, except = [] }: { href: string; children: React.ReactNode; exact?: boolean; except?: string[] }) {
  const pathname = usePathname();
  const active = (href === "/" || exact ? pathname === href : pathname.startsWith(href)) && !except.some((x) => pathname.startsWith(x));
  return (
    <Link
      href={href}
      className={`flex h-9 items-center gap-3 overflow-hidden whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors ${
        active ? "bg-ink text-paper shadow-control" : "text-ink-soft hover:bg-sky/40 hover:text-ink"
      }`}
    >
      {children}
    </Link>
  );
}
