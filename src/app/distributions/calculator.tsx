"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { dealPayments, money, parseMoney, percentText, recipientTotals, splitTotal, type ClassResult, type DistClass, type DistDeal } from "@/lib/distribution";
import { saveDistributionDeal } from "./actions";

/**
 * The distribution calculator: pick the deal, type the total, read each class's total and each investor's payment. A class total
 * can be typed over when a distribution is not split the usual way. "Edit the setup" changes the shares, fees and investors.
 */
export function DistributionCalculator({ deals }: { deals: DistDeal[] }) {
  const [dealId, setDealId] = useState(deals[0].id);
  const [totalText, setTotalText] = useState("");
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState(false);
  const deal = deals.find((d) => d.id === dealId) ?? deals[0];

  const total = parseMoney(totalText);
  const typedCents = deal.classes.map((_, i) => (typed[i]?.trim() ? parseMoney(typed[i]) : null));
  const anyTyped = typedCents.some((c) => c != null);
  const results: ClassResult[] | null = total != null || anyTyped ? dealPayments(total ?? 0, deal, typedCents) : null;
  const split = total != null ? splitTotal(total, deal.classes.map((c) => c.percent)) : null;
  const paid = results?.reduce((a, r) => a + r.paid, 0) ?? 0;
  const classSum = results?.reduce((a, r) => a + r.total, 0) ?? 0;
  const twice = results ? recipientTotals(deal, results) : [];
  const percentSum = deal.classes.reduce((a, c) => a + c.percent, 0);

  const pick = (id: string) => {
    setDealId(id);
    setTotalText("");
    setTyped({});
    setEditing(false);
  };

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-end gap-x-6 gap-y-3 p-4">
        <div>
          <div className="label">Deal</div>
          <div className="flex overflow-hidden rounded-md border border-line">
            {deals.map((d) => (
              <button key={d.id} type="button" onClick={() => pick(d.id)} className={`px-4 py-2 text-sm font-semibold ${d.id === deal.id ? "bg-ink text-white" : "bg-paper hover:bg-cream"}`}>
                {d.name}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="label" htmlFor="distTotal">
            Total distribution
          </label>
          <div className="flex items-center gap-2">
            <span className="text-lg text-muted">$</span>
            <input
              id="distTotal"
              inputMode="decimal"
              autoFocus
              value={totalText}
              onChange={(e) => {
                setTotalText(e.target.value);
                setTyped({});
              }}
              placeholder={deal.example ? deal.example.toLocaleString("en-US") : "0"}
              className="input w-48 text-lg font-semibold tabular-nums"
            />
          </div>
        </div>
        <div className="min-w-0 flex-1 text-sm">
          {totalText.trim() && total == null && <div className="text-red-700">That is not an amount. Type digits, like 13,315 or 13315.50.</div>}
          {results && (
            <div className="space-y-0.5">
              <div>
                <b className="tabular-nums">{money(paid)}</b> paid out of <b className="tabular-nums">{money(classSum)}</b>
                {classSum - paid > 0 && <span className="text-muted"> · {money(classSum - paid)} is left from rounding each payment down to the cent</span>}
              </div>
              {anyTyped && total != null && classSum !== total && <div className="text-amber-700">The class totals you typed add up to {money(classSum)}, not the {money(total)} above.</div>}
              {twice.map((r) => (
                <div key={r.name} className="text-muted">
                  {r.name} receives <b className="tabular-nums text-ink">{money(r.cents)}</b> in all, across {r.parts} lines
                </div>
              ))}
            </div>
          )}
          {!results && !totalText.trim() && <div className="text-muted">Type the total and every payment fills in below.</div>}
        </div>
        <button type="button" onClick={() => setEditing((e) => !e)} className="btn-secondary">
          {editing ? "Close the setup" : "Edit the setup"}
        </button>
      </div>

      {Math.abs(percentSum - 100) > 0.0005 && !editing && <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">The classes&apos; shares of the total add up to {percentText(percentSum)}, not 100%. The total is split in those proportions all the same; fix the shares under Edit the setup.</div>}

      {editing ? (
        <Setup key={deal.id} deal={deal} onDone={() => setEditing(false)} />
      ) : (
        <div className={`grid items-start gap-4 ${deal.classes.length > 2 ? "2xl:grid-cols-3 xl:grid-cols-2" : "xl:grid-cols-2"}`}>
          {deal.classes.map((c, i) => (
            <ClassCard key={i} cls={c} result={results?.[i] ?? null} usual={split?.[i] ?? null} typed={typed[i] ?? ""} onTyped={(v) => setTyped((t) => ({ ...t, [i]: v }))} />
          ))}
        </div>
      )}
    </div>
  );
}

function ClassCard({ cls, result, usual, typed, onTyped }: { cls: DistClass; result: ClassResult | null; usual: number | null; typed: string; onTyped: (v: string) => void }) {
  const [copied, setCopied] = useState(false);
  const pool = cls.investors.reduce((a, i) => a + i.invested, 0);
  const share = (invested: number) => (pool ? (invested / pool) * (100 - cls.feePct) : 0);
  const amount = (cents: number | undefined) => (result && cents != null ? money(cents) : "");
  const copy = () => {
    if (!result) return;
    const rows = [...(cls.feePct > 0 ? [[cls.feePosition ?? "", cls.feeTo ?? "Management fee", (result.fee / 100).toFixed(2)]] : []), ...cls.investors.map((inv, i) => [inv.position ?? "", inv.name, ((result.payments[i] ?? 0) / 100).toFixed(2)])];
    navigator.clipboard.writeText(rows.map((r) => r.join("\t")).join("\n")).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-cream px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{cls.name || "Class"}</div>
          <div className="text-xs text-muted">
            {percentText(cls.percent)} of the total · {cls.feePct > 0 ? `${cls.feePct}% management fee to ${cls.feeTo || "the manager"}` : "no management fee"}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] uppercase tracking-wide text-muted">Class total</div>
          <div className="flex items-center gap-1">
            <span className="text-muted">$</span>
            <input
              inputMode="decimal"
              value={typed}
              onChange={(e) => onTyped(e.target.value)}
              placeholder={usual != null ? (usual / 100).toLocaleString("en-US", { minimumFractionDigits: 2 }) : "0.00"}
              title="Worked out from the total. Type over it for a distribution that is not split the usual way; clear it to go back."
              className={`w-32 rounded-md border px-2 py-1 text-right font-semibold tabular-nums ${typed.trim() ? "border-amber-400 bg-amber-50" : "border-line bg-paper"}`}
            />
          </div>
        </div>
      </div>
      <table className="table dense w-full">
        <thead>
          <tr>
            <th className="w-16 text-left">Position</th>
            <th className="text-left">Investor</th>
            <th className="w-24 text-right" title="This investor's percent of the class total, after the management fee">
              Share
            </th>
            <th className="w-28 text-right">Payment</th>
          </tr>
        </thead>
        <tbody>
          {cls.feePct > 0 && (
            <tr className="bg-sky/20">
              <td className="tabular-nums text-muted">{cls.feePosition}</td>
              <td>
                {cls.feeTo || "Management fee"} <span className="text-xs text-muted">· management fee</span>
              </td>
              <td className="text-right tabular-nums">{percentText(cls.feePct, 5)}</td>
              <td className="text-right font-semibold tabular-nums">{amount(result?.fee)}</td>
            </tr>
          )}
          {cls.investors.map((inv, i) => (
            <tr key={i}>
              <td className="tabular-nums text-muted">{inv.position}</td>
              <td>{inv.name}</td>
              <td className="text-right tabular-nums">{percentText(share(inv.invested), 5)}</td>
              <td className="text-right font-semibold tabular-nums">{amount(result?.payments[i])}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-line">
            <td />
            <td className="font-semibold">
              Paid out
              {result && result.leftover > 0 && <span className="ml-2 text-xs font-normal text-muted">{money(result.leftover)} left from rounding down</span>}
            </td>
            <td className="text-right tabular-nums text-muted">{cls.investors.length ? "100%" : ""}</td>
            <td className="text-right font-semibold tabular-nums">{amount(result?.paid)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="flex justify-end border-t border-line px-3 py-2">
        <button type="button" onClick={copy} disabled={!result} className="text-xs text-muted hover:text-ink hover:underline disabled:opacity-40" title="Copies position, investor and payment, ready to paste into a spreadsheet">
          {copied ? "Copied" : "Copy this class"}
        </button>
      </div>
    </div>
  );
}

/** The setup for one deal: each class's share of the total and fee, and each investor's amount in the class. */
function Setup({ deal, onDone }: { deal: DistDeal; onDone: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<DistDeal>(() => JSON.parse(JSON.stringify(deal)) as DistDeal);
  const [state, setState] = useState<"idle" | "saving">("idle");
  const [error, setError] = useState("");
  const num = (v: string) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const setClass = (ci: number, patch: Partial<DistClass>) => setDraft((d) => ({ ...d, classes: d.classes.map((c, i) => (i === ci ? { ...c, ...patch } : c)) }));
  const setInvestor = (ci: number, ii: number, patch: Partial<DistClass["investors"][number]>) => setClass(ci, { investors: draft.classes[ci].investors.map((inv, i) => (i === ii ? { ...inv, ...patch } : inv)) });
  const percentSum = draft.classes.reduce((a, c) => a + c.percent, 0);
  const save = async () => {
    setState("saving");
    setError("");
    const r = await saveDistributionDeal(draft).catch(() => ({ ok: false as const, error: "Could not save. Try again." }));
    setState("idle");
    if (!r.ok) return setError(r.error);
    router.refresh();
    onDone();
  };
  const cell = "w-full rounded border border-line bg-paper px-2 py-1 text-sm";
  return (
    <div className="card space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm font-semibold" htmlFor="distDealName">
          Deal name
        </label>
        <input id="distDealName" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} className="input max-w-xs" />
        <span className={`text-sm ${Math.abs(percentSum - 100) > 0.0005 ? "text-amber-700" : "text-muted"}`}>The classes&apos; shares add up to {percentText(percentSum)}{Math.abs(percentSum - 100) > 0.0005 ? "; they should add up to 100%" : ""}</span>
        <div className="ml-auto flex items-center gap-2">
          {error && <span className="text-sm text-red-700">{error}</span>}
          <button type="button" onClick={onDone} className="btn-ghost">
            Cancel
          </button>
          <button type="button" onClick={save} disabled={state === "saving"} className="btn-primary">
            {state === "saving" ? "Saving…" : "Save the setup"}
          </button>
        </div>
      </div>
      <p className="text-xs text-muted">
        Amount in the class sets each investor&apos;s share: only the proportions between investors of the same class matter. The fee is taken off the class total first and paid to the name beside it.
      </p>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        {draft.classes.map((c, ci) => (
          <div key={ci} className="rounded-md border border-line">
            <div className="grid grid-cols-[1fr_110px_90px] gap-2 border-b border-line bg-cream p-3">
              <label className="text-xs text-muted">
                Class name
                <input value={c.name} onChange={(e) => setClass(ci, { name: e.target.value })} className={cell} />
              </label>
              <label className="text-xs text-muted">
                % of the total
                <input type="number" step="any" min={0} value={c.percent} onChange={(e) => setClass(ci, { percent: num(e.target.value) })} className={`${cell} text-right tabular-nums`} />
              </label>
              <label className="text-xs text-muted">
                Fee %
                <input type="number" step="any" min={0} max={100} value={c.feePct} onChange={(e) => setClass(ci, { feePct: num(e.target.value) })} className={`${cell} text-right tabular-nums`} />
              </label>
              {c.feePct > 0 && (
                <>
                  <label className="text-xs text-muted">
                    Fee is paid to
                    <input value={c.feeTo ?? ""} onChange={(e) => setClass(ci, { feeTo: e.target.value })} className={cell} />
                  </label>
                  <label className="text-xs text-muted">
                    Its position
                    <input value={c.feePosition ?? ""} onChange={(e) => setClass(ci, { feePosition: e.target.value })} className={cell} />
                  </label>
                </>
              )}
            </div>
            <div className="space-y-1 p-3">
              <div className="grid grid-cols-[70px_1fr_130px_28px] gap-2 text-xs text-muted">
                <span>Position</span>
                <span>Investor</span>
                <span className="text-right">Amount in the class ($)</span>
                <span />
              </div>
              {c.investors.map((inv, ii) => (
                <div key={ii} className="grid grid-cols-[70px_1fr_130px_28px] gap-2">
                  <input value={inv.position ?? ""} onChange={(e) => setInvestor(ci, ii, { position: e.target.value })} className={cell} aria-label="Position" />
                  <input value={inv.name} onChange={(e) => setInvestor(ci, ii, { name: e.target.value })} className={cell} aria-label="Investor" />
                  <input type="number" step="any" min={0} value={inv.invested} onChange={(e) => setInvestor(ci, ii, { invested: num(e.target.value) })} className={`${cell} text-right tabular-nums`} aria-label="Amount in the class" />
                  <button type="button" onClick={() => setClass(ci, { investors: c.investors.filter((_, i) => i !== ii) })} className="rounded text-muted hover:bg-cream hover:text-red-700" title="Take this investor off the class" aria-label="Remove investor">
                    ×
                  </button>
                </div>
              ))}
              <div className="flex justify-between pt-1">
                <button type="button" onClick={() => setClass(ci, { investors: [...c.investors, { name: "", position: "", invested: 0 }] })} className="text-xs font-semibold hover:underline">
                  + Add an investor
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Remove ${c.name || "this class"} and its investors from ${draft.name}?`)) setDraft((d) => ({ ...d, classes: d.classes.filter((_, i) => i !== ci) }));
                  }}
                  className="text-xs text-muted hover:text-red-700 hover:underline"
                >
                  Remove this class
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => setDraft((d) => ({ ...d, classes: [...d.classes, { name: `Class ${String.fromCharCode(65 + d.classes.length)}`, percent: 0, feePct: 0, investors: [] }] }))} className="btn-secondary">
        + Add a class
      </button>
    </div>
  );
}
