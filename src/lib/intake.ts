import { claude } from "@/lib/claude";
import { cleanInterestRate } from "@/lib/rates";
import { FORMAT_RULES, loadUnderwritingRules } from "@/lib/underwriting-rules";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { houseText, cleanBusinessPlan, cleanSponsorBio } from "@/lib/style";
import { ASSET_CLASSES, US_STATES, strategyKind } from "@/lib/taxonomy";
import { AMORTIZATIONS, DEAL_HOLD_PERIODS, LENDER_TYPES, LOAN_TERMS, SELLER_PROFILES, SOURCING_OPTIONS, UNIT_MIXES } from "@/lib/taxonomy";
import { ASSUMPTION, RATE_INDEXES, parseSpread } from "@/lib/rates";

/** Detail fields that are dropdowns on the deal ticket: the extractor picks one of the options or leaves the field blank. Sentences about sourcing or the seller belong in the notes, not here. */
const ENUM_DETAILS: Record<string, readonly string[]> = { sourcing: SOURCING_OPTIONS, sellerProfile: SELLER_PROFILES };
import { CHECKLIST, uniqueChecklist, missingFor, type DealLikeForChecklist } from "@/lib/checklist";
import { loadChecklist } from "@/lib/required-items";

export const ExtractedDealSchema = z.object({
  sponsorName: z.string().nullable().describe("Company sponsoring / acquiring the deal (not the broker or forwarder)"),
  propertyName: z.string().nullable(),
  propertyAddress: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable().describe("Two-letter US state code"),
  assetClass: z.string().nullable().describe(`One of: ${ASSET_CLASSES.join(", ")}`),
  strategy: z.enum(["Acquisitions", "Development", "Recapitalization"]).nullable(), // Recapitalization is picked by a person (the deal page, the intake review, a forwarder's note); the extractor reads an existing building as Acquisitions
  requestType: z.enum(["Equity", "Debt", "Both"]).nullable(),
  requestedAmount: z.number().nullable().describe("US dollars, e.g. 12000000"),
  purchasePrice: z.number().nullable().describe("Purchase price or total project cost in USD"),
  totalEquity: z.number().nullable(),
  ltv: z.number().nullable().describe("Percent: total debt over purchase price"),
  ltc: z.number().nullable().describe("Percent: total debt over total capitalization"),
  loanTerm: z.string().nullable(),
  equityMultiple: z.number().nullable(),
  occupancy: z.number().nullable().describe("Percent"),
  onMarket: z.boolean().nullable(),
  sponsorExperience: z.string().nullable().describe("Sponsor bio, 3-4 sentences about the firm only: founding background, focus/strategy, geography, scale/track record. Nothing about this deal: no entitlements, zoning, grants, approvals, brokers or lender relationships. A principal is named by name and role, never by family relation ('X's father'). No return figures, no dashes."),
  summary: z.string().nullable().describe("Business plan for the investor email, 4-6 sentences max, flowing prose, no dashes as punctuation. Lead with location and market context, then anchor/key tenants (or the tenant/resident base), then the value-add thesis, which must never be left out (what the sponsor will do to create value: a departing tenant and who backfills it, vacancy and who leases it, a repositioning, a renovation), then notable physical attributes. No figures at all, in digits or in words: no percentages, dollars, dates, square footage, counts, returns. Leave out anything that has its own field: exit strategy, return projections, dollar costs, financial metrics, seller profile, lender type, close timeline, year built, square footage, unit count."),
  details: z.record(z.string(), z.string().nullable()).describe("Checklist answers by Required Items List key"),
  // underwriting snapshot
  units: z.number().nullable(),
  squareFeet: z.number().nullable(),
  yearBuilt: z.string().nullable(),
  unitMix: z.string().nullable(),
  totalCapitalization: z.number().nullable(),
  totalDebt: z.number().nullable(),
  executionType: z.string().nullable(),
  interestRate: z.string().nullable(),
  rateIndex: z.string().nullable(),
  rateSpreadBps: z.number().nullable(),
  lenderType: z.string().nullable(),
  irr: z.number().nullable(),
  capRateT12: z.number().nullable(),
  capRateY1: z.number().nullable(),
  yieldOnCost: z.number().nullable(),
  cashOnCash: z.number().nullable(),
  projectedSellout: z.number().nullable(),
  selloutPerUnit: z.number().nullable(),
  selloutPerFoot: z.number().nullable(),
  holdPeriod: z.string().nullable(),
  expectedClose: z.string().nullable(),
  amortization: z.string().nullable(),
  // land entitlement (Jonathan, Oct 6, 2026)
  entitledFor: z.string().nullable(),
  entitlementPhase: z.string().nullable(),
  entitlementOutstanding: z.string().nullable(),
  entitlementRisks: z.string().nullable(),
  landValueCurrent: z.number().nullable(),
  landValueEntitled: z.number().nullable(),
  entitlementBudget: z.number().nullable(),
  breakGroundDate: z.string().nullable(),
  verticalCost: z.number().nullable(),
  verticalDebt: z.number().nullable(),
  verticalDebtTerms: z.string().nullable(),
  verticalHold: z.string().nullable(),
  deliveryDate: z.string().nullable(),
  unlevered: z.boolean().nullable(),
  contactName: z.string().nullable().describe("Name of the person who sent the deal"),
  contactEmail: z.string().nullable(),
  confidenceNotes: z.string().nullable().describe("Anything ambiguous or inferred"),
});
export type ExtractedDeal = z.infer<typeof ExtractedDealSchema>;

export const EMPTY: ExtractedDeal = {
  sponsorName: null, propertyName: null, propertyAddress: null, city: null, state: null, assetClass: null, strategy: null,
  requestType: null, requestedAmount: null, purchasePrice: null, totalEquity: null, ltv: null, ltc: null, loanTerm: null, equityMultiple: null,
  occupancy: null, onMarket: null, sponsorExperience: null, summary: null,
  details: {} as ExtractedDeal["details"],
  units: null, squareFeet: null, yearBuilt: null, unitMix: null, totalCapitalization: null, totalDebt: null, executionType: null, interestRate: null, rateIndex: null, rateSpreadBps: null,
  lenderType: null, irr: null, capRateT12: null, capRateY1: null, yieldOnCost: null, cashOnCash: null, projectedSellout: null, selloutPerUnit: null, selloutPerFoot: null, holdPeriod: null, expectedClose: null, amortization: null,
  entitledFor: null, entitlementPhase: null, entitlementOutstanding: null, entitlementRisks: null, landValueCurrent: null, landValueEntitled: null, entitlementBudget: null, breakGroundDate: null, verticalCost: null, verticalDebt: null, verticalDebtTerms: null, verticalHold: null, deliveryDate: null, unlevered: null,
  contactName: null, contactEmail: null, confidenceNotes: null,
};

