/**
 * RJL Israel: apartments (the "deals" of that business), the people and firms around them, and the words
 * used for both. Kept separate from the RJL Capital Advisors data; where a choice is unclear, the RJL CA
 * conventions apply.
 */
import { isoDay } from "@/lib/format";

/** Roles, the same word as in RJL Capital Advisors. A company's roles flow to its contacts; Seller is a person-only role. */
export const IL_SPONSOR = "Sponsor (Yazam)";
export const IL_COMPANY_ROLES = [IL_SPONSOR, "Kablan", "Broker", "Buyer", "Lender", "Attorneys", "Mortgage Broker", "Other"] as const;
export const IL_SPONSOR_FOCUS = ["Development", "Acquisitions", "Both"] as const;
export const IL_ROLES = [...IL_COMPANY_ROLES, "Seller"] as const;
export function ilRoleColor(role: string): string {
  switch (role) {
    case "Sponsor (Yazam)":
      return "bg-ink text-white";
    case "Kablan":
      return "bg-orange-200 text-ink";
    case "Broker":
      return "bg-stone-200 text-ink";
    case "Buyer":
      return "bg-sky text-ink";
    case "Seller":
      return "bg-sky/50 text-ink";
    case "Attorneys":
      return "bg-amber-200 text-ink";
    case "Mortgage Broker":
      return "bg-emerald-200 text-ink";
    case "Lender":
      return "bg-violet-200 text-ink";
    default:
      return "bg-stone-100 text-ink";
  }
}
/** Union of two JSON role lists, in option order. */
export const mergeIlRoles = (a: string | string[] | null | undefined, b: string | string[] | null | undefined) => {
  const la = Array.isArray(a) ? a : parseJsonList(a ?? "[]");
  const lb = Array.isArray(b) ? b : parseJsonList(b ?? "[]");
  const set = new Set([...la, ...lb]);
  return JSON.stringify((IL_ROLES as readonly string[]).filter((r) => set.has(r)));
};
export const IL_DIRECTIONS = ["North", "South", "East", "West"] as const;
export const IL_PARKING = ["None", "1", "2 - back to back", "2 side by side", "3"] as const;
export const IL_MACHSAN_LOCATIONS = ["Attached to apartment", "In basement"] as const;
export const IL_SELLER_TYPES = ["Yad Rishona (developer)", "Second hand, never occupied", "Second hand, occupied"] as const;
export const isSecondHand = (t: string | null | undefined) => Boolean(t && t.startsWith("Second hand"));
/** Dollars per square foot on the same area basis as price per meter (internal plus one third of the mirpeset). */
export const usdPerSqft = (priceNis: number | null | undefined, internal: number | null | undefined, mirpeset: number | null | undefined, ilsPerUsd: number | null | undefined) => {
  if (!priceNis || !internal || !ilsPerUsd) return null;
  const areaSqft = (internal + (mirpeset ?? 0) / 3) * SQFT_PER_SQM;
  return areaSqft > 0 ? Math.round(priceNis / ilsPerUsd / areaSqft) : null;
};
export const IL_CITIES = ["Jerusalem", "Tel Aviv", "Herzliya", "Ra'anana", "Netanya", "Modi'in", "Beit Shemesh", "Ramat Gan", "Givatayim", "Haifa", "Ashdod", "Ashkelon", "Petah Tikva", "Rehovot", "Efrat", "Ma'ale Adumim"] as const;

/**
 * A neighborhood is the neighborhood's name alone (Jonathan, Oct 16, 2026: "Ra'anana is a city. HaMea is a neighborhood in
 * Ra'anana"): the city, and phrases such as "south Ra'anana", are dropped from it. "HaMea (המאה), south Ra'anana" is "HaMea (המאה)".
 */
