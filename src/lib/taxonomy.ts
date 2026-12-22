// Controlled vocabularies for RJL Capital Advisors and normalizers that map
// messy HubSpot values onto them. Unknown values are kept (trimmed) so nothing is lost.

export const ROLES = ["Sponsor", "Investor", "Retail Investor", "Lender", "Broker"] as const;
export type Role = (typeof ROLES)[number];

export const ASSET_CLASSES = [
  "Multifamily",
  "Build-For-Rent (SFR)",
  "Condo",
  "Student Housing",
  "Senior Housing",
  "Retail",
  "Industrial",
  "Office",
  "Medical Office",
  "Office/Flex",
  "Mixed Use",
  "Hospitality",
  "Self Storage",
  "Land",
  "Build To Suit",
  "Notes (Distressed Debt)",
  "Asset Class Agnostic",
] as const;

/** In the asset-class filter only: companies (and contacts) whose asset classes were never filled in (Jonathan, Oct 7, 2026). Never stored on a record. */
export const NO_ASSET_CLASS = "Not available";

export const CHECK_SIZES = ["$1-2MM", "$3-5MM", "$5-8MM", "$8-10MM", "$10-15MM", "$15-20MM", "$20-30MM", "$30-50MM", "$50-100MM", "$100MM+"] as const;
// Old HubSpot buckets -> new buckets (a coarse old bucket becomes every new bucket it covers)
export const CHECK_SIZE_MIGRATION: Record<string, string[]> = {
  "$1-5MM": ["$1-2MM", "$3-5MM"],
  "$5-10MM": ["$5-8MM", "$8-10MM"],
  "$10-15MM": ["$10-15MM"],
  "$15-20MM": ["$15-20MM"],
  "$20-30MM": ["$20-30MM"],
  "$30-50MM": ["$30-50MM"],
  "$50MM+": ["$50-100MM", "$100MM+"],
};
/** "Yield driven" (Jonathan, Dec 15, 2026): an investor eager for current yield, whatever the risk bucket; ticked beside the others, not instead of them. */
export const RETURN_PROFILES = ["Core", "Core+", "Light value-add", "Heavy value-add", "Opportunistic", "Yield driven"] as const;
export const HOLD_PERIODS = ["1-3 years", "3-5 years", "5-7 years", "7-10 years", "10+ years"] as const;
export const CLOSING_TIMEFRAMES = ["Fast", "Average", "Slow"] as const;
export const DEAL_SIZES = ["$1-5MM", "$5-10MM", "$10-20MM", "$20-50MM", "$50MM+"] as const;
export const INVESTMENT_TYPES = ["Senior Debt", "Mezz Debt", "Preferred Equity", "Participating Preferred Equity", "JV Equity", "Co-GP Equity", "Co-GP + LP Equity", "Programmatic"] as const; // capital stack order, top down; Programmatic added 2026-09-07 (not in HubSpot)
export const STRATEGIES = ["Development", "Acquisitions", "Both"] as const;
/** How that value reads on a page: "Acquisition", no s (Jonathan, Nov 25, 2026). The stored value stays "Acquisitions": the checklists, Required Items Lists, matching and rules key on it. */
export const strategyLabel = (v: string | null | undefined): string => (v === "Acquisitions" ? "Acquisition" : v ?? "");
/** What a deal is (Jonathan, Nov 25, 2026: "add a 3rd option called Recapitalization that flows through to the email template"): a purchase, a ground-up development, or a recapitalization of a building the sponsor already owns. An investor's criteria keep STRATEGIES. */
export const DEAL_STRATEGIES = ["Acquisitions", "Development", "Recapitalization"] as const;
/** The bucket a deal falls in for the checklists, Required Items Lists and investor criteria, which know Acquisitions and Development only: a recapitalization is an existing building, so Acquisitions. */
export const strategyKind = (v: string | null | undefined): string | null => (v === "Recapitalization" ? "Acquisitions" : v || null);
/** The word for what the money is for, in a sentence: "as they source Preferred Equity for the recapitalization of The Reserve". */
export const transactionWord = (v: string | null | undefined): string => (v === "Recapitalization" ? "recapitalization" : v === "Development" ? "development" : "purchase");
export const VINTAGES = ["Older than 1960", "1960s", "1970s", "1980s", "1990s", "2000s", "2010s", "2020s", "New Construction"] as const;
export const VINTAGE_MIGRATION: Record<string, string> = { "<1960's": "Older than 1960", "1960's": "1960s", "1970's": "1970s", "1980's": "1980s", "1990's": "1990s", "2000's": "2000s", "2010's": "2010s", "2020's": "2020s" };