export function toChecklistDeal(d: ExtractedDeal): DealLikeForChecklist {
  return { strategy: d.strategy, assetClass: d.assetClass, occupancy: d.occupancy, summary: d.summary, sponsorExperience: d.sponsorExperience, onMarket: d.onMarket, ltv: d.ltv, loanTerm: d.loanTerm, amortization: d.amortization, expectedClose: d.expectedClose, purchasePrice: d.purchasePrice, yieldOnCost: d.yieldOnCost, projectedSellout: d.projectedSellout, selloutPerUnit: d.selloutPerUnit, selloutPerFoot: d.selloutPerFoot, unitMix: d.unitMix, entitledFor: d.entitledFor, entitlementPhase: d.entitlementPhase, entitlementOutstanding: d.entitlementOutstanding, entitlementRisks: d.entitlementRisks, landValueCurrent: d.landValueCurrent, landValueEntitled: d.landValueEntitled, entitlementBudget: d.entitlementBudget, details: d.details as Record<string, string | null> };
}

/** Keys of checklist items still unanswered, given the deal's strategy and asset class. */
export function missingItems(d: ExtractedDeal): string[] {
  return missingFor(toChecklistDeal(d)).map((it) => it.key);
}

export function claudeConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

// ---------- Claude extraction ----------
// The API limits structured-output schemas to 16 nullable/union fields, so Claude returns plain
// strings ("" = unknown) and we convert to the typed ExtractedDeal afterwards.
const str = (desc: string) => z.string().describe(desc + " Empty string if not stated.");
// built when called, so it carries the Required Items List as Jonathan last edited it, and only the items that apply to the
// deal in hand (a first, tiny call classifies the asset class and strategy): the API refuses a grammar that carries everything
export type ExtractScope = { assetClass: string | null; strategy: string | null };
const LAND_FIELDS = (scope: ExtractScope) =>
  scope.assetClass === "Land"
    ? {
        entitledFor: str(`Land deals only: the asset class the land is being entitled for, written as one of: ${ASSET_CLASSES.filter((a) => a !== "Land").join(", ")}.`),
        entitlementPhase: str("Land deals only: where the entitlement stands today (pre-application, application filed, hearings scheduled, approvals in hand, permits), one short line."),
        entitlementOutstanding: str("Land deals only: the approvals, hearings, permits, studies or agreements still needed before the land is fully entitled."),
        entitlementRisks: str("Land deals only: the entitlement risks as of today (opposition, zoning or plan changes, environmental, utilities and access, timing), as the sponsor describes them."),
        landValueCurrent: str("Land deals only: the as-is value of the unentitled land today in US dollars, digits only (appraisal, broker opinion or recent purchase price)."),
        landValueEntitled: str("Land deals only: the value of the land once fully entitled in US dollars, digits only."),
        entitlementBudget: str("Land deals only: the total entitlement budget INCLUDING the land price (land plus consultants, legal, fees, studies, carry), in US dollars, digits only; it is the land deal's total capitalization."),
        breakGroundDate: str("Land deals only: when construction starts once the land is entitled, as 'Month Year' or 'Q# Year'."),
        verticalCost: str("Land deals only: the all-in cost of the vertical build once entitled (the whole project's total development cost from the model), US dollars, digits only. On a land deal totalCapitalization is the land budget (land price plus entitlement budget), never this figure."),
        verticalDebt: str("Land deals only: the construction loan the build is underwritten with, US dollars, digits only. On a land deal totalDebt is only debt on the land itself today (usually 0), never the construction loan."),
        verticalDebtTerms: str("Land deals only: the construction loan's terms in one line (LTC, rate, term, amortization)."),
        verticalHold: str(`Land deals only: the hold period of the built asset, one of: ${DEAL_HOLD_PERIODS.join(", ")} (the closest).`),
        deliveryDate: str("Land deals only: when the built project opens or delivers, as 'Month Year' or 'Q# Year'."),
      }
    : {};
