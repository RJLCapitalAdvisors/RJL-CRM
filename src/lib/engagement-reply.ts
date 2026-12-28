/**
 * What a sponsor did to the group list when they answered the engagement letter (Jonathan, Sep 25, 2026: Elan at
 * Certes erased the groups he had already contacted from the quoted list and wrote "let's get it going"). A reply
 * can erase names from the quoted list, cross them out, or say which to drop; every one of those unticks the group
 * on the ticket's engagement card and the struck list is kept on the deal so Jonathan sees what the sponsor did.
 */

export type StruckGroup = { name: string; companyId: string | null; how: "erased" | "crossed out" | "asked" | "left out"; at: string; by: string | null };
type Group = { name: string; companyId: string | null; domain?: string | null };

export const normName = (s: string) => s.toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9]+/g, " ").trim();

/** A group's name matches a line of the list when it is the same, one starts with the other (four letters or more), or the line is the group's domain. */
export function lineMatchesGroup(line: string, g: Group): boolean {
  // "Aureon/Quilvest" names one group two ways (Zamir Kazi, Oct 26, 2026): either half may match
  if (line.includes("/") && !/https?:|www\./i.test(line)) return line.split("/").some((part) => part.trim().length >= 3 && lineMatchesGroup(part, g)) || lineMatchesGroup(line.replace(/\//g, " "), g);
  const l = normName(line), n = normName(g.name);
  if (!l || !n) return false;
  if (l === n) return true;
  if (l.length >= 4 && n.length >= 4 && (n.startsWith(l) || l.startsWith(n))) return true;
  if (l.length >= 3 && n.split(" ")[0] === l) return true; // "HPS" on the list for HPS Investment Partners
  const label = (g.domain ?? "").toLowerCase().split(".")[0];
  return Boolean(label && label.length >= 4 && (l === label || l === (g.domain ?? "").toLowerCase()));
}

/** Words too common in firm names to tell one firm from another. */
const COMMON_NAME_WORDS = new Set(["the", "real", "estate", "capital", "partners", "partner", "group", "investment", "investments", "investors", "management", "equity", "equities", "advisors", "advisers", "realty", "properties", "property", "holdings", "fund", "funds", "global", "american", "national", "first", "new", "asset", "assets", "ventures", "trust", "financial", "company", "associates", "development", "residential", "commercial"]);

/**
 * Does a name the sponsor asked to take off mean this group? The name as the list would match it (the same, one starting with
 * the other, the first word alone, the domain); or the sponsor's shorter way of writing it, whole words in a row inside the
 * group's name; or the same telling first word with the rest abbreviated or drawn from the group's name ("Harbor RE" for
 * Harbor Real Estate Partners). Never a shared common word: one group asked out took two more with it, because its name
 * contained their first words, "real" and "partners" (Jonathan, Dec 28, 2026: "groups from the engagement all stay on the
 * list and aren't dropped for no reason").
 */
export function removalNamesGroup(asked: string, g: Group): boolean {
  const r = normName(asked), n = normName(g.name);
  if (!r || !n) return false;
  if (lineMatchesGroup(asked, g)) return true;
  const rw = r.split(" "), nw = n.split(" ");
  const telling = (w: string) => w.length > 2 && !COMMON_NAME_WORDS.has(w);
  if (rw.some(telling) && ` ${n} `.includes(` ${r} `)) return true;
  if (rw[0] !== nw[0] || rw[0].length < 4 || !telling(rw[0])) return false;
  const initials = nw.slice(1).map((w) => w[0]).join("");
  return rw.slice(1).every((w) => nw.includes(w) || (w.length <= 3 && initials.startsWith(w)));
}

const STRUCK_OPEN = "[struck]", STRUCK_CLOSE = "[/struck]";

/** The reply as lines of text; crossed-out passages (s, strike, del, line-through styles) carry a [struck] marker. */
export function replyLines(html: string): string[] {
  let h = html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<head[\s\S]*?<\/head>/gi, " ");
  h = h.replace(/<(s|strike|del)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => `${STRUCK_OPEN}${inner}${STRUCK_CLOSE}`);
  h = h.replace(/<(span|p|div|li|font|b|i|u|em|strong)\b[^>]*style="[^"]*line-through[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => `${STRUCK_OPEN}${inner}${STRUCK_CLOSE}`);
  return h
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    // a list written on one line ("Abod Capital · Aureon/Quilvest · Calibogue · ...", Zamir Kazi, Oct 26, 2026) is one name per separator
    .split(/\n|\s*[·•]\s*|\s\|\s/)
    .map((l) => l.trim())
    .filter(Boolean);
}

const isBoundary = (l: string) => /wrote:\s*$/i.test(l) || /^From:/.test(l) || /^-{3,}\s*Original Message/i.test(l);

/** The sponsor's own words (above the first quoted header) and the first quoted email (the letter they sent back). */
export function splitReply(lines: string[]): { own: string[]; quoted: string[] } {
  const b1 = lines.findIndex(isBoundary);
  if (b1 < 0) return { own: lines, quoted: [] };
  // the "On ... wrote:" header can run over several lines once tags become line breaks: step back to its "On " line
  let start = b1;
  for (let i = b1; i >= Math.max(0, b1 - 4); i--) if (/^On [A-Z][a-z]{2},? /.test(lines[i])) start = i;
  const b2 = lines.findIndex((l, i) => i > b1 && isBoundary(l));
  return { own: lines.slice(0, start), quoted: lines.slice(b1 + 1, b2 > 0 ? b2 : undefined) };
}

/**
 * The letter's groups the sponsor wrote out in their OWN words, above the quoted letter (Oct 15, 2026: Kyle Corrigan
 * at Citivest typed "Here is the revised list excluding folks we've already reached out to" and 15 of the 29 names;
 * the quoted letter below was untouched, so the erased/crossed reading saw nothing removed). Bullets are ignored.
 */
export function ownListGroups<G extends Group>(groups: G[], html: string): G[] {
  const { own } = splitReply(replyLines(html));
  const bare = (l: string) => l.replace(/\[\/?struck\]/g, "").replace(/^(?:[•·▪◦*\-–]|o(?=\s)|\d+[.)])\s*/, "").trim();
  return groups.filter((g) => own.some((l) => lineMatchesGroup(bare(l), g)));
}