export const DEAL_STAGES = [
  "Deal Mentioned",
  "Deal Received",
  "Deal Underwritten",
  "Engagement Letter Sent",
  "Engagement Letter Signed",
  "Deal Taken To Market",
  "Intro To Capital Made",
  "Term Sheet Issued",
  "Term Sheet Signed",
  "Deal Closed",
  "Deal Lost",
] as const;
export type DealStage = (typeof DEAL_STAGES)[number];
export const ACTIVE_STAGES = DEAL_STAGES.filter((s) => s !== "Deal Closed" && s !== "Deal Lost");
/** A progress report exists only while the deal is out to market: from Deal Taken To Market until a term sheet is signed. */
export const REPORT_STAGES = ["Deal Taken To Market", "Intro To Capital Made", "Term Sheet Issued"] as const;

export const REGIONS = [
  "Nationwide",
  "Sunbelt",
  "Southeast",
  "Southwest",
  "Midwest",
  "Northeast",
  "Mid-Atlantic",
  "Mountain West",
  "West Coast",
  "Pacific Northwest",
  "Texas",
  "Florida",
] as const;

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
  OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee",
  TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  DC: "Washington DC",
};

// ---------- helpers ----------

export function parseList(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function toJson(list: string[]): string {
  return JSON.stringify(Array.from(new Set(list.filter(Boolean))));
}

export function splitMulti(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(/;|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function canon(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9+<]/g, "");
}

function mapWith(values: string[], vocab: readonly string[], aliases: Record<string, string>): string[] {
  const byCanon = new Map<string, string>();
  for (const v of vocab) byCanon.set(canon(v), v);
  for (const [k, v] of Object.entries(aliases)) byCanon.set(canon(k), v);
  const out: string[] = [];
  for (const v of values) {
    const hit = byCanon.get(canon(v));
    out.push(hit ?? v);
  }
  return Array.from(new Set(out));
}

export function normalizeRoles(...raws: (string | undefined | null)[]): string[] {
  const values = raws.flatMap(splitMulti);
  return mapWith(values, ROLES, {
    "Retail Investors": "Retail Investor",
    Investors: "Investor",
    Sponsors: "Sponsor",
    Lenders: "Lender",
    Brokers: "Broker",
  }).filter((r) => (ROLES as readonly string[]).includes(r));
}

export function normalizeAssetClasses(raw: string | undefined | null): string[] {
  return mapWith(splitMulti(raw), ASSET_CLASSES, {
    Agnostic: "Asset Class Agnostic",
    "Asset Agnostic": "Asset Class Agnostic",
    "Built For Rent (SFR)": "Build-For-Rent (SFR)",
    "Single Family Residential (BFR)": "Build-For-Rent (SFR)",
    "Single Family Residential": "Build-For-Rent (SFR)",
    BFR: "Build-For-Rent (SFR)",
    SFR: "Build-For-Rent (SFR)",
    Condominium: "Condo",
    Condominiums: "Condo",
    Condos: "Condo",
    "Condo Development": "Condo",
    "For-Sale Residential": "Condo",
    "For Sale Residential": "Condo",
    "Mixed Use (multifamily/retail)": "Mixed Use",
    "Mixed-Use": "Mixed Use",
    "Medical-Office": "Medical Office",
    "Medical Office Building": "Medical Office",
    "Build To Suit Investor/Lender": "Build To Suit",
    "Notes": "Notes (Distressed Debt)",
    "Distressed Debt": "Notes (Distressed Debt)",
    "Self-Storage": "Self Storage",
    Storage: "Self Storage",
    Hotel: "Hospitality",
    Hotels: "Hospitality",
    "Senior Living": "Senior Housing",
    "Student": "Student Housing",
  });
}

export function normalizeCheckSizes(raw: string | undefined | null): string[] {
  const values = splitMulti(raw).map((v) => v.replace(/\s+/g, "").replace(/^(?!\$)/, "$"));
  return mapWith(values, CHECK_SIZES, {});
}

/** "Core+; Light Value-Add; Opportunistic" (HubSpot) -> the CRM's return profiles; "value add" and "value-add" both land. */
export function normalizeReturnProfiles(raw: string | undefined | null): string[] {
  return mapWith(splitMulti(raw), RETURN_PROFILES, {
    "Light Value-Add": "Light value-add",
    "Light Value Add": "Light value-add",
    "Heavy Value-Add": "Heavy value-add",
    "Heavy Value Add": "Heavy value-add",
    "Value-Add": "Light value-add",
    "Value Add": "Light value-add",
    "Core Plus": "Core+",
    "Yield Driven": "Yield driven",
    "Yield-Driven": "Yield driven",
    "Yield-driven": "Yield driven",
  }).filter((v) => (RETURN_PROFILES as readonly string[]).includes(v));
}

export function normalizeDealSizes(raw: string | undefined | null): string[] {
  const values = splitMulti(raw).map((v) => v.replace(/\s+/g, "").replace(/^(?!\$)/, "$"));
  return mapWith(values, DEAL_SIZES, {});
}

export function normalizeInvestmentTypes(raw: string | undefined | null): string[] {
  return mapWith(splitMulti(raw), INVESTMENT_TYPES, {
    "Co GP Equity": "Co-GP Equity",
    "CoGP": "Co-GP Equity",
    "Pref Equity": "Preferred Equity",
    "Preferred": "Preferred Equity",
    "Mezzanine": "Mezz Debt",
    "Mezz": "Mezz Debt",
    "Senior Loan": "Senior Debt",
    "Debt": "Senior Debt",
    "LP Equity": "JV Equity",
    "JV": "JV Equity",
  });
}

export function normalizeStrategy(raw: string | undefined | null): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return null;
  if (v.startsWith("both")) return "Both";
  if (v.startsWith("dev")) return "Development";
  if (v.startsWith("acq")) return "Acquisitions";
  if (v.startsWith("recap")) return "Recapitalization";
  return raw!.trim();
}