// Scoped first, one per key after (Nov 11, 2026, Glenwillow's 35 acres never reached the ticket): the live list carries each
// item once per window (residential, land, the default for every other class), and taking the first copy of each key before
// scoping kept the residential copies, which an industrial deal then filtered out, so the extractor got no detail questions at all.
const detailItems = (scope: ExtractScope) => {
  const all = CHECKLIST.filter((it) => !it.core);
  if (!scope.assetClass && !scope.strategy) return uniqueChecklist(all.filter((it) => !it.onlyAssetClasses?.every((c) => c === "Land")));
  const strat = strategyKind(scope.strategy) ?? undefined;
  return uniqueChecklist(
    all.filter((it) => {
      if (strat && !it.strategy.includes(strat as "Acquisitions" | "Development")) return false;
      if (scope.assetClass && it.onlyAssetClasses && !it.onlyAssetClasses.includes(scope.assetClass)) return false;
      if (scope.assetClass && it.excludeAssetClasses?.includes(scope.assetClass)) return false;
      return true;
    }),
  );
};
const classifyOutput = z.object({
  assetClass: z.enum([...ASSET_CLASSES, ""]).describe("Asset class of the deal TODAY, or empty. Land when the capital is for buying, holding or entitling land before vertical construction (a land-stage recapitalization, pre-development or entitlement financing, approvals still to come), even when the plan is to build a hotel or apartments later: the building is what it will become, Land is what it is. A building under construction or standing is its own class."),
  strategy: z.enum(["Acquisitions", "Development", ""]).describe("Development ONLY for ground-up / new construction or land being entitled; an existing operating building is Acquisitions."),
});
const claudeOutput = (scope: ExtractScope = { assetClass: null, strategy: null }) => z.object({
  sponsorName: str("Company sponsoring / acquiring the deal (not the broker or forwarder)."),
  propertyName: str("Property or deal name."),
  propertyAddress: str("Street address."),
  city: str("City."),
  state: str("Two-letter US state code."),
  assetClass: z.enum([...ASSET_CLASSES, ""]).describe("Asset class, or empty."),
  strategy: z.enum(["Acquisitions", "Development", ""]).describe("Development ONLY for ground-up / new construction. An existing building being bought, recapitalized, refinanced, renovated or leased up is Acquisitions."),
  requestType: z.enum(["Equity", "Debt", "Both", ""]).describe("Equity for JV/LP/pref/co-GP raises; Debt for loans/bridge/construction/refi."),
  requestedAmount: str("Requested amount in US dollars, digits only (12500000). On a Land deal: the preferred equity or loan the sponsor asks for at the land stage, exactly as the deck or memo states it (a '$14MM preferred equity commitment' is 14000000); never a percentage of the vertical build's equity."),
  purchasePrice: str("Acquisitions: purchase price. Developments: the LAND price only (never the total project cost). US dollars, digits only."),
  totalEquity: str("Total equity in US dollars, digits only."),
  ltv: str("LTV percent as a number: total debt over purchase price (65). Never the LTC."),
  ltc: str("LTC percent as a number: total debt over total capitalization. Computed on its own from the model's numbers; almost never equal to the LTV."),
  loanTerm: str(`Loan term, one of: ${LOAN_TERMS.join(", ")} (the closest).`),
  amortization: str(`Interest-only period / amortization, one of: ${AMORTIZATIONS.join(", ")} (the closest).`),
  expectedClose: str("Expected closing date or month as written (e.g. 'November 2026', 'Q1 2027', '45 days after PSA')."),
  equityMultiple: str("Projected equity multiple as a number (1.9)."),
  occupancy: str("Occupancy percent as a number (91)."),
  onMarket: z.enum(["on", "off", ""]).describe("on if marketed/listed, off if off-market."),
  sponsorExperience: str("Sponsor bio, 3-4 sentences about the firm only: founding background, focus/strategy, geography, scale/track record. Nothing about this deal: no entitlements, zoning, grants, approvals, brokers or lender relationships. A principal is named by name and role, never by family relation ('X's father'). No return figures, no dashes."),
  summary: str("Business plan for the investor email, 4-6 sentences max, flowing prose, no dashes as punctuation. Lead with location and market context, then anchor/key tenants (or the tenant/resident base), then the value-add thesis, which must never be left out (what the sponsor will do to create value: a departing tenant and who backfills it, vacancy and who leases it, a repositioning, a renovation), then notable physical attributes. No figures at all, in digits or in words: no percentages, dollars, dates, square footage, counts, returns. Leave out anything that has its own field: exit strategy, return projections, dollar costs, financial metrics, seller profile, lender type, close timeline, year built, square footage, unit count."),
  details: z.object(
    Object.fromEntries(
      detailItems(scope)
        .map((it) => [
          it.key,
          ENUM_DETAILS[it.key]
            ? z.enum(["", ...ENUM_DETAILS[it.key]] as [string, ...string[]]).describe(`${it.label}: exactly one of the listed options, only when the documents say so plainly. Otherwise "". Never a sentence.`)
            : str(`${it.label}. ${it.question}${it.kind === "doc" ? " Answer Received only if the document is attached or explicitly provided." : ""}`),
        ]),
    ),
  ),
  units: str("Number of units, keys (hotel) or beds (student housing), digits only."),
  squareFeet: str("Net rentable square feet (NRSF / rentable area / GLA for retail), digits only. Never gross building area, gross SF, land or site area, or lot size; if only a gross figure is given, leave this blank and say so in confidenceNotes."),
  yearBuilt: str("Year built or vintage range."),
  unitMix: str(`Which bedroom types the property has, one of: ${UNIT_MIXES.join(", ")} (the closest; counts and sizes do NOT go here).`),
  totalCapitalization: str("Total capitalization / total project cost in US dollars, digits only."),
  totalDebt: str("Total debt in US dollars, digits only."),
  executionType: z.enum(["JV Equity", "LP Equity", "Co-GP Equity", "Preferred Equity", "Senior Debt", "Mezz Debt", "Fund Investment", ""]).describe("Position in the capital stack being raised. Any equity raise that is the majority of total equity is JV Equity; LP Equity only for a minority slice."),
  interestRate: str("The senior debt's FIXED all-in rate as one number (\"6.1%\"). Empty when the loan is priced as a spread over an index: that goes in rateIndex and rateSpreadBps instead. Never a sentence, never the pref or mezz return, never two loans."),
  rateIndex: z.enum([...RATE_INDEXES, ""]).describe("When the senior debt is priced over an index (SOFR + 300, 275 bps over the 10 year treasury, prime + 1%): the index, one of the listed options (LIBOR counts as SOFR). Empty for a fixed rate or when no pricing is stated."),
  rateSpreadBps: z.number().nullable().describe("The spread over that index in basis points (SOFR + 3% is 300; 275 bps is 275). Null unless rateIndex is set."),
  lenderType: str(`The kind of lender, one of: ${LENDER_TYPES.join(", ")}, ONLY when the documents state it (a HUD or FHA insured loan, such as a 221(d)(4) or 223(f), is "(HUD)"; a debt fund is "(Debt Fund)"; a bridge loan from a bank is "(Bridge)"; a bank loan is "(Bank Execution)"); never inferred. The lender's own name (BridgeInvest, WesBanco) goes in details.lender, never here.`),
  irr: str("Projected IRR percent as a number (18.4)."),
  capRateT12: str("T12 / trailing / going-in cap rate percent as a number."),
  capRateY1: str("Year 1 cap rate percent as a number."),
  yieldOnCost: str("Yield on cost, percent as a number, ALWAYS filled when the material allows: stabilized NOI over total all-in cost (total capitalization). Models label it yield on cost, return on cost, stabilized yield, cap rate on all-in cost, cap rate on total cost, or untrended/trended yield; take the stabilized figure if shown, else the going-in cap rate on all-in cost, else compute it from stabilized (or year 3) NOI and total capitalization and say so in confidenceNotes. If pad/outparcel sales pay down basis during the hold: stabilized NOI excluding pad income divided by (total capitalization minus total pad sale net proceeds). Development deals: stabilized NOI over total project cost."),
  cashOnCash: str("Stabilized cash-on-cash percent as a number. Empty on a condo (for-sale) development: condos have no NOI."),
  projectedSellout: str("Condo / for-sale developments only: total projected gross sellout of all units in US dollars, digits only (sum of projected unit sale prices)."),
  selloutPerUnit: str("Condo only: average projected sale price per unit, dollars, digits only."),
  selloutPerFoot: str("Condo only: projected sale price per sellable square foot, dollars, digits only."),
  holdPeriod: str(`Hold period, one of: ${DEAL_HOLD_PERIODS.join(", ")} (the closest; a 3.2-year hold is '3 year').`),
  ...LAND_FIELDS(scope),
  unlevered: str("yes when the capitalization carries no senior debt (an all-equity or pref-only deal); otherwise empty."),
  contactName: str("Name of the person who sent the deal."),
  contactEmail: str("Email of the person who sent the deal."),
  confidenceNotes: str("Anything ambiguous, inferred, left blank for lack of a source, or where a special rule (pad sale) was applied."),
});
type ClaudeOutput = z.infer<ReturnType<typeof claudeOutput>> & Partial<Record<"entitledFor" | "entitlementPhase" | "entitlementOutstanding" | "entitlementRisks" | "landValueCurrent" | "landValueEntitled" | "entitlementBudget" | "breakGroundDate" | "verticalCost" | "verticalDebt" | "verticalDebtTerms" | "verticalHold" | "deliveryDate", string>>;

