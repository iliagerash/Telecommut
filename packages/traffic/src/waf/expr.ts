/**
 * The Cloudflare Rules language, as far as the WAF tooling needs it
 * (JBP §8.3, DEV_PLAN.md A6): a tokenizer and parser that keep every node's
 * exact character span, a classifier for whole rule expressions, and
 * surgical edits that change one clause and leave every other byte as it was.
 *
 *   simple OR-list:   clause or clause or …
 *   guarded OR-list:  (clause or clause …) and <guard>   (or <guard> and (…))
 *   complex:          anything else (read-only in the tool)
 *
 * Clauses the tool understands (and can edit):
 *   ip.src in { 1.2.3.0/24 2001:db8::/32 … }    ip.src eq 1.2.3.4
 *   ip.src.asnum in { 13335 16509 }              ip.src.asnum eq 13335
 *   http.user_agent contains "…"                 lower(http.user_agent) contains "…"
 *   ip.src in $cloud_bots                         (any named list)
 *   ip.geoip.asnum in { … }                       (read as an ASN set, like ip.src.asnum)
 *   any other plain comparison or set (http.referer contains "…", http.user_agent eq "")
 *                                                 kept as it is: read-only "other" clauses
 *   (http.host eq "se.example.com" and <one of the above>)   host-scoped (read, for
 *                                                           coverage; the tool itself
 *                                                           always writes zone-wide)
 *
 * Every edit is checked by parsing the new expression and comparing all
 * clauses except the edited one with the old ones. No Worker or board imports.
 */

// --- tokens --------------------------------------------------------------------------------

export type TokKind = 'lparen' | 'rparen' | 'lbrace' | 'rbrace' | 'string' | 'word' | 'op' | 'list';

export interface Token {
  kind: TokKind;
  /** The raw text, exactly as in the expression. */
  text: string;
  /** For strings: the decoded value. */
  value?: string;
  start: number;
  end: number;
}

const OPS = ['==', '!=', '>=', '<=', '&&', '||', '~', '>', '<', '!'];

export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      out.push({ kind: ({ '(': 'lparen', ')': 'rparen', '{': 'lbrace', '}': 'rbrace' } as const)[c], text: c, start, end: ++i });
      continue;
    }
    if (c === '"') {
      let value = '';
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          value += src[i + 1];
          i += 2;
        } else value += src[i++];
      }
      if (src[i] !== '"') throw new SyntaxError(`unterminated string at ${start}`);
      i++;
      out.push({ kind: 'string', text: src.slice(start, i), value, start, end: i });
      continue;
    }
    // Raw strings: r"…" and r#"…"# (any number of #).
    const raw = /^r(#*)"/.exec(src.slice(i));
    if (raw) {
      const close = `"${raw[1]}`;
      const bodyStart = i + raw[0].length;
      const endAt = src.indexOf(close, bodyStart);
      if (endAt < 0) throw new SyntaxError(`unterminated raw string at ${start}`);
      i = endAt + close.length;
      out.push({ kind: 'string', text: src.slice(start, i), value: src.slice(bodyStart, endAt), start, end: i });
      continue;
    }
    if (c === '$') {
      const m = /^\$[A-Za-z0-9_]+/.exec(src.slice(i));
      if (!m) throw new SyntaxError(`bad list name at ${start}`);
      i += m[0].length;
      out.push({ kind: 'list', text: m[0], start, end: i });
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      i += op.length;
      out.push({ kind: 'op', text: op, start, end: i });
      continue;
    }
    // Words: field names, keywords, numbers, IPs and CIDRs (IPv6 has colons).
    const m = /^[A-Za-z0-9_.:\/\[\]*-]+/.exec(src.slice(i));
    if (!m) throw new SyntaxError(`unexpected "${c}" at ${start}`);
    i += m[0].length;
    out.push({ kind: 'word', text: m[0], start, end: i });
  }
  return out;
}

// --- AST ------------------------------------------------------------------------------------