export function normalizeVintages(raw: string | undefined | null): string[] {
  return mapWith(splitMulti(raw), VINTAGES, { ...VINTAGE_MIGRATION, "Pre 1960": "Older than 1960", "New Build": "New Construction" });
}

// Free-text geography ("nationwide", "Sunbelt, TX", "Midwest. No FL") -> tags.
// Negations are not interpreted; the raw text is preserved in geographyNotes for the reader.
export function normalizeGeographies(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const text = raw.toLowerCase();
  const tags = new Set<string>();

  const regionHints: [RegExp, string][] = [
    [/na+tion\s*wide|national\b|agnostic|anywhere|all markets|us\b|united states|top \d+ msa/, "Nationwide"],
    [/sun\s*belt|southern growth/, "Sunbelt"],
    [/south\s*east|carolinas|atlanta|atl\b|nashville|charlotte|georgia|tennessee/, "Southeast"],
    [/south\s*west|phoenix|arizona|las vegas|nevada|new mexico/, "Southwest"],
    [/mid\s*west|chicago|ohio|indiana|michigan|wisconsin|minnesota|kansas city|st\.? louis/, "Midwest"],
    [/north\s*east|new england|boston|nyc|new york|ny\b|new jersey|nj\b|philadelphia|tri-?state/, "Northeast"],
    [/mid\s*-?\s*atlantic|dc\b|washington d\.?c|maryland|virginia|dmv/, "Mid-Atlantic"],
    [/mountain|denver|colorado|utah|salt lake|idaho|boise/, "Mountain West"],
    [/west coast|california|socal|southern california|los angeles|bay area|san diego/, "West Coast"],
    [/pacific north\s*west|seattle|portland|washington state|oregon/, "Pacific Northwest"],
    [/texas|tx\b|dallas|dfw|houston|austin|san antonio/, "Texas"],
    [/florida|fl\b|miami|tampa|orlando|jacksonville|south florida/, "Florida"],
  ];
  for (const [re, tag] of regionHints) if (re.test(text)) tags.add(tag);

  // Bare state codes and names
  for (const [code, name] of Object.entries(US_STATES)) {
    if (new RegExp(`\\b${code}\\b`).test(raw) || text.includes(name.toLowerCase())) tags.add(name);
  }
  return Array.from(tags);
}