/** A free-text value snapped to the closest listed option: exact match first, then the option sharing the most words or the same leading number; null when nothing fits. */
export function snapTo(options: readonly string[], raw: string | null | undefined): string | null {
  const t = (raw ?? "").trim().toLowerCase();
  if (!t) return null;
  const exact = options.find((o) => o.toLowerCase() === t);
  if (exact) return exact;
  // Oct 27, 2026: these two read /s+/ and /d+(?:.d+)?/ (the backslashes were lost when the function was written), so words split on
  // the letter s and the number was never found; the closest option was close to a guess (Smart Living's 24 months of I/O came out
  // as full term I/O)
  const words = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  const tw = new Set(words(t));
  const num = t.match(/\d+(?:\.\d+)?/)?.[0];
  let best: string | null = null, bestScore = 0;
  for (const o of options) {
    const ow = words(o);
    let score = ow.filter((w) => tw.has(w)).length;
    if (num && ow.includes(num)) score += 2;
    if (num && /year/.test(t) && o.toLowerCase().startsWith(String(Math.round(Number(num))) + " year")) score += 2;
    if (score > bestScore) { bestScore = score; best = o; }
  }
  return bestScore > 0 ? best : null;
}

/**
 * Interest-only period and amortization, snapped to the ticket's list (Jonathan, Oct 27, 2026: "in the model, the I/O period is only
 * 24 months. for some reason, you wrote it as full term"). Months become years ("24 months" is "2 years"), and "full term I/O" is
 * only ever the answer when the loan is interest only for its whole term: a stated I/O period, or any amortization after it, rules it out.
 */
export function snapAmortization(raw: string | null | undefined): string | null {
  let t = (raw ?? "").trim();
  if (!t) return null;
  // a model's input labels: "I/O (in months): 24", "Amortization (after I/O): 30 years"
  t = t.replace(/\b(I\/?O|interest[\s-]+only)\s*(?:period\s*)?\((?:in\s+)?months?\)\s*:?\s*(\d+)/gi, "$2 months $1").replace(/\b(amorti[sz]\w*)\s*\([^)]*\)\s*:?\s*/gi, "$1 ");
  t = t.replace(/(\d+)\s*-?\s*(?:months?|mos?\.?)\b/gi, (m, n) => (Number(n) % 12 === 0 ? `${Number(n) / 12} year${Number(n) === 12 ? "" : "s"}` : m));
  const fullTerm = /\b(?:full|entire|whole)[\s-]+(?:loan\s+)?term\b|\bI\/?O\s+(?:for|through)\s+(?:the\s+)?(?:full|entire|whole|life)|\binterest[\s-]+only\s+(?:for|through)\s+(?:the\s+)?(?:full|entire|whole|life)/i.test(t);
  const period = /\b\d+(?:\.\d+)?\s*years?\b[^.]{0,20}?\b(?:of\s+)?(?:I\/?O|interest[\s-]+only)/i.test(t) || /\b(?:I\/?O|interest[\s-]+only)\b[^.]{0,20}?\b\d+(?:\.\d+)?\s*years?\b/i.test(t);
  const amortizes = /\bamorti[sz]/i.test(t) && !/\bno\s+amorti[sz]|\bnon[\s-]?amorti[sz]/i.test(t);
  if (fullTerm && !period) return AMORTIZATIONS.find((o) => /^full term/i.test(o)) ?? null;
  const pool = period || amortizes ? AMORTIZATIONS.filter((o) => !/^full term/i.test(o)) : AMORTIZATIONS;
  // the I/O years decide first: "2 years ... 30 year amortization" is the 2-year option with the 30-year amortization, never the 3-year
  const io = t.match(/\b(\d+(?:\.\d+)?)\s*years?\b[^.]{0,20}?\b(?:of\s+)?(?:I\/?O|interest[\s-]+only)/i)?.[1] ?? t.match(/\b(?:I\/?O|interest[\s-]+only)\b[^.]{0,20}?\b(\d+(?:\.\d+)?)\s*years?\b/i)?.[1];
  const amort = t.match(/\b(\d+)\s*-?\s*years?\s+amorti[sz]/i)?.[1] ?? t.match(/\bamorti[sz]\w*\s+(?:of\s+|over\s+)?(\d+)\s*-?\s*years?/i)?.[1];
  if (io) {
    const same = pool.filter((o) => o.startsWith(`${Number(io)} year`));
    const pick = (amort ? same.find((o) => new RegExp(`\\b${amort} year amortization`).test(o)) : null) ?? same[0];
    if (pick) return pick;
  }
  return snapTo(pool, t);
}