export type Node =
  | { type: 'or' | 'and'; items: Node[]; start: number; end: number }
  | { type: 'not'; item: Node; start: number; end: number }
  | { type: 'group'; item: Node; start: number; end: number }
  | { type: 'cmp'; field: string; fieldStart: number; op: string; value: Token; start: number; end: number }
  | { type: 'in'; field: string; values: Token[]; open: Token; close: Token; start: number; end: number }
  | { type: 'inlist'; field: string; list: string; start: number; end: number }
  | { type: 'bool'; field: string; start: number; end: number };

const WORD_OPS = new Set(['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'contains', 'matches', 'wildcard', 'strict']);
const SYM_OPS: Record<string, string> = { '==': 'eq', '!=': 'ne', '>': 'gt', '<': 'lt', '>=': 'ge', '<=': 'le', '~': 'matches' };

export function parse(src: string): Node {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const take = () => toks[i++];
  const isWord = (t: Token | undefined, w: string) => t?.kind === 'word' && t.text.toLowerCase() === w;

  function orExpr(): Node {
    const first = andExpr();
    const items = [first];
    while (isWord(peek(), 'or') || (peek()?.kind === 'op' && peek().text === '||')) {
      take();
      items.push(andExpr());
    }
    return items.length === 1 ? first : { type: 'or', items, start: first.start, end: items[items.length - 1].end };
  }
  function andExpr(): Node {
    const first = notExpr();
    const items = [first];
    while (isWord(peek(), 'and') || (peek()?.kind === 'op' && peek().text === '&&')) {
      take();
      items.push(notExpr());
    }
    return items.length === 1 ? first : { type: 'and', items, start: first.start, end: items[items.length - 1].end };
  }
  function notExpr(): Node {
    const t = peek();
    if (isWord(t, 'not') || (t?.kind === 'op' && t.text === '!')) {
      take();
      const item = notExpr();
      return { type: 'not', item, start: t.start, end: item.end };
    }
    return primary();
  }
  /** A field: a.b.c, or a function call around one (lower(http.user_agent)), possibly with [index]. */
  function field(): { name: string; start: number; end: number } {
    const t = take();
    if (t?.kind !== 'word') throw new SyntaxError(`expected a field at ${t?.start ?? src.length}`);
    if (peek()?.kind === 'lparen' && /^[a-z_]+$/.test(t.text)) {
      take();
      const inner = field();
      const close = take();
      if (close?.kind !== 'rparen') throw new SyntaxError(`expected ) at ${close?.start ?? src.length}`);
      return { name: `${t.text}(${inner.name})`, start: t.start, end: close.end };
    }
    return { name: t.text, start: t.start, end: t.end };
  }
  function primary(): Node {
    const t = peek();
    if (!t) throw new SyntaxError('unexpected end of expression');
    if (t.kind === 'lparen') {
      take();
      const item = orExpr();
      const close = take();
      if (close?.kind !== 'rparen') throw new SyntaxError(`expected ) at ${close?.start ?? src.length}`);
      return { type: 'group', item, start: t.start, end: close.end };
    }
    const f = field();
    const next = peek();
    if (isWord(next, 'in')) {
      take();
      const open = take();
      if (open?.kind === 'list') return { type: 'inlist', field: f.name, list: open.text, start: f.start, end: open.end };
      if (open?.kind !== 'lbrace') throw new SyntaxError(`expected { or $list at ${open?.start ?? src.length}`);
      const values: Token[] = [];
      while (peek() && peek().kind !== 'rbrace') {
        const v = take();
        if (v.kind !== 'word' && v.kind !== 'string') throw new SyntaxError(`bad set value at ${v.start}`);
        values.push(v);
      }
      const close = take();
      if (close?.kind !== 'rbrace') throw new SyntaxError('unterminated set');
      return { type: 'in', field: f.name, values, open, close, start: f.start, end: close.end };
    }
    let op: string | null = null;
    if (next?.kind === 'word' && WORD_OPS.has(next.text.toLowerCase())) {
      take();
      op = next.text.toLowerCase();
      if (op === 'strict' && isWord(peek(), 'wildcard')) {
        take();
        op = 'strict wildcard';
      }
    } else if (next?.kind === 'op' && SYM_OPS[next.text]) {
      take();
      op = SYM_OPS[next.text];
    }
    if (!op) return { type: 'bool', field: f.name, start: f.start, end: f.end };
    const value = take();
    if (!value || (value.kind !== 'word' && value.kind !== 'string')) throw new SyntaxError(`expected a value at ${value?.start ?? src.length}`);
    return { type: 'cmp', field: f.name, fieldStart: f.start, op, value, start: f.start, end: value.end };
  }

  const node = orExpr();
  if (i !== toks.length) throw new SyntaxError(`unexpected "${toks[i].text}" at ${toks[i].start}`);
  return node;
}

// --- clauses and classification ----------------------------------------------------------

export type ClauseKind = 'ip-set' | 'ip-eq' | 'asn-set' | 'asn-eq' | 'ua-contains' | 'list' | 'other';

export interface Clause {
  kind: ClauseKind;
  /** Values: IPs/CIDRs, ASNs, the UA substring, or the list name. */
  values: string[];
  /** Host scope: (http.host eq "x" and …). */
  host?: string;
  /** "lower(http.user_agent)" for case-insensitive UA clauses. */
  field: string;
  node: Node;
}

const unwrap = (n: Node): Node => (n.type === 'group' ? unwrap(n.item) : n);
const tokValue = (t: Token) => t.value ?? t.text;

/** The clause this node is, or null when the tool doesn't understand it. */
export function clauseOf(node: Node, other = true): Clause | null {
  const n = unwrap(node);
  if (n.type === 'and' && n.items.length === 2) {
    const [a, b] = n.items.map(unwrap);
    const hostNode = [a, b].find((x) => x.type === 'cmp' && x.field === 'http.host' && x.op === 'eq');
    const other_ = hostNode === a ? b : a;
    if (hostNode && hostNode.type === 'cmp') {
      const inner = clauseOf(other_);
      if (inner && !inner.host && inner.kind !== 'other') return { ...inner, host: tokValue(hostNode.value), node };
    }
    return null;
  }
  if (n.type === 'in' && n.field === 'ip.src') return { kind: 'ip-set', values: n.values.map(tokValue), field: n.field, node };
  if (n.type === 'in' && (n.field === 'ip.src.asnum' || n.field === 'ip.geoip.asnum')) return { kind: 'asn-set', values: n.values.map(tokValue), field: n.field, node };
  if (n.type === 'cmp' && n.op === 'eq' && n.field === 'ip.src') return { kind: 'ip-eq', values: [tokValue(n.value)], field: n.field, node };
  if (n.type === 'cmp' && n.op === 'eq' && (n.field === 'ip.src.asnum' || n.field === 'ip.geoip.asnum')) return { kind: 'asn-eq', values: [tokValue(n.value)], field: n.field, node };
  if (n.type === 'cmp' && n.op === 'contains' && (n.field === 'http.user_agent' || n.field === 'lower(http.user_agent)') && n.value.kind === 'string') {
    return { kind: 'ua-contains', values: [tokValue(n.value)], field: n.field, node };
  }
  if (n.type === 'inlist' && n.field === 'ip.src') return { kind: 'list', values: [n.list], field: n.field, node };
  // Any other plain comparison or set: not edited, but it must not make the whole rule read-only (its text, field and
  // operator are compared before and after every edit like the others).
  if (!other) return null;
  if (n.type === 'cmp') return { kind: 'other', values: [`${n.op} ${tokValue(n.value)}`], field: n.field, node };
  if (n.type === 'in') return { kind: 'other', values: n.values.map(tokValue), field: n.field, node };
  if (n.type === 'inlist') return { kind: 'other', values: [n.list], field: n.field, node };
  return null;
}

export type RuleClass = 'simple' | 'guarded' | 'complex';

export interface Analysis {
  class: RuleClass;
  clauses: Clause[];
  /** The OR node holding the clauses (for appending), or the single clause. */
  orNode: Node | null;
  /** The guard text for a guarded OR-list, e.g. "not cf.client.bot". */
  guard?: string;
  /** For a guarded list: the group "( … )" around the OR-list. */
  group?: Node;
  error?: string;
}

/** The list of clauses of an OR node (or a single clause), or null if any is not understood. */
function orClauses(n: Node, expression: string): Clause[] | null {
  const items = n.type === 'or' ? n.items : [n];
  const out: Clause[] = [];
  for (const item of items) {
    let c = clauseOf(item);
    // Inside an OR-list, "(a) and (b)" is one self-contained clause: kept as it is, never edited. (Not for a lone top-level
    // AND: that is how a guarded rule looks.)
    if (!c && n.type === 'or' && unwrap(item).type === 'and') c = { kind: 'other', values: [expression.slice(item.start, item.end)], field: '', node: item };
    if (!c) return null;
    out.push(c);
  }
  return out;
}

export function analyze(expression: string): Analysis {
  let root: Node;
  try {
    root = parse(expression);
  } catch (err) {
    return { class: 'complex', clauses: [], orNode: null, error: err instanceof Error ? err.message : String(err) };
  }
  const top = unwrap(root);
  const simple = orClauses(top, expression);
  if (simple) return { class: 'simple', clauses: simple, orNode: top };
  // (a or b …) and guard   |   guard and (a or b …)
  if (top.type === 'and' && top.items.length === 2) {
    for (const [listSide, guardSide] of [[top.items[0], top.items[1]], [top.items[1], top.items[0]]]) {
      if (listSide.type !== 'group') continue;
      const inner = unwrap(listSide);
      const clauses = orClauses(inner, expression);
      if (clauses && clauseOf(guardSide, false) === null) {
        return { class: 'guarded', clauses, orNode: inner, group: listSide, guard: expression.slice(guardSide.start, guardSide.end) };
      }
    }
  }
  return { class: 'complex', clauses: [], orNode: null };
}

// --- surgical edits ------------------------------------------------------------------------

export interface Edit {
  expression: string;
  /** What changed, for the preview and the log. */
  summary: string;
}

/** Clauses as plain data, for comparing two expressions. */
const plain = (cs: Clause[]) => cs.map((c) => ({ kind: c.kind, values: [...c.values], host: c.host ?? '', field: c.field }));

function check(before: Analysis, after: string, expect: ReturnType<typeof plain>): void {
  const a = analyze(after);
  if (a.class !== before.class) throw new Error(`edit changed the rule's shape (${before.class} → ${a.class})`);
  if (before.class === 'guarded' && a.guard !== before.guard) throw new Error('edit changed the guard');
  if (JSON.stringify(plain(a.clauses)) !== JSON.stringify(expect)) throw new Error('re-parse check failed: other clauses differ');
}

/** The literal for a value in a set or comparison: IPs, CIDRs and ASNs bare, UA substrings quoted. */
export function literal(kind: 'ip' | 'asn' | 'ua', value: string): string {
  if (kind === 'ua') return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  if (kind === 'asn' && !/^\d{1,10}$/.test(value)) throw new Error(`bad ASN ${value}`);
  if (kind === 'ip' && !/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(value)) throw new Error(`bad IP or CIDR ${value}`);
  return value;
}

/**
 * Adds a value to the clause at `index` (an ip-set or asn-set): inserted
 * before the closing brace, with one space. Nothing else changes.
 */
export function addToSet(expression: string, index: number, value: string): Edit {
  const a = analyze(expression);
  if (a.class === 'complex') throw new Error('not an editable rule');
  const clause = a.clauses[index];
  const node = clause && unwrap(clause.host ? (unwrap(clause.node) as Extract<Node, { type: 'and' }>).items.map(unwrap).find((x) => x.type === 'in')! : clause.node);
  if (!clause || !node || node.type !== 'in') throw new Error('the destination clause is not a set');
  const kind = clause.kind === 'asn-set' ? 'asn' : 'ip';
  const lit = literal(kind, value);
  if (clause.values.includes(lit)) throw new Error(`${value} is already in the set`);
  const at = node.close.start;
  // Only an insertion: "{a b}" → "{a b c}", "{ a b }" → "{ a b c }".
  const before = expression.slice(0, at);
  const next = /\s$/.test(before) ? `${before}${lit} ${expression.slice(at)}` : `${before} ${lit}${expression.slice(at)}`;
  const expect = plain(a.clauses);
  expect[index].values.push(lit);
  check(a, next, expect);
  return { expression: next, summary: `added ${value} to clause ${index + 1}` };
}

/** Removes a value from a set clause; the clause itself goes when it was the last value. */
export function removeFromSet(expression: string, index: number, value: string): Edit {
  const a = analyze(expression);
  if (a.class === 'complex') throw new Error('not an editable rule');
  const clause = a.clauses[index];
  const node = clause && unwrap(clause.host ? (unwrap(clause.node) as Extract<Node, { type: 'and' }>).items.map(unwrap).find((x) => x.type === 'in')! : clause.node);
  if (!clause || !node || node.type !== 'in') throw new Error('the clause is not a set');
  const tok = node.values.find((t) => tokValue(t) === value);
  if (!tok) throw new Error(`${value} is not in the set`);
  if (node.values.length === 1) return removeClause(expression, index);
  // Remove the token and the whitespace before it.
  let from = tok.start;
  while (from > 0 && /\s/.test(expression[from - 1]) && from - 1 > node.open.start) from--;
  const next = expression.slice(0, from) + expression.slice(tok.end);
  const expect = plain(a.clauses);
  expect[index].values = expect[index].values.filter((v) => v !== value);
  check(a, next, expect);
  return { expression: next, summary: `removed ${value} from clause ${index + 1}` };
}

/**
 * Appends ` or <clause>` to the OR-list (inside the group for a guarded rule). The new clause follows the list's style:
 * wrapped as `(…)` when the list's clauses are, as in rules written in the dashboard, so the builder keeps opening them;
 * bare in a bare list such as the inside of a guarded group.
 */
export function appendClause(expression: string, clauseText: string): Edit {
  const a = analyze(expression);
  if (a.class === 'complex' || !a.orNode) throw new Error('not an editable rule');
  const added = clauseOf(parse(clauseText));
  if (!added) throw new Error(`not a clause the tool understands: ${clauseText}`);
  const wrapped = a.clauses.some((c) => c.node.type === 'group') && parse(clauseText).type !== 'group' ? `(${clauseText})` : clauseText;
  const at = a.orNode.end;
  const next = `${expression.slice(0, at)} or ${wrapped}${expression.slice(at)}`;
  check(a, next, [...plain(a.clauses), ...plain([added])]);
  return { expression: next, summary: `appended ${clauseText}` };
}

/** Removes the clause at `index` with its " or " connector. Refuses to remove the only clause. */
export function removeClause(expression: string, index: number): Edit {
  const a = analyze(expression);
  if (a.class === 'complex') throw new Error('not an editable rule');
  if (a.clauses.length < 2) throw new Error('the rule has only this clause; disable or delete the rule in the dashboard instead');
  const c = a.clauses[index];
  if (!c) throw new Error('no such clause');
  const prev = a.clauses[index - 1];
  const nextC = a.clauses[index + 1];
  // Cut from the end of the previous clause (taking its " or ") or up to the start of the next one.
  const from = prev ? prev.node.end : c.node.start;
  const to = prev ? c.node.end : nextC.node.start;
  const next = expression.slice(0, from) + expression.slice(to);
  check(a, next, plain(a.clauses.filter((_, i) => i !== index)));
  return { expression: next, summary: `removed clause ${index + 1}` };
}

/** The text of a new clause for an action value. */
export function clauseText(kind: 'ip' | 'asn' | 'ua', value: string, opts: { lowerUa?: boolean } = {}): string {
  const base =
    kind === 'ip' ? `ip.src in {${literal('ip', value)}}`
      : kind === 'asn' ? `ip.src.asnum in {${literal('asn', value)}}`
        : `${opts.lowerUa ? 'lower(http.user_agent)' : 'http.user_agent'} contains ${literal('ua', opts.lowerUa ? value.toLowerCase() : value)}`;
  return base;
}

export const MAX_EXPRESSION = 4096;
