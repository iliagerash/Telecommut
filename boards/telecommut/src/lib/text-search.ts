/**
 * "Contains" search for the admin's lists that ignores capitals and accents in any alphabet. SQLite's lower() and LIKE only know
 * A–Z ("παρδαλό" never found "ΠΑΡΔΑΛΟ"), and D1 refuses LIKE patterns over 50 bytes (24 Greek or Cyrillic letters). So the typed
 * text is folded here, and the column is folded in SQL with one replace() per variant of the letters that were typed. Alphabets
 * without capitals or accents (Hebrew, Thai, Chinese) need no replace() and match as they are.
 */

/** Where letters with capitals or accents live: Latin to Armenian, Arabic, Georgian, then Latin and Greek with rarer accents. */
const RANGES = [[0x80, 0x58f], [0x600, 0x6ff], [0x10a0, 0x10ff], [0x1c90, 0x1cbf], [0x1e00, 0x1fff]];
/** D1 allows an expression 100 levels deep: the replace()s are split over nested subqueries of this many. */
const STEP = 60;
/** D1 refuses GLOB patterns over 50 bytes. */
const PATTERN_BYTES = 48;

let folds: Map<string, string> | undefined;
let variants: Map<string, string[]> | undefined;

function build(): void {
  folds = new Map([['ς', 'σ']]);
  for (const [from, to] of RANGES) {
    for (let cp = from; cp <= to; cp++) {
      const c = String.fromCodePoint(cp);
      if (folds.has(c) || !/\p{L}/u.test(c)) continue;
      const [first, ...marks] = c.normalize('NFD');
      const base = marks.every((m) => /\p{M}/u.test(m)) ? first : c;
      const folded = base.toLowerCase();
      if (folded !== c && [...folded].length === 1) folds.set(c, folded);
    }
  }
  variants = new Map();
  for (const [c, base] of folds) variants.set(base, [...(variants.get(base) ?? []), c]);
}

/** Small letters without accents: "Παρδαλό" → "παρδαλο", "Müller" → "muller", "Київ" → "киів". */
export function foldText(s: string): string {
  if (!folds) build();
  return [...s.normalize('NFC')].map((c) => folds!.get(c) ?? c.toLowerCase()).join('');
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * A GLOB pattern that every value containing `needle` (folded) matches, to rule out the others cheaply: letters with few forms as
 * a set of those forms, everything else as any one character. The stretch with the most sets that fits; null when there is none.
 */
function roughPattern(needle: string): string | null {
  const sets = [...needle].map((c) => {
    if (!/[\p{L}\p{N}]/u.test(c)) return '?';
    const forms = [...new Set([c, c.toUpperCase(), ...(variants!.get(c) ?? [])])].filter((f) => [...f].length === 1);
    return forms.length > 1 ? `[${forms.join('')}]` : c;
  });
  let best = '';
  let most = 0;
  for (const widest of [8, 14, 24, PATTERN_BYTES - 2]) {
    const parts = sets.map((set) => (bytes(set) <= widest ? set : '?'));
    for (let from = 0; from < parts.length; from++) {
      let pattern = '';
      let count = 0;
      for (const part of parts.slice(from)) {
        pattern += part;
        if (bytes(pattern) > PATTERN_BYTES - 2) break;
        if (part !== '?' && ++count > most) [most, best] = [count, pattern];
      }
    }
  }
  return most ? `*${best}*` : null;
}

/**
 * SQL that is true when any of `columns` contains `q`, and its parameters (one `?` per use, in order). `columns` are SQL
 * expressions from the code, never user input; NULL counts as empty. A value in plain ASCII, or one
 * that roughPattern rules out, skips the replace()s, which are the slow part.
 */
export function textMatch(columns: string[], q: string): { sql: string; params: string[] } {
  const needle = foldText(q);
  const swaps = [...new Set(needle)].flatMap((base) => (variants!.get(base) ?? []).map((v) => `'${v}','${base}'`));
  const rough = roughPattern(needle);
  const params: string[] = [];
  const parts = columns.map((column) => {
    params.push(needle);
    const plain = `instr(lower(${column}), ?) > 0`;
    if (!swaps.length) return plain;
    let from = `SELECT lower(${column}) AS t`;
    for (let i = 0; i < swaps.length; i += STEP) {
      const step = swaps.slice(i, i + STEP);
      from = `SELECT ${'replace('.repeat(step.length)}t${step.map((s) => `,${s})`).join('')} AS t FROM (${from})`;
    }
    if (rough) params.push(rough);
    params.push(needle);
    return `${plain} OR (${column} GLOB '*[^ -~]*' AND ${rough ? `${column} GLOB ? AND ` : ''}(SELECT instr(t, ?) FROM (${from})) > 0)`;
  });
  return { sql: `(${parts.join(' OR ')})`, params };
}