function fromClaude(o: ClaudeOutput): ExtractedDeal {
  const n = (v: string) => {
    const t = v.replace(/[^0-9.-]/g, "");
    if (!t) return null;
    const x = Number(t);
    return isNaN(x) ? null : x;
  };
  const t = (v: string) => houseText((v.trim() ? v.trim() : null));
  const details = Object.fromEntries(Object.entries(o.details).map(([k, v]) => [k, t(v as string)])) as ExtractedDeal["details"];
  const out: ExtractedDeal = {
    sponsorName: t(o.sponsorName), propertyName: t(o.propertyName), propertyAddress: t(o.propertyAddress), city: t(o.city),
    state: t(o.state)?.toUpperCase() ?? null, assetClass: t(o.assetClass), strategy: (t(o.strategy) as ExtractedDeal["strategy"]) ?? null,
    requestType: (t(o.requestType) as ExtractedDeal["requestType"]) ?? null, requestedAmount: n(o.requestedAmount), purchasePrice: n(o.purchasePrice),
    totalEquity: n(o.totalEquity), ltv: n(o.ltv), ltc: n(o.ltc), loanTerm: snapTo(LOAN_TERMS, o.loanTerm), equityMultiple: n(o.equityMultiple), occupancy: n(o.occupancy),
    onMarket: o.onMarket === "on" ? true : o.onMarket === "off" ? false : null, sponsorExperience: cleanSponsorBio(t(o.sponsorExperience)), summary: cleanBusinessPlan(t(o.summary)),
    details, contactName: t(o.contactName), contactEmail: t(o.contactEmail), confidenceNotes: t(o.confidenceNotes),
    units: n(o.units), squareFeet: n(o.squareFeet), yearBuilt: t(o.yearBuilt), unitMix: snapTo(UNIT_MIXES, o.unitMix), totalCapitalization: n(o.totalCapitalization),
    totalDebt: n(o.totalDebt), executionType: t(o.executionType), interestRate: cleanInterestRate(t(o.interestRate)), rateIndex: t(o.rateIndex) || null, rateSpreadBps: o.rateSpreadBps == null ? null : Math.round(Number(o.rateSpreadBps)), lenderType: snapTo(LENDER_TYPES, o.lenderType), irr: n(o.irr),
    capRateT12: n(o.capRateT12), capRateY1: n(o.capRateY1), yieldOnCost: n(o.yieldOnCost), cashOnCash: n(o.cashOnCash), projectedSellout: n(o.projectedSellout), selloutPerUnit: n(o.selloutPerUnit), selloutPerFoot: n(o.selloutPerFoot), holdPeriod: snapTo(DEAL_HOLD_PERIODS, o.holdPeriod),
    expectedClose: t(o.expectedClose), amortization: snapAmortization(o.amortization),
    entitledFor: assetClassNamed(o.entitledFor ?? ""), entitlementPhase: t(o.entitlementPhase ?? ""), entitlementOutstanding: t(o.entitlementOutstanding ?? ""), entitlementRisks: t(o.entitlementRisks ?? ""),
    landValueCurrent: n(o.landValueCurrent ?? ""), landValueEntitled: n(o.landValueEntitled ?? ""), entitlementBudget: n(o.entitlementBudget ?? ""), breakGroundDate: t(o.breakGroundDate ?? ""), verticalCost: n(o.verticalCost ?? ""), verticalDebt: n(o.verticalDebt ?? ""), verticalDebtTerms: t(o.verticalDebtTerms ?? ""), verticalHold: snapTo(DEAL_HOLD_PERIODS, o.verticalHold ?? ""), deliveryDate: t(o.deliveryDate ?? ""), unlevered: /^y/i.test(o.unlevered.trim()) ? true : null,
  };
  // an operating building is never a development, whatever the renovation budget says
  const existingBuilding = (out.occupancy != null && out.occupancy > 0) || (out.capRateT12 != null && out.capRateT12 > 0) || (out.yearBuilt != null && /\b(19\d\d|20[01]\d|202[0-4])\b/.test(String(out.yearBuilt)));
  if (out.strategy === "Development" && existingBuilding) {
    out.strategy = "Acquisitions";
    out.confidenceNotes = [out.confidenceNotes, "Strategy set to Acquisitions: the material describes an existing, operating building (year built / occupancy / T12), not ground-up construction."].filter(Boolean).join(" ");
  }
  return out;
}

/** The asset class the land is being entitled for, snapped to the list ("multi-family" is Multifamily, "hotel" is Hospitality). */
export function assetClassNamed(raw: string | null | undefined): string | null {
  const t = (raw ?? "").trim().toLowerCase().replace(/[^a-z ]/g, "");
  if (!t) return null;
  const exact = ASSET_CLASSES.find((a) => a.toLowerCase().replace(/[^a-z ]/g, "") === t);
  if (exact) return exact;
  const syn: [RegExp, string][] = [[/multi ?family|apartment|residential/, "Multifamily"], [/build.?(for|to).?rent|btr|sfr|single family/, "Build-For-Rent (SFR)"], [/condo/, "Condo"], [/student/, "Student Housing"], [/senior|assisted/, "Senior Housing"], [/hotel|hospitality|resort/, "Hospitality"], [/industrial|warehouse|logistics/, "Industrial"], [/medical/, "Medical Office"], [/flex/, "Office/Flex"], [/office/, "Office"], [/retail|shopping/, "Retail"], [/mixed/, "Mixed Use"], [/storage/, "Self Storage"], [/build to suit/, "Build To Suit"]];
  return syn.find(([re]) => re.test(t))?.[1] ?? null;
}

/** The use a land deal is being entitled for, read off its name and plan ("Cudjoe Key Hotel", "120 key resort" is Hospitality). */
export function entitledUseFromText(text: string | null | undefined): string | null {
  const t = (text ?? "").toLowerCase();
  if (!t.trim()) return null;
  const syn: [RegExp, string][] = [[/\bhotel|resort|\bkeys?\b|hospitality|lodg/, "Hospitality"], [/condo/, "Condo"], [/student housing|student beds/, "Student Housing"], [/senior (housing|living)|assisted living/, "Senior Housing"], [/build.?(for|to).?rent|\bbtr\b|\bsfr\b|single.family rental/, "Build-For-Rent (SFR)"], [/multi.?family|apartment|residential units|\bunits\b/, "Multifamily"], [/self.?storage/, "Self Storage"], [/warehouse|industrial|logistics|distribution/, "Industrial"], [/medical office/, "Medical Office"], [/\bflex\b/, "Office/Flex"], [/\boffice\b/, "Office"], [/retail|shopping center|grocery/, "Retail"], [/mixed.?use/, "Mixed Use"]];
  return syn.find(([re]) => re.test(t))?.[1] ?? null;
}

/** House rules applied after extraction, whichever extractor ran. */
/**
 * The requested equity amount is always a round number, the way it is said out loud: "$12MM", "$3.5MM". Whole
 * millions from $5MM up, half millions below (Jonathan's underwriting rules, Sep 16).
 */
export function roundAsk(amount: number): number {
  const step = amount >= 5_000_000 ? 1_000_000 : 500_000;
  return Math.max(step, Math.round(amount / step) * step);
}

/**
 * Acreage as one number: "38.6 acres" -> "38.6", "3.1 acres, approximately 134,000 SF of land" -> "3.1", ".73" -> "0.73",
 * "730,371 sq ft" -> "16.77" (43,560 SF to the acre). Words without a number come back blank.
 */
export function acresNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = String(raw).replace(/,(?=\d{3}\b)/g, "");
  const num = "(\\d*\\.\\d+|\\d+)";
  const withUnit = text.match(new RegExp(num + "\\s*-?\\s*(?:acres?|ac\\b)", "i"));
  if (withUnit) return String(parseFloat(withUnit[1]));
  const sqft = text.match(new RegExp(num + "\\s*(?:sq\\.?\\s*ft|square feet|sf\\b)", "i"));
  if (sqft) return (parseFloat(sqft[1]) / 43560).toFixed(2);
  const m = text.match(new RegExp(num));
  return m ? String(parseFloat(m[1])) : null;
}