export function roleColor(role: string): string {
  switch (role) {
    case "Sponsor":
      return "bg-ink text-white";
    case "Investor":
      return "bg-sky text-ink";
    case "Retail Investor":
      return "bg-sky/50 text-ink";
    case "Lender":
      return "bg-amber-200 text-ink";
    case "Broker":
      return "bg-stone-200 text-ink";
    default:
      return "bg-stone-100 text-ink";
  }
}

export function stageTone(stage: string): string {
  switch (stage) {
    case "Deal Closed":
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "Deal Lost":
      return "bg-stone-100 text-stone-600 border-stone-200";
    case "Term Sheet Signed":
    case "Term Sheet Issued":
      return "bg-sky text-ink border-sky";
    case "Engagement Letter Sent":
    case "Engagement Letter Signed":
      return "bg-sky-50 text-ink border-sky";
    default:
      return "bg-cream text-ink border-line";
  }
}

// ---------- deal ticket dropdowns (seeded from HubSpot values) ----------
// "On or Off Market?" and "What kind of seller?" are HubSpot's own option lists, word for word (Jonathan, Sep 16: they are
// dropdowns for a reason; nothing gets added here). The extractor picks from these or leaves the field blank.
export const SOURCING_OPTIONS = [
  "already owned by the sponsor",
  "completely off-market",
  "off-market through a broker relationship",
  "on-market but through a quiet bidding process",
  "on-market but",
  "on-market",
  "on-market through a broken process",
] as const;
export const SELLER_PROFILES = [
  "a long-term mom n' pop owner who's looking to retire",
  "a mom n' pop owner",
  "an institutional owner",
  "an institutional owner who's exiting the deal to close out a fund",
  "a seller in distress who is taking a loss on the sale",
  "an overseas seller",
  "a mid-sized owner who is having distress in other parts of his portfolio",
  "a trust that is looking to liquidate assets",
  "the original developer who needs liquidity for other projects in their pipeline",
  "an institutional owner that is having problems in other parts of their portfolio and is looking to source liquidity",
  "the buyer has a massive portfolio in the market, giving them market data other buyers don't have",
  "from a very distressed seller",
  "a lender selling the asset as REO after foreclosure",
  "a lender selling the asset as REO after foreclosure, with seller financing",
  "from a seller who has grossly mismanaged the property",
  "a large family office that has taken exceptional care of the properties",
] as const;
export const UNIT_MIXES = [
  "studios and one-bedroom",
  "studios, one-bed, and two-bedroom",
  "studios, one-bed, two-bed, and three-bedroom",
  "one-bedroom only",
  "one-bed and two-bedroom",
  "one-bed, two-bed, and three-bedroom",
  "two-bed and three-bedroom",
  "two-bed, three-bed, and four-bedroom",
  "two-bed, three-bed, four-bed, and five-bedroom", // Jonathan, Sep 25, 2026
  "three-bed and four-bedroom (townhome / BFR)",
] as const;
/** Hold period options on the deal ticket (the extractor snaps to these). */
export const DEAL_HOLD_PERIODS = ["1 year", "2 year", "3 year", "4 year", "5 year", "6 year", "7 year", "8 year", "10 year"] as const;
export const LOAN_TERMS = ["1 year term", "18 month term", "2 year term", "3 year term", "4 year term", "5 year term", "7 year term", "10 year term", "12 year term", "15 year term", "Construction to permanent"] as const;
export const AMORTIZATIONS = [
  "full term I/O",
  "1 year I/O followed by 30 year amortization",
  "2 years of I/O followed by 30 year amortization",
  "3 years of I/O followed by 30 year amortization",
  "4 years of I/O followed by 30 year amortization",
  "5 years of I/O followed by 30 year amortization",
  "1 year I/O followed by 25 year amortization",
  "2 years I/O followed by 25 year amortization",
  "3 year I/O followed by 35 year amortization",
  "20 year amortization",
  "25 year amortization",
  "30 year amortization",
  "35 year amortization",
  "40 year amortization (HUD)",
] as const;
// HubSpot's "Lender Type" options, word for word (Jonathan, Sep 16: a specific lender such as BridgeInvest is never a type; it goes in the Lender field)
export const LENDER_TYPES = ["(Agency)", "(Fannie Mae)", "(Freddie Mac)", "(HUD)", "(Life Co.)", "(Bank Execution)", "(Credit Union)", "(CMBS)", "(Bridge)", "(Debt Fund)", "(Seller Financing)"] as const; // Debt Fund added Sep 24, 2026; HUD added Dec 17, 2026 (Jonathan)