export type ListReading = { listSeen: boolean; erased: Group[]; crossed: Group[]; kept: Group[]; listText: string };

/**
 * Compare the deal's groups with the list the sponsor sent back. The list counts as seen when most of the groups
 * appear in the quoted email; then a group with no line is erased and a group on a crossed-out line is crossed out.
 * Without the list (a bare "confirmed"), nothing is erased.
 */
export function readGroupList(groups: Group[], html: string): ListReading {
  const { quoted } = splitReply(replyLines(html));
  const struckLine = (l: string) => l.includes(STRUCK_OPEN);
  const clean = (l: string) => l.replace(/\[\/?struck\]/g, "").trim();
  const erased: Group[] = [], crossed: Group[] = [], kept: Group[] = [];
  for (const g of groups) {
    const hits = quoted.filter((l) => lineMatchesGroup(clean(l), g));
    if (!hits.length) erased.push(g);
    else if (hits.every(struckLine)) crossed.push(g);
    else kept.push(g);
  }
  const listSeen = groups.length > 0 && kept.length + crossed.length >= Math.max(3, Math.ceil(groups.length / 2));
  const listText = quoted
    .filter((l) => groups.some((g) => lineMatchesGroup(clean(l), g)) || /remove|delete|strike|skip|drop|\bno\b|\bx\b|keep|ok|fine|already|relationship|contacted|talking/i.test(clean(l)))
    .slice(0, 160)
    .join("\n");
  return listSeen ? { listSeen, erased, crossed, kept, listText } : { listSeen: false, erased: [], crossed: [], kept: groups, listText: "" };
}

export type ListSection<G extends Group = Group> = { heading: string; groups: G[] };

/**
 * The sections of the list RJL wrote to the sponsor, when it had headings ("Tier 1 - Already approached", "Tier 2 - New
 * groups for pref"): a heading is a line that names no group and sits right above a run of group lines. Kyle Corrigan
 * (Citivest, Oct 24, 2026) sent back "Revised list for Tier 2" with sixteen names; the Tier 1 groups were not on it and
 * were never meant to come off, so a revised list is read against the section it names, not the whole proposal.
 */
export function listSections<G extends Group>(text: string, groups: G[]): ListSection<G>[] {
  const bare = (l: string) => l.replace(/^(?:[•·▪◦*\-–]|o(?=\s)|\d+[.)])\s*/, "").replace(/\s[–-]\s.*$/, "").trim();
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const out: ListSection<G>[] = [];
  let heading: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const g = groups.find((x) => lineMatchesGroup(bare(lines[i]), x));
    if (g) {
      if (!heading) heading = "";
      const sec = out.find((s) => s.heading === heading) ?? (out.push({ heading, groups: [] }), out[out.length - 1]);
      if (!sec.groups.includes(g)) sec.groups.push(g);
      continue;
    }
    if (/^(?:[•·▪◦*\-–]|o(?=\s)|\d+[.)])\s/.test(lines[i])) continue; // a bullet naming no ticket group (Stonehill, with no contact in the CRM) is still a list line, never a heading
    const nextIsGroup = lines[i + 1] && groups.some((x) => lineMatchesGroup(bare(lines[i + 1]), x));
    if (nextIsGroup && lines[i].length <= 90) heading = lines[i];
  }
  return out.filter((s) => s.heading && s.groups.length);
}

/** The sections the sponsor's own words name ("Revised list for Tier 2 below"): matched on the heading's first words, before any dash or colon. */
export function sectionsNamed<G extends Group>(ownWords: string, sections: ListSection<G>[]): ListSection<G>[] {
  const w = ` ${normName(ownWords)} `;
  return sections.filter((s) => {
    const key = normName(s.heading.split(/\s[–-]\s|:/)[0]);
    return key.length >= 4 && w.includes(` ${key} `);
  });
}