export function applyDealRules(d: ExtractedDeal): ExtractedDeal {
  const out = { ...d };
  // a spread written into the rate box ("SOFR + 300") is an index and a spread; a floating loan has no fixed rate (Jonathan, Sep 28, 2026)
  if (!out.rateIndex && out.interestRate) {
    const sp = parseSpread(out.interestRate);
    if (sp) { out.rateIndex = sp.rateIndex; out.rateSpreadBps = sp.rateSpreadBps; }
  }
  if (out.rateIndex && out.rateSpreadBps != null) out.interestRate = null;
  if (out.rateIndex && out.rateSpreadBps == null) out.rateIndex = null;
  if (!out.rateIndex && out.interestRate) out.rateIndex = ASSUMPTION; // a stated all-in rate is an assumption on the ticket
  // "Attached", "see attached", a one-liner: not a bio; the field stays blank so the deck fills it (Certes, Sep 28, 2026)
  if (out.sponsorExperience && (out.sponsorExperience.trim().length < 60 || /^(?:see |as |is |please see )?attached\.?$/i.test(out.sponsorExperience.trim()))) out.sponsorExperience = null;
  if (out.details && typeof out.details.acres === "string" && out.details.acres.trim()) out.details = { ...out.details, acres: acresNumber(out.details.acres) };
  // any equity raise that is the majority of the total equity is JV Equity
  if (out.executionType === "LP Equity" && out.requestedAmount && out.totalEquity && out.requestedAmount / out.totalEquity >= 0.5) out.executionType = "JV Equity";
  if (out.requestType === "Equity" && !out.executionType) out.executionType = "JV Equity";
  // Underwriting rule (Jonathan, Sep 15 and 16): the requested equity amount is 90% of the total equity in the deal, as a round number
  const equity = out.totalEquity ?? (out.totalCapitalization != null && out.totalDebt != null && out.totalCapitalization > out.totalDebt ? out.totalCapitalization - out.totalDebt : null);
  // land (Jonathan, Oct 6, 2026): the ask is the pref or loan the sponsor states for the land stage (Cudjoe Key's deck asks $14MM); the 90% rule belongs to the vertical equity, not the land
  if (out.requestType !== "Debt" && equity && equity > 0 && out.assetClass !== "Land") {
    out.requestedAmount = roundAsk(equity * 0.9);
    if (out.totalEquity == null) out.totalEquity = equity;
  } else if (out.requestType !== "Debt" && out.requestedAmount && out.assetClass !== "Land") {
    out.requestedAmount = roundAsk(out.requestedAmount); // no equity figure to work from: at least make the stated ask a round number
  }
  // LTV is debt over price, LTC is debt over total capitalization, each on its own when the model left it out
  const pct = (a: number, b: number) => Math.round((a / b) * 10000) / 100;
  if (out.ltv == null && out.totalDebt && out.purchasePrice && out.strategy !== "Development") out.ltv = pct(out.totalDebt, out.purchasePrice);
  if (out.ltc == null && out.totalDebt && out.totalCapitalization) out.ltc = pct(out.totalDebt, out.totalCapitalization);
  // developments: occupancy, year built and cap rates do not apply; a "price" equal to total cost is not a land price
  if (out.strategy === "Development") {
    if (out.purchasePrice != null && out.totalCapitalization != null && Math.abs(out.purchasePrice - out.totalCapitalization) < 1000) out.purchasePrice = null;
    out.occupancy = null;
    out.yearBuilt = null;
    out.capRateT12 = null;
    out.capRateY1 = null;
  }
  // land being entitled (Jonathan, Oct 6, 2026): no income and no building, usually a development; the pref is measured against the land's current and entitled values
  if (out.assetClass === "Land") {
    out.strategy = out.strategy ?? "Development";
    out.occupancy = null;
    out.yearBuilt = null;
    out.capRateT12 = null;
    out.capRateY1 = null;
    out.cashOnCash = null;
    // units, square feet and yield on cost describe the vertical build; the capitalization is the land budget (land price + entitlement budget)
    const landBudget = out.entitlementBudget ?? out.purchasePrice ?? null; // the total entitlement budget includes the land
    if (out.totalCapitalization && landBudget && out.totalCapitalization > landBudget * 1.5 && out.verticalCost == null) out.verticalCost = out.totalCapitalization; // the model's total cost is the build
    if (landBudget) out.totalCapitalization = landBudget;
    if (out.totalDebt && landBudget && out.totalDebt > landBudget && out.verticalDebt == null) { out.verticalDebt = out.totalDebt; out.totalDebt = 0; } // a loan bigger than the land is the construction loan
    if (out.totalDebt == null && out.verticalDebt != null) out.totalDebt = 0;
    if (out.landValueCurrent == null && out.purchasePrice) out.landValueCurrent = out.purchasePrice;
    if (!out.entitledFor) out.entitledFor = entitledUseFromText([out.propertyName, out.summary, out.details?.entitledUnderwriting, out.details?.businessPlan].filter(Boolean).join(" "));
    out.ltv = out.totalDebt && out.landValueCurrent ? pct(out.totalDebt, out.landValueCurrent) : null;
    out.ltc = out.totalDebt && out.totalCapitalization ? pct(out.totalDebt, out.totalCapitalization) : null;
    if (out.totalCapitalization && out.totalDebt != null) out.totalEquity = out.totalCapitalization - out.totalDebt;
  }
  // unlevered: no senior debt, the debt terms are empty
  if (out.unlevered === true || out.totalDebt === 0) {
    out.unlevered = true;
    out.totalDebt = 0;
    out.ltv = null;
    out.ltc = null;
    out.interestRate = null;
    out.rateIndex = null;
    out.rateSpreadBps = null;
    out.loanTerm = null;
    out.amortization = null;
    out.lenderType = null;
  } else if (out.unlevered == null && out.totalDebt === 0 && out.totalCapitalization) out.unlevered = true;
  // a condo (for-sale) development sells out: no NOI, so no yields or cash on cash; the per-unit and per-foot sellout follow the total (Jonathan, Sep 23, 2026)
  if (out.assetClass === "Condo") {
    out.yieldOnCost = null;
    out.cashOnCash = null;
    out.capRateT12 = null;
    out.capRateY1 = null;
    out.occupancy = null;
    if (out.projectedSellout) {
      if (out.selloutPerUnit == null && out.units) out.selloutPerUnit = Math.round(out.projectedSellout / out.units);
      if (out.selloutPerFoot == null && out.squareFeet) out.selloutPerFoot = Math.round((out.projectedSellout / out.squareFeet) * 100) / 100;
    }
  }
  return out;
}

