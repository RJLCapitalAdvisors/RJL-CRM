/**
 * How well does what was typed match these words about a person or a firm? Lower is better (Jonathan, Dec 9, 2026: "when I type
 * something it favors what STARTS with that"): 0 when one of the fields starts with it, 1 when a word inside a field starts with
 * it, 2 when it is only somewhere in the middle of a word, 3 when it is not there at all. Several words typed: the ranks add up.
 * Quotes and brackets at the start of a name do not count ("Rem" finds a firm written "Rem Capital" with a quote before it).
 */
export function matchRank(typed: string, fields: (string | null | undefined)[]): number {
  const clean = (s: string) => s.toLowerCase().replace(/^[^a-z0-9]+/, "");
  const words = typed.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const texts = fields.filter((f): f is string => Boolean(f)).map(clean);
  const one = (w: string) => {
    let best = 3;
    for (const t of texts) {
      if (t.startsWith(w)) return 0;
      if (t.split(/[^a-z0-9]+/).some((part) => part.startsWith(w))) best = Math.min(best, 1);
      else if (t.includes(w)) best = Math.min(best, 2);
    }
    return best;
  };
  return words.reduce((sum, w) => sum + one(w), 0);
}

/** Best matches first; ties keep the order they came in. */
export function byMatch<T>(typed: string, rows: T[], fields: (row: T) => (string | null | undefined)[]): T[] {
  return rows.map((row, i) => ({ row, i, rank: matchRank(typed, fields(row)) })).sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.row);
}

/**
 * The list to show: when anything starts with what was typed (a name, or a word inside one), only those, best first; matches in
 * the middle of a word are shown only when nothing starts with it ("having it anywhere in the word gives too many options").
 */
export function startsFirst<T>(typed: string, rows: T[], fields: (row: T) => (string | null | undefined)[]): T[] {
  const words = typed.trim().split(/\s+/).filter(Boolean).length;
  const ranked = byMatch(typed, rows, fields);
  const starting = ranked.filter((row) => matchRank(typed, fields(row)) <= words);
  return starting.length ? starting : ranked;
}
