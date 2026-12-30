import Link from "next/link";
import { Search } from "lucide-react";
import { parseList, roleColor } from "@/lib/taxonomy";

/** The strip at the top of every page, kept to one line so the window below gets the room (Jonathan, Sep 18, 2026). `compact` is accepted for older callers and changes nothing. */
export function PageHeader({ title, subtitle, actions }: { title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; compact?: boolean }) {
  return (
    <div className="flex min-h-[48px] items-center justify-between gap-4 border-b border-line bg-paper px-6 py-1.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        <h1 className="text-[17px] font-semibold leading-6 tracking-tight">{title}</h1>
        {subtitle && <div className="truncate text-xs text-muted">{subtitle}</div>}
      </div>
      {actions && <div className="page-actions flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

/** `nowrap`: the chips stay on one line (the companies list: a firm with three roles keeps the row height of every other row; Jonathan, Sep 28, 2026). */
export function RoleChips({ roles, nowrap = false }: { roles: string | string[]; nowrap?: boolean }) {
  const list = Array.isArray(roles) ? roles : parseList(roles);
  if (!list.length) return <span className="text-muted">—</span>;
  return (
    <span className={`flex gap-1 ${nowrap ? "flex-nowrap whitespace-nowrap" : "flex-wrap"}`}>
      {list.map((r) => (
        <span key={r} className={`chip ${roleColor(r)}`}>
          {r}
        </span>
      ))}
    </span>
  );
}

export function Chips({ items, tone = "bg-cream text-ink", max }: { items: string | string[]; tone?: string; max?: number }) {
  const list = Array.isArray(items) ? items : parseList(items);
  if (!list.length) return <span className="text-muted">—</span>;
  const shown = max ? list.slice(0, max) : list;
  const rest = list.length - shown.length;
  return (
    <span className="flex flex-wrap gap-1" title={list.join(", ")}>
      {shown.map((r) => (
        <span key={r} className={`chip border border-line ${tone}`}>
          {r}
        </span>
      ))}
      {rest > 0 && <span className="chip text-muted">+{rest}</span>}
    </span>
  );
}

export function SearchForm({
  action,
  q,
  placeholder,
  children,
}: {
  action: string;
  q: string;
  placeholder: string;
  children?: React.ReactNode;
}) {
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input name="q" defaultValue={q} placeholder={placeholder} className="input w-72 pl-8" />
      </div>
      {children}
      <button className="btn-secondary" type="submit">
        Search
      </button>
    </form>
  );
}

export function Pager({
  page,
  pageSize,
  total,
  makeHref,
}: {
  page: number;
  pageSize: number;
  total: number;
  makeHref: (p: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="flex items-center justify-between border-t border-line bg-paper px-6 py-1.5 text-xs text-muted [&_.btn-secondary]:px-2.5 [&_.btn-secondary]:py-[3px] [&_.btn-secondary]:text-xs">
      <div>
        {from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}
      </div>
      <div className="flex items-center gap-2">
        {page > 1 ? (
          <Link className="btn-secondary" href={makeHref(page - 1)}>
            Previous
          </Link>
        ) : (
          <span className="btn-secondary opacity-40">Previous</span>
        )}
        <span>
          Page {page} of {pages}
        </span>
        {page < pages ? (
          <Link className="btn-secondary" href={makeHref(page + 1)}>
            Next
          </Link>
        ) : (
          <span className="btn-secondary opacity-40">Next</span>
        )}
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="label">{label}</div>
      <div className="text-sm">{children ?? <span className="text-muted">—</span>}</div>
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line-strong bg-paper/60 px-4 py-8 text-center text-sm text-muted">{children}</div>;
}