/**
 * The extractor's instructions: the house underwriting rules as saved under Settings > Underwriting rules (one
 * bullet each), then the format rules the schema depends on. Editing the page changes the next extraction.
 */
function systemPrompt(rules: string[]): string {
  return [
    "You extract commercial real estate deal details from emails forwarded to a capital advisory firm (RJL Capital Advisors) so the team can see what the sponsor provided and what is still missing.",
    "Read the email (including quoted/forwarded content) and fill the schema.",
    "",
    "House underwriting rules (from the team; follow every one):",
    ...rules.map((r) => `- ${r}`),
    "",
    "Format rules:",
    ...FORMAT_RULES.map((r) => `- ${r}`),
  ].join("\n");
}

/** The model that reads a new deal's email, OM and model into the ticket's fields. */
export const INTAKE_MODEL = "claude-sonnet-5-5";

export async function extractWithClaude(rawText: string, subject?: string | null, attachments: string[] = [], known: Partial<ExtractScope> & { model?: string } = {}): Promise<ExtractedDeal> {
  await loadChecklist(); // the Required Items List as Jonathan last edited it
  const rules = await loadUnderwritingRules(); // Settings > Underwriting rules, as last saved
  const client = claude("deal-intake");
  const content = `Subject: ${subject ?? ""}\nAttachments: ${attachments.length ? attachments.join(", ") : "(none)"}\n\n${rawText}`;
  // first, what kind of deal this is, so the full schema carries only the fields that apply (Oct 6, 2026)
  let scope: ExtractScope = { assetClass: known.assetClass ?? null, strategy: known.strategy ?? null };
  if (!scope.assetClass) try {
    // Sonnet (Oct 7, 2026): naming the asset class and the strategy needs no judgement over the model
    const c = await client.messages.parse({ model: "claude-sonnet-5", max_tokens: 300, system: "You classify a commercial real estate deal from an email and its attachments. Answer only the two fields.", messages: [{ role: "user", content: content.slice(0, 40_000) }], output_config: { format: zodOutputFormat(classifyOutput) } });
    if (c.parsed_output) scope = { assetClass: c.parsed_output.assetClass || null, strategy: scope.strategy ?? (c.parsed_output.strategy || null) };
  } catch (e) {
    console.error("intake classify failed, reading with the general schema:", String(e).slice(0, 160));
  }
  // The read itself: Sonnet 5.5 since Dec 30, 2026 (Jonathan: "too many API credits for ... reading a new deal email"), two fifths
  // of Opus's price a token on a read that averages 94,000 tokens of OM and model. `model` lets a script read the same email with
  // another model to compare (scripts/_intake-compare.ts); the CRM itself never passes it.
  const response = await client.messages.parse({
    model: known.model ?? INTAKE_MODEL,
    max_tokens: 16000,
    // the rules are the same on every call; cached, the repeat reads within a few minutes (a sponsor's three emails, a multi-deal forward, the sponsor-reply sweep) pay a tenth for them (Oct 14, 2026)
    system: [{ type: "text", text: systemPrompt(rules), cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content }],
    output_config: { format: zodOutputFormat(claudeOutput(scope)) },
  });
  if (response.stop_reason === "refusal") throw new Error("Extraction was refused by the model");
  if (!response.parsed_output) throw new Error("Model returned no structured output");
  const out = fromClaude(response.parsed_output as unknown as ClaudeOutput);
  // a ticket we already know to be land keeps that class, whatever the documents call the building
  if (known.assetClass) out.assetClass = known.assetClass;
  return out;
}

// ---------- Heuristic fallback (no API key) ----------
const money = (s: string): number | null => {
  const m = s.match(/\$\s?([\d,.]+)\s*(mm|m|million|k|bn|b)?/i);
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ""));
  if (isNaN(n)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "mm" || unit === "m" || unit === "million") n *= 1_000_000;
  else if (unit === "k") n *= 1_000;
  else if (unit === "bn" || unit === "b") n *= 1_000_000_000;
  return n;
};
const pctAfter = (text: string, re: RegExp): number | null => {
  const m = text.match(re);
  if (!m) return null;
  const n = Number(m[1]);
  return isNaN(n) ? null : n;
};
const lineAfter = (text: string, re: RegExp): string | null => {
  const m = text.match(re);
  return m ? m[1].trim().slice(0, 300) : null;
};