/** Pipeline order, for "has this deal reached stage X yet" checks. */
export const STAGE_ORDER = ["Deal Mentioned", "Deal Received", "Deal Underwritten", "Engagement Letter Sent", "Engagement Letter Signed", "Deal Taken To Market", "Intro To Capital Made", "Term Sheet Issued", "Term Sheet Signed", "Deal Closed"];

/**
 * HubSpot brought over "X | Indicap" intro records as deals at Intro To Capital Made, with the LP's name in the
 * sponsor slot. They are history, not tickets: emails, LP requests and Handles must never land on them.
 */
/**
 * A blind intro from the HubSpot import: "Wright | Marble", "Corta | Marble", "Intro - MLG | BKM". Two firms in the
 * name, a HubSpot id, and nothing that makes it a deal we received: no files, no facts, no address, and the
 * "property" is just the second firm. These are intros to reconsider, never tickets for Data updates, emails or
 * LP requests. Anything Jonathan sent to deals@ has files or facts and passes.
 */
/**
 * A ticket whose name says it is an intro: "INTRO | Group 1 | Group 2" (the convention) or "Intro - Group 1 | Group 2".
 * The word in front decides, whatever the record has picked up since (Jonathan, Dec 22, 2026: he keeps INTRO in
 * front to look his intros up; facts read from emails had made the naming check suggest taking it off).
 */
export const isNamedIntro = (name: string) => /^\s*intro\b\s*[|:–—-]\s*[^|]+\|[^|]+$/i.test(name);
export const isBlindIntro = (d: { name: string; propertyName?: string | null; propertyAddress?: string | null; hubspotId?: string | null; fileCount?: number; factCount?: number }) => {
  if (isNamedIntro(d.name)) return true;
  if (!d.hubspotId || d.fileCount || d.factCount || d.propertyAddress) return false;
  const m = d.name.match(/^(?:intro\s*\|\s*)?([^|]+)\|([^|]+)$/i);
  if (!m) return false;
  const second = m[2].trim();
  if (/\d/.test(second)) return false;
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return !d.propertyName || norm(d.propertyName) === norm(second);
};
/** The two firms in a blind intro's name, "Intro - " prefixes dropped. */
export const introParties = (name: string): [string, string] => {
  const parts = name.split("|").map((x) => x.replace(/^\s*intro\b\s*[-:–—]?\s*/i, "").trim()).filter(Boolean);
  return [parts[0] ?? "", parts[1] ?? ""];
};

export const isLegacyIntroTicket = (d: { hubspotId?: string | null; stage: string; sponsorRoles?: string | null; investorCount?: number; name?: string | null }) => {
  if (!d.hubspotId) return false;
  // named "INTRO | sponsor | firm" by HubSpot: an intro, whatever stage or rows it has since grown (Oct 28, 2026: INTRO | Wright | Marble
  // had 36 rows made from mis-filed emails, which made it a "real" ticket that then caught every intro email)
  if (d.name && /^\s*intro\s*\|/i.test(d.name)) return true;
  if (d.stage !== "Intro To Capital Made") return false;
  // the tell: the "sponsor" is a capital source (Nelnet, Clairmont), not a sponsor; failing that, no report at all
  if (d.sponsorRoles) return /Investor|Lender/i.test(d.sponsorRoles) && !/Sponsor/i.test(d.sponsorRoles);
  return (d.investorCount ?? 0) === 0;
};