export function cleanNeighborhood(nb: string | null | undefined, city?: string | null): string | null {
  if (!nb) return null;
  const norm = (s: string) => s.toLowerCase().replace(/['’]/g, "").trim();
  const cities = [...IL_CITIES, ...(city ? [city] : [])].map(norm);
  // a part is about the city when it is the city, or a compass phrase with the city ("south Ra'anana"); "Downtown Haifa" is a neighborhood and stays
  const aboutCity = (p: string) => { const n = norm(p.replace(/\(.*?\)/g, " ")); return cities.some((c) => n === c || /^(north|south|east|west|northern|southern|eastern|western)\s/.test(n) && n.replace(/^(north|south|east|west|northern|southern|eastern|western)\s+/, "") === c); };
  const parts = nb.split(/\s*[,;]\s*/).filter((p) => p.trim() && !aboutCity(p));
  return parts.join(", ").trim() || null;
}
/** Who at RJL Israel or Liviem brought a deal in, as a name: the user's name when registered, else the address's first part. */
export function ownerLabel(email: string | null | undefined, names?: Map<string, string | null>): string | null {
  if (!email) return null;
  const known = names?.get(email.toLowerCase());
  if (known) return known;
  const local = email.split("@")[0].split(/[._-]/)[0];
  return local ? local[0].toUpperCase() + local.slice(1) : email;
}
export const SQFT_PER_SQM = 10.7639;
export const ACRES_PER_SQM = 1 / 4046.8564; // a dunam is 1,000 m²
export const CM_PER_FOOT = 30.48;

export const nis = (n: number | null | undefined) => (n == null ? "" : `₪${Math.round(n).toLocaleString("en-US")}`);
export const usdFmt = (n: number | null | undefined) => (n == null ? "" : `$${Math.round(n).toLocaleString("en-US")}`);
export const nisShort = (n: number | null | undefined) => (n == null ? "" : n >= 1_000_000 ? `₪${(n / 1_000_000).toFixed(n % 1_000_000 ? 2 : 0).replace(/\.?0+$/, "")}M` : `₪${Math.round(n / 1000)}K`);
export const sqm = (n: number | null | undefined) => (n == null ? "" : `${Number(n).toLocaleString("en-US", { maximumFractionDigits: 1 })} m²`);
export const sqft = (m2: number | null | undefined) => (m2 == null ? "" : `${Math.round(m2 * SQFT_PER_SQM).toLocaleString("en-US")} sq ft`);
export const feet = (cm: number | null | undefined) => {
  if (cm == null) return "";
  const totalIn = cm / 2.54;
  const ft = Math.floor(totalIn / 12);
  const inch = Math.round(totalIn - ft * 12);
  return inch === 12 ? `${ft + 1}'0"` : `${ft}'${inch}"`;
};

/** Price per meter the RJL Israel way: asking price over internal m² plus one third of the mirpeset m². */
export const pricePerMeter = (price: number | null | undefined, internal: number | null | undefined, mirpeset: number | null | undefined) => {
  if (!price || !internal) return null;
  const area = internal + (mirpeset ?? 0) / 3;
  return area > 0 ? Math.round(price / area) : null;
};
export const PRICE_PER_METER_NOTE = "asking price ÷ (internal m² + ⅓ of the mirpeset m²)";

export const IL_SUKKA = ["Yes", "Partial", "No"] as const;
/** What a project offers its residents, ticked as a set (Jonathan, Sep 23, 2026); doorman, pool and gym stay as Yes/No fields derived from it. */
export const IL_AMENITIES = ["Doorman", "Pool", "Gym", "Jacuzzi", "Sauna", "Yoga/Pilates Studio", "Co-working spaces"] as const;
/** The Yes/No fields kept in step with the two lists: Yes when offered, No when confirmed absent, blank when nobody has said (Sep 23, 2026). */
export const amenityFlags = (yes: readonly string[], no: readonly string[] = []) => {
  const flag = (a: string) => (yes.includes(a) ? "Yes" : no.includes(a) ? "No" : null);
  return { doorman: flag("Doorman"), pool: flag("Pool"), gym: flag("Gym") };
};
/** Amenities nobody has answered yet on a project: not ticked as offered, not marked absent. Each is asked on its own ("Gym (yes or no)"). */
export const amenitiesUnanswered = (row: { amenities?: string | null; amenitiesNo?: string | null }): string[] => {
  const yes = parseJsonList(row.amenities), no = parseJsonList(row.amenitiesNo);
  return IL_AMENITIES.filter((a) => !yes.includes(a) && !no.includes(a));
};
export const IL_HOUSE_TYPES = ["Villa", "Semi-attached", "Cottage"] as const;
export const IL_APARTMENT_TYPES = ["Regular apartment", "Garden apartment", "Penthouse"] as const;
export const isGardenApartment = (t: string | null | undefined) => t === "Garden apartment";
export type Mirpeset = { sqm: number | null; direction: string[]; sukka: string | null; sukkaSqm: number | null; pool: string | null; poolSqm: number | null };
/** The mirpasot list stored on a ticket with more than one mirpeset. */
export const parseMirpasot = (s: string | null | undefined): Mirpeset[] => {
  try {
    const v = JSON.parse(s || "[]");
    const num = (x: unknown) => (typeof x === "number" && !isNaN(x) ? x : null);
    const str = (x: unknown) => (typeof x === "string" && x ? x : null);
    return Array.isArray(v) ? v.map((m) => ({ sqm: num(m?.sqm), direction: Array.isArray(m?.direction) ? m.direction.map(String) : [], sukka: str(m?.sukka), sukkaSqm: num(m?.sukkaSqm), pool: str(m?.pool), poolSqm: num(m?.poolSqm) })) : [];
  } catch {
    return [];
  }
};
export const IL_APARTMENT_LEVELS = ["1", "2", "3"] as const;
export const parseJsonList = (s: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

export type IlApartmentLike = { name: string; city: string | null; neighborhood: string | null; street: string | null; rooms: number | null; internalSqm: number | null; mirpesetSqm: number | null; priceNis: number | null; floor: number | null };

/** One line that says what the apartment is: "4 rooms · 108 m² + 14 m² mirpeset · floor 3 · Rehavia, Jerusalem". */
export function apartmentLine(a: IlApartmentLike) {
  return [a.rooms ? `${a.rooms} rooms` : null, a.internalSqm ? `${sqm(a.internalSqm)}${a.mirpesetSqm ? ` + ${sqm(a.mirpesetSqm)} mirpeset` : ""}` : null, a.floor != null ? `floor ${a.floor}` : null, [a.neighborhood, a.city].filter(Boolean).join(", ") || null].filter(Boolean).join(" · ");
}

export type IlHouseLike = { name: string; city: string | null; neighborhood: string | null; street: string | null; rooms: number | null; internalSqm: number | null; migrashSqm: number | null; floors: number | null; priceNis: number | null };
export function houseLine(h: IlHouseLike) {
  return [h.rooms ? `${h.rooms} rooms` : null, h.internalSqm ? sqm(h.internalSqm) : null, h.migrashSqm ? `${sqm(h.migrashSqm)} migrash` : null, h.floors ? `${h.floors} floors` : null, [h.neighborhood, h.city].filter(Boolean).join(", ") || null].filter(Boolean).join(" · ");
}
export const ilFullName = (c: { firstName: string | null; lastName: string | null; email: string | null }) => [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "(no name)";

/** Mentioned: a property someone floated by email that never came in as a listing (src/lib/israel-mentions.ts). */
export const IL_DEAL_STAGES = ["Mentioned", "Lead", "Viewing Scheduled", "Offer Made", "Negotiation", "Under Contract", "Closed", "Lost"] as const;
export function ilStageTone(stage: string): string {
  switch (stage) {
    case "Closed":
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "Lost":
      return "bg-stone-100 text-stone-600 border-stone-200";
    case "Under Contract":
    case "Negotiation":
      return "bg-sky text-white border-sky";
    case "Offer Made":
      return "bg-sky-50 text-ink border-sky";
    case "Mentioned":
      return "bg-amber-100 text-amber-900 border-amber-200";
    default:
      return "bg-cream text-ink border-line";
  }
}

// ---------- completeness and approval ----------
/**
 * Required Items Lists for RJL Israel: what a complete ticket carries, one list per kind of ticket. Jonathan edits
 * them on the Required Items Lists page; the defaults below seed the lists and stand in until loadIlRequired()
 * (src/lib/required-items.ts) has read his version. A key that is a ticket column is satisfied by that column; an
 * x_ key is a question with no column and its answer lives in the ticket's `extra` JSON. A ticket with anything
 * on its list blank waits under "Deals to be approved" on the dashboard until the data is chased down and approved.
 */
export type IlCategory = "projects" | "apartments" | "houses";
export type IlRequiredItem = { key: string; label: string; question?: string | null };
export const IL_CATEGORIES: { key: IlCategory; label: string }[] = [
  { key: "projects", label: "Projects" },
  { key: "apartments", label: "Apartments" },
  { key: "houses", label: "Houses" },
];
export const IL_DEFAULT_REQUIRED: Record<IlCategory, IlRequiredItem[]> = {
  projects: [
    { key: "developerId", label: "Developer (the yazam building or selling it)" },
    { key: "street", label: "Address (street and house number, enough to find on Google Maps)" },
    { key: "city", label: "City" },
    { key: "neighborhood", label: "Neighborhood" },
    { key: "totalUnits", label: "Total units in the project" },
    { key: "stories", label: "Building stories (floors per building)" },
    { key: "completionDate", label: "Expected delivery (month and year)" },
    { key: "amenities", label: "Amenities (doorman, pool, gym, jacuzzi, sauna, studio, co-working)" },
    { key: "brochureName", label: "Brochure (PDF)" },
  ],
  // Oct 16, 2026 (Jonathan): the floorplan with its price is what matters, since almost everything else reads off it. Rooms,
  // internal size and the floorplan are obligatory; the floor, stories, units in the building, direction, mamad, bathrooms,
  // the mirpasot (count, sizes, directions) and a private pool are read off the plan and never asked (stories and units are project items).
  apartments: [
    { key: "floorplanName", label: "Floorplan (per degem)" },
    { key: "priceNis", label: "Asking price (NIS)" },
    { key: "rooms", label: "Number of rooms (e.g. 3.5)" },
    { key: "internalSqm", label: "Internal size (m², without the mirpeset)" },
    { key: "apartmentType", label: "Apartment type (regular, garden or penthouse)" },
    { key: "developerId", label: "Developer (the yazam building or selling it)" },
    { key: "street", label: "Building address (street and house number, enough to find on Google Maps)" },
    { key: "city", label: "City" },
    { key: "neighborhood", label: "Neighborhood" },
    { key: "completionDate", label: "Year of construction or expected date of delivery (month and year)" },
    { key: "sellerType", label: "Seller type (yad rishona from the developer, or second hand)" },
    { key: "sukka", label: "Sukka balcony (yes, partial or no)" },
    { key: "ceilingCm", label: "Ceiling height (cm)" },
    { key: "parkingSpots", label: "Parking spots and configuration (how many; back to back or side by side; underground or open)" },
    { key: "machsan", label: "Machsan (storage room): yes or no" },
    { key: "machsanSqm", label: "Machsan (storage room) size (m²)" },
    { key: "machsanLocation", label: "Machsan location (in the unit, in the basement or by the parking)" },
  ],
  houses: [
    { key: "houseType", label: "House type (villa, semi-attached or cottage)" },
    { key: "street", label: "Address (street and house number, enough to find on Google Maps)" },
    { key: "city", label: "City" },
    { key: "neighborhood", label: "Neighborhood" },
    { key: "rooms", label: "Number of rooms (e.g. 5.5)" },
    { key: "floors", label: "How many floors (miflasim)" },
    { key: "ceilingCms", label: "Ceiling height per floor (cm)" },
    { key: "completionDate", label: "Built or expected delivery (month and year)" },
    { key: "parkingSpots", label: "Parking spots and configuration (how many; covered or open)" },
    { key: "sellerType", label: "Seller type (yad rishona from the developer, or second hand)" },
    { key: "mamad", label: "Mamad (yes or no)" },
    { key: "internalSqm", label: "Internal size (m²)" },
    { key: "mirpesetSqm", label: "Mirpeset size (m²), each mirpeset separately if there is more than one" },
    { key: "mirpesetDirection", label: "Mirpeset direction (north, south, east or west)" },
    { key: "sukka", label: "Sukka balcony (yes, partial or no)" },
    { key: "pool", label: "Private pool (yes or no)" },
    { key: "migrashSqm", label: "Migrash (plot) size (m²)" },
    { key: "priceNis", label: "Asking price (NIS)" },
    { key: "floorplanName", label: "Floorplan (a picture or PDF of the house's plan)" },
  ],
};
/** The live lists (swapped in by loadIlRequired). */
export const IL_REQUIRED: Record<IlCategory, IlRequiredItem[]> = {
  projects: [...IL_DEFAULT_REQUIRED.projects],
  apartments: [...IL_DEFAULT_REQUIRED.apartments],
  houses: [...IL_DEFAULT_REQUIRED.houses],
};
export function setIlRequired(lists: Partial<Record<IlCategory, IlRequiredItem[]>>) {
  for (const c of IL_CATEGORIES) if (lists[c.key]) IL_REQUIRED[c.key].splice(0, IL_REQUIRED[c.key].length, ...lists[c.key]!);
}
export const isCustomKey = (k: string) => k.startsWith("x_");
/** An address is complete only when Google Maps could find it: a street with a house number (Jonathan, Sep 23, 2026). "Eliezer Yafe St." alone is not. */
export const hasHouseNumber = (street: string | null | undefined) => Boolean(street && /\d/.test(street)); // a digit: the house number (the test looked for the letter d until Oct 6, 2026)
/**
 * The total mirpeset size is the truth (Jonathan, Sep 23, 2026): when a ticket has a stated total and several mirpasot,
 * their sizes are made to add up to it exactly. A mirpeset with no size takes the remainder (split when several have
 * none); otherwise the largest one absorbs the difference. Knowing the total matters more than the exact split.
 */
export function reconcileMirpasot<T extends { sqm: number | null }>(total: number | null | undefined, list: T[]): T[] {
  if (total == null || list.length < 2) return list;
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const known = list.filter((m) => m.sqm != null).reduce((t, m) => t + (m.sqm ?? 0), 0);
  const blanks = list.filter((m) => m.sqm == null).length;
  if (blanks) {
    const each = Math.max(0, r1((total - known) / blanks));
    return list.map((m) => (m.sqm == null ? { ...m, sqm: each } : m));
  }
  const diff = total - known;
  if (Math.abs(diff) < 0.05) return list;
  const big = list.reduce((b, m) => ((m.sqm ?? 0) > (b.sqm ?? 0) ? m : b), list[0]);
  return list.map((m) => (m === big ? { ...m, sqm: Math.max(0, r1((m.sqm ?? 0) + diff)) } : m));
}
/** Every developer on a ticket, the lead first: developerId plus the JSON list in developerIds (Jonathan, Sep 23, 2026: Mophet is Ramot Ba'ir with Adi Capital). */
export function developerIdList(row: { developerId?: string | null; developerIds?: string | null } | null | undefined): string[] {
  if (!row) return [];
  return [...new Set([row.developerId, ...parseJsonList(row.developerIds)].filter((x): x is string => Boolean(x)))];
}
/** The names of the developers after the lead, for a list cell: " + Adi Capital". */
export const coDeveloperNames = (row: { developerId?: string | null; developerIds?: string | null } | null | undefined, names: Map<string, string>) => developerIdList(row).slice(1).map((id) => names.get(id)).filter((x): x is string => Boolean(x));
/** The answers to list questions with no field of their own, from a ticket's `extra` JSON. */
export function parseExtra(v: unknown): Record<string, string> {
  try {
    const o = typeof v === "string" ? JSON.parse(v) : v;
    if (!o || typeof o !== "object") return {};
    return Object.fromEntries(Object.entries(o as Record<string, unknown>).filter(([, x]) => typeof x === "string" && x.trim()).map(([k, x]) => [k, (x as string).trim()]));
  } catch {
    return {};
  }
}
const listHas = (cat: IlCategory, key: string) => IL_REQUIRED[cat].some((i) => i.key === key);
/** Whether a listed item is still blank on a ticket row (a Prisma record as a plain object). */
const MIRPESET_KEYS = new Set(["mirpesetSqm", "mirpesetDirection", "mirpasot", "sukka", "sukkaSqm", "mirpesetCount"]);
function blankOn(row: Record<string, unknown>, key: string): boolean {
  if (isCustomKey(key)) return !parseExtra(row.extra)[key];
  if (row.mirpesetCount === 0 && MIRPESET_KEYS.has(key)) return false; // no mirpeset at all: nothing about one is missing (Sep 23, 2026)
  if (row.machsan === "No" && (key === "machsanSqm" || key === "machsanLocation")) return false; // size and place are asked unless there is no machsan (Jonathan, Oct 16, 2026: ask them on the sheet, not only once a machsan is confirmed)
  if (row.machsan == null && key === "machsan" && (row.machsanSqm != null || row.machsanLocation)) return false; // a size or place given means there is one
  if (!(key in row)) return false; // no column of that name on this kind of ticket (the rules below cover sukka and pool)
  if (key === "street" && typeof row[key] === "string" && !hasHouseNumber(row[key] as string)) return true; // an address counts only when it can be mapped: street and number (Jonathan, Sep 23, 2026)
  const v = row[key];
  if (v == null || v === "" || v === "[]") return true;
  if (key === "ceilingCms" && typeof v === "string") {
    const given = parseJsonList(v).filter((x) => x !== "").length;
    return given === 0 || (typeof row.floors === "number" && given < row.floors);
  }
  return false;
}
/** Sukka on every mirpeset, renovation year on a second-hand unit, project on a yad rishona apartment. */
function commonMissing(a: Record<string, unknown>, apartment: boolean): string[] {
  const out: string[] = [];
  const cat: IlCategory = apartment ? "apartments" : "houses";
  const list = parseMirpasot(typeof a.mirpasot === "string" ? a.mirpasot : "[]");
  const garden = a.apartmentType === "Garden apartment";
  if (listHas(cat, "sukka") && a.mirpesetSqm != null && (list.length === 0 || list.some((m) => !m.sukka))) out.push(list.length > 1 ? `Sukka balcony (yes, partial or no) for each ${garden ? "garden" : "mirpeset"}` : "Sukka balcony (yes, partial or no)");
  if (list.some((m) => m.sukka && m.sukka !== "No" && m.sukkaSqm == null)) out.push("Sukka balcony area (m²)");
  if (a.pool === "Yes" && a.poolSqm == null) out.push("Pool size (m²)"); // the private pool is one question on the unit (the list's "pool" line covers yes or no)
  if (isSecondHand(typeof a.sellerType === "string" ? a.sellerType : null) && a.renovationYear == null) out.push("Year of renovation (or never renovated)");
  if (apartment && typeof a.sellerType === "string" && a.sellerType.startsWith("Yad Rishona") && !a.projectId && !a.projectName) out.push("Project name");
  return out;
}
/**
 * What the ticket holds for each item on its Required Items List (Jonathan, Oct 13, 2026: "a way to quickly reference what
 * was provided against the list"), as "Label: value" pairs in the list's order; blank items are left out (they are the
 * missing list). A list field is read as its count, a yes or no as the word, a number as the number.
 */
export function providedOn(cat: IlCategory, row: Record<string, unknown>): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const show = (key: string, v: unknown): string | null => {
    if (v == null || v === "" || v === "[]") return null;
    if (typeof v === "boolean") return v ? "Yes" : "No";
    if (typeof v === "number") return key === "priceNis" ? `₪${v.toLocaleString("en-US")}` : /sqm/i.test(key) ? `${v} m²` : String(v);
    if (v instanceof Date) return isoDay(v);
    if (typeof v === "string") {
      if (key === "mirpasot") { const list = parseMirpasot(v); return list.length ? `${list.length} (${list.map((m) => [m.sqm != null ? `${m.sqm} m²` : null, m.direction, m.sukka ? `sukka ${m.sukka}` : null].filter(Boolean).join(" ")).filter(Boolean).join("; ")})` : null; }
      if (/^\s*\[/.test(v)) { const l = parseJsonList(v).filter((x) => x !== ""); return l.length ? l.join(", ") : null; }
      return v.length > 140 ? `${v.slice(0, 137)}...` : v;
    }
    return String(v);
  };
  for (const { key, label } of IL_REQUIRED[cat]) {
    if (key === "amenities" && cat === "projects") {
      const yes = parseJsonList(typeof row.amenities === "string" ? row.amenities : "[]"), no = parseJsonList(typeof row.amenitiesNo === "string" ? row.amenitiesNo : "[]");
      if (yes.length || no.length) out.push({ label, value: [yes.length ? `yes: ${yes.join(", ")}` : null, no.length ? `no: ${no.join(", ")}` : null].filter(Boolean).join("; ") });
      continue;
    }
    if (isCustomKey(key)) { const v = parseExtra(row.extra)[key]; if (v) out.push({ label, value: v }); continue; }
    if (blankOn(row, key)) continue;
    const v = key === "developerId" && typeof row.developerName === "string" ? row.developerName : key === "projectId" && typeof row.projectName === "string" ? row.projectName : row[key];
    const s = show(key, v);
    if (s) out.push({ label, value: s });
  }
  return out;
}

/** Labels of the apartment list items still blank. Empty means complete. */
export function apartmentMissing(a: Record<string, unknown>): string[] {
  const base = IL_REQUIRED.apartments.filter(({ key }) => blankOn(a, key)).map((f) => f.label);
  return [...base, ...commonMissing(a, true)];
}
export function houseMissing(h: Record<string, unknown>): string[] {
  const base = IL_REQUIRED.houses.filter(({ key }) => blankOn(h, key)).map((f) => f.label);
  const extra = commonMissing(h, false);
  if (typeof h.sellerType === "string" && h.sellerType.startsWith("Yad Rishona") && !h.developerId && !listHas("houses", "developerId")) extra.push("Developer");
  return [...base, ...extra];
}
/** The missing list for a count or a chip: the per-amenity "X (yes or no)" lines fold into one "Amenities" entry (The Que, Oct 16, 2026). */
export function compactMissing(list: string[]): string[] {
  const isAmenity = (m: string) => /\(yes or no\)$/.test(m) && (IL_AMENITIES as readonly string[]).some((a) => m.startsWith(a));
  const out = list.filter((m) => !isAmenity(m));
  if (list.some(isAmenity)) out.push("Amenities");
  return out;
}
export function projectMissing(p: Record<string, unknown>): string[] {
  // the Amenities line asks each amenity nobody has answered, one by one (Jonathan, Sep 23, 2026: ticking five does not mean the other two are absent)
  return IL_REQUIRED.projects.flatMap(({ key, label }) => (key === "amenities" ? amenitiesUnanswered(p as { amenities?: string | null; amenitiesNo?: string | null }).map((a) => `${a} (yes or no)`) : blankOn(p, key) ? [label] : []));
}

/** The year in "2016" or "06/2027" or "Q2 2028"; null when there is none. */
export const yearOf = (s: string | null | undefined): number | null => {
  const m = s?.match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
};

/** "06/2027" or "1998" on a ticket -> "2027-06" / "1998-01" for a month picker. */
export const toMonthInput = (v: string | null | undefined): string => {
  if (!v) return "";
  if (/^\d{4}-\d{2}$/.test(v)) return v;
  const my = v.match(/(\d{1,2})\s*\/\s*((?:19|20)\d{2})/);
  if (my) return `${my[2]}-${my[1].padStart(2, "0")}`;
  const y = v.match(/(?:19|20)\d{2}/);
  return y ? `${y[0]}-01` : "";
};
/**
 * What a month picker posted, back onto the ticket as "MM/YYYY". When the picker still shows what the ticket already
 * had (a year-only "1998" shows as 1998-01), the ticket's own value is kept, so an untouched field never rewrites itself.
 */
export const monthFromForm = (posted: string | null, orig: string | null): string | null => {
  if (!posted) return null;
  if (orig && toMonthInput(orig) === posted) return orig;
  const m = posted.match(/^(\d{4})-(\d{2})$/);
  return m ? `${m[2]}/${m[1]}` : posted;
};