export function extractHeuristic(rawText: string, subject?: string | null, fromName?: string | null, fromEmail?: string | null, attachments: string[] = []): ExtractedDeal {
  const text = rawText.replace(/\r/g, "");
  const lower = text.toLowerCase();
  const d: ExtractedDeal = { ...EMPTY, details: { ...EMPTY.details }, contactName: fromName ?? null, contactEmail: fromEmail ?? null };

  const acMap: [RegExp, string][] = [
    [/multifamily|multi-family|apartment|\bunits\b/, "Multifamily"],
    [/build[- ]to[- ]rent|\bbtr\b|\bsfr\b|single[- ]family/, "Build-For-Rent (SFR)"],
    [/student housing/, "Student Housing"],
    [/senior (housing|living)|assisted living/, "Senior Housing"],
    [/self[- ]storage/, "Self Storage"],
    [/hotel|hospitality|resort/, "Hospitality"],
    [/industrial|warehouse|logistics|distribution/, "Industrial"],
    [/medical office|\bmob\b/, "Medical Office"],
    [/office/, "Office"],
    [/retail|shopping center|strip center|grocery/, "Retail"],
    [/mixed[- ]use/, "Mixed Use"],
    [/\bland\b|entitled/, "Land"],
  ];
  d.assetClass = acMap.find(([re]) => re.test(lower))?.[1] ?? null;
  d.strategy = /development|ground[- ]up|construction loan|entitle|shovel/.test(lower) ? "Development" : /acqui|purchase|under contract|\bpsa\b/.test(lower) ? "Acquisitions" : null;
  const debt = /\b(loan|debt|bridge|refinanc|lender|ltv|ltc|senior|mezz)\b/.test(lower);
  const equity = /\b(equity|jv|lp|co-?gp|pref(erred)?|raise)\b/.test(lower);
  d.requestType = debt && equity ? "Both" : debt ? "Debt" : equity ? "Equity" : null;

  const req = text.match(/(?:seeking|raising|looking for|requesting|need|request(?:ed)?|loan amount|equity (?:raise|need|request))[^$\n]{0,40}(\$\s?[\d,.]+\s*(?:mm|m|million|k)?)/i);
  d.requestedAmount = req ? money(req[1]) : null;
  const pp = text.match(/(?:purchase price|acquisition price|total (?:project )?cost|price)[^$\n]{0,30}(\$\s?[\d,.]+\s*(?:mm|m|million|k)?)/i);
  d.purchasePrice = pp ? money(pp[1]) : null;
  const te = text.match(/(?:total equity|equity required|equity check)[^$\n]{0,30}(\$\s?[\d,.]+\s*(?:mm|m|million|k)?)/i);
  d.totalEquity = te ? money(te[1]) : null;
  d.ltv = pctAfter(text, /(\d{2}(?:\.\d+)?)\s*%\s*(?:ltv|ltc|leverage)/i) ?? pctAfter(text, /(?:ltv|ltc|leverage)[^\d\n]{0,15}(\d{2}(?:\.\d+)?)\s*%/i);
  d.occupancy = pctAfter(text, /(\d{2,3}(?:\.\d+)?)\s*%\s*(?:occupied|occupancy|leased)/i) ?? pctAfter(text, /(?:occupancy|occupied|leased)[^\d\n]{0,15}(\d{2,3}(?:\.\d+)?)\s*%/i);
  const em = text.match(/(\d(?:\.\d+)?)\s*x\s*(?:equity multiple|em\b|multiple)/i) ?? text.match(/(?:equity multiple|multiple)[^\d\n]{0,15}(\d(?:\.\d+)?)\s*x/i);
  d.equityMultiple = em ? Number(em[1]) : null;
  d.loanTerm = lineAfter(text, /(?:loan term|term)[:\s-]+([^\n]{2,60})/i);
  d.onMarket = /off[- ]market/.test(lower) ? false : /on[- ]market|listed with|broker(ed)? by/.test(lower) ? true : null;
  d.propertyAddress = lineAfter(text, /(\d{2,6}\s+[A-Za-z0-9.'\- ]{3,40}\s(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Pkwy|Parkway|Hwy|Highway|Ct|Court|Pl|Place)\b[^\n]{0,60})/);
  for (const [code, name] of Object.entries(US_STATES)) {
    if (new RegExp(`\\b${code}\\b`).test(text) || lower.includes(name.toLowerCase())) {
      d.state = code;
      break;
    }
  }
  const cityState = text.match(/([A-Z][a-zA-Z.]+(?:\s[A-Z][a-zA-Z.]+)?),\s*([A-Z]{2})\b/);
  if (cityState) {
    d.city = cityState[1];
    d.state = d.state ?? cityState[2];
  }
  d.sponsorName =
    lineAfter(text, /(?:sponsor|borrower|developer|buyer)[:\s-]+([^\n,.]{2,60})/i)
      ?.replace(/\s+(?:is|are|has|have|we)\b.*$/i, "")
      .trim() || null;
  d.propertyName = subject?.replace(/^(fwd?|re|fw):\s*/gi, "").trim() || null;
  d.sponsorExperience = lineAfter(text, /(?:track record|experience|has (?:developed|acquired|completed))[^\n]{0,5}[:\s-]*([^\n]{5,200})/i);

  const det = d.details as Record<string, string | null>;
  det.timeline = lineAfter(text, /(?:clos(?:e|ing)|timeline|hard money|due diligence)[^\n]{0,10}[:\s-]+([^\n]{2,80})/i);
  det.lender = lineAfter(text, /(?:lender|financing (?:from|by)|loan from)[:\s-]+(?:an?\s+)?([^\n,.]{2,60})/i);
  const debtLine = lineAfter(text, /((?:\d{2}%\s*(?:LTV|LTC)|(?:bridge|construction|senior|agency|permanent) loan|debt:)[^\n]{0,160})/i);
  det.debtTerms = debtLine ?? (d.ltv != null ? `${d.ltv}% LTV${d.loanTerm ? ", " + d.loanTerm : ""}` : null);
  det.acres = lineAfter(text, /([\d.]+)\s*(?:acres?|ac\b)/i);
  // "not in an opportunity zone" / "no OZ" is an answer too (Cudjoe Key, Oct 8, 2026); before, any mention read as Yes
  det.opportunityZone = /\b(?:not?|isn'?t|is not)\b[^.\n]{0,40}\b(?:opportunity zone|oz)\b|\b(?:opportunity zone|oz)\b[^.\n]{0,25}\b(?:no|not|none)\b/.test(lower) ? "No" : /opportunity zone|\boz\b/.test(lower) ? "Yes" : null;
  det.affordable = /affordable|lihtc|income[- ]restricted|section 8/.test(lower) ? "Yes – mentioned" : null;
  det.sourcing = d.onMarket == null ? null : d.onMarket ? "on-market" : "completely off-market";
  const docs: [string, RegExp][] = [
    ["proforma", /pro ?forma|underwriting model|\.xlsx?/i],
    ["rentRollT12", /rent roll|t-?12|trailing[- ]12/i],
    ["leaseTradeOut", /trade[- ]out/i],
    ["capexBudget", /capex|capital (?:expenditure|budget)/i],
    ["comps", /\bcomps?\b|comparables/i],
  ];
  const attachText = attachments.join(" ");
  for (const [k, re] of docs) if (re.test(attachText) || /attached|see attached|enclosed/.test(lower) && re.test(text)) det[k] = "Received";
  d.summary = null;
  d.confidenceNotes = "Parsed with the basic pattern matcher (no Claude API key configured). Please verify every field.";
  return d;
}

export async function extractDeal(rawText: string, subject?: string | null, fromName?: string | null, fromEmail?: string | null, attachments: string[] = []): Promise<{ data: ExtractedDeal; extractor: string }> {
  if (claudeConfigured()) {
    try {
      const data = await extractWithClaude(rawText, subject, attachments);
      return { data: { ...data, contactName: data.contactName ?? fromName ?? null, contactEmail: data.contactEmail ?? fromEmail ?? null }, extractor: "claude" };
    } catch (e) {
      const data = extractHeuristic(rawText, subject, fromName, fromEmail, attachments);
      data.confidenceNotes = `Claude extraction failed (${String(e).slice(0, 200)}). Fell back to the basic pattern matcher; verify every field.`;
      return { data, extractor: "heuristic" };
    }
  }
  return { data: extractHeuristic(rawText, subject, fromName, fromEmail, attachments), extractor: "heuristic" };
}
