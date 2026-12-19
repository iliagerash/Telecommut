/**
 * CV file → text → structured profile fields. The file is never stored; callers pass it in and get fields back for
 * the candidate to review.
 *
 * Since 2026-12-17 (tested on 28 CVs in Spanish, English and Greek, ~/Work/Docs/RESUME_PARSING.md):
 *   - text: our own, no Workers AI. A PDF is read with pdf.js by its layout (lines rebuilt from text positions, columns kept
 *     apart, a dates column kept on its lines: plain pdf.js text detached the dates of two-column CVs from their jobs); a DOCX
 *     from its XML. toMarkdown is gone: on the same CVs it gave the model nothing better.
 *   - model: Qwen4 35B on Hetzner's Inference API (EU, no data kept) when the board has HETZNER_INFERENCE_TOKEN: about 3 times
 *     faster than Mistral Small and about half the price, as accurate; Workers AI's Mistral Small 3.1 when it isn't set, and
 *     as the fallback when Hetzner fails or answers with nothing usable.
 * Budgets: 8192 output tokens (2048 truncated most parses), input capped at 40,000 characters as a backstop.
 */

export const CV_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';
/** Hetzner Inference API: OpenAI-compatible chat completions; reasoning off (it only slows the answer). */
export const HETZNER_URL = 'https://inference.hetzner.com/v1/chat/completions';
export const HETZNER_MODEL = 'Qwen/Qwen4-35B-A3B';
/** A Hetzner answer that takes longer than this falls back to Workers AI (its own limit is 300 s). */
const HETZNER_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 8192;
const MAX_INPUT_CHARS = 40_000;
/** Less text than this is almost always a scanned CV without a text layer. */
const MIN_TEXT_CHARS = 100;

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const CV_MIME_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export type EmploymentType = 'FULL_TIME' | 'PART_TIME' | 'CONTRACTOR' | 'TEMPORARY' | 'INTERN';

export interface ParsedCv {
  name: string;
  phone: string;
  title: string;
  summary: string;
  city: string;
  country: string;
  category_ids: number[];
  employment_types: EmploymentType[];
  salary: { amount: number | null; currency: string; period: string };
  skills: string[];
  languages: { language: string; level: string }[];
  experience: { title: string; company: string; start: string; end: string; current: boolean; description: string }[];
  education: { degree: string; field: string; school: string; year: string }[];
  /** Every other section (accomplishments, certifications, projects, volunteering…): a title and its lines. */
  sections: { title: string; items: string[] }[];
}

export class CvError extends Error {
  readonly code: 'unsupported' | 'too_large' | 'no_text' | 'convert_failed' | 'parse_failed' | 'truncated' | 'rate';
  // No parameter property: the node tests load this file with type stripping only.
  constructor(code: CvError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export interface CvCategory {
  id: number;
  title: string;
}

const str = { type: 'string' };
const schemaFor = (maxCategory: number) => ({
  type: 'object',
  properties: {
    name: str,
    phone: str,
    title: str,
    summary: str,
    city: str,
    country: str,
    category_ids: { type: 'array', items: { type: 'integer', minimum: 1, maximum: maxCategory }, maxItems: 1 },
    employment_types: { type: 'array', items: { type: 'string', enum: ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN'] } },
    salary: { type: 'object', properties: { amount: { type: ['number', 'null'] }, currency: str, period: { type: 'string', enum: ['', 'HOUR', 'MONTH', 'YEAR'] } } },
    skills: { type: 'array', items: str },
    languages: { type: 'array', items: { type: 'object', properties: { language: str, level: str }, required: ['language', 'level'] } },
    experience: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: str, company: str, start: str, end: str, current: { type: 'boolean' }, description: str },
        required: ['title', 'company', 'start', 'end', 'current', 'description'],
      },
    },
    education: {
      type: 'array',
      items: { type: 'object', properties: { degree: str, field: str, school: str, year: str }, required: ['degree', 'field', 'school', 'year'] },
    },
    sections: {
      type: 'array',
      items: { type: 'object', properties: { title: str, items: { type: 'array', items: str } }, required: ['title', 'items'] },
    },
  },
  required: ['name', 'phone', 'title', 'summary', 'city', 'country', 'category_ids', 'employment_types', 'salary', 'skills', 'languages', 'experience', 'education', 'sections'],
});

/**
 * Prompt v2 (2026-12-17, the CV test): valid JSON spelled out (a quote inside a value once broke it); dates never get a month the CV
 * doesn't give, and a season or semester counts as its year; sections copied in full; one category, as resumeFromCv uses only the first.
 */
const systemPrompt = (categories: CvCategory[]) => [
  'You read a CV (resume) and return its content as JSON matching the given schema. Return only the JSON object, and make it valid JSON: escape every double quote inside a value as \\" and put no line breaks inside a value.',
  'Rules:',
  '- Copy text in the language of the CV; do not translate.',
  '- Use "" for anything the CV does not say, and [] for empty lists. Never invent facts and never write "N/A".',
  '- title: the job the person is looking for, or their latest job title.',
  '- summary: the profile/summary paragraph if there is one, at most 600 characters.',
  '- experience: one entry per distinct job, newest first. start/end as YYYY-MM when the CV gives the month, YYYY when it gives only the year; a season or semester (Summer 2022, 2020A, 2024-2) counts as that year; never add a month the CV does not give, and never leave out a date the CV gives; end "" and current true for a job still held. Industry labels are not jobs.',
  '- education: one entry per degree or course; year = year finished.',
  '- languages: level in the CV\'s own words (e.g. "native", "C1", "flytande").',
  '- sections: every other section of the CV that is none of summary, experience, education, skills or languages (for example accomplishments, certifications, projects, awards, volunteering, publications, interests, references). One entry per section or sub-section, with its title as written; items: one per bullet or line, each complete (with its place and dates). Copy every line of every such section: a section with 20 lines has 20 items. Do not shorten, merge or drop content.',
  `- category_ids: the one category that fits the person best, as a one-item list: ${categories.map((c) => `${c.id} ${c.title}`).join('; ')}.`,
  '- employment_types and salary: only if the CV states what the person is looking for.',
  '- Leave out photos, date of birth, age, gender, marital status, nationality, religion, health and ID numbers, even if the CV has them.',
].join('\n');

/** Field list for the prompt when the schema isn't enforced (guided decoding is much slower). */
const SHAPE =
  'JSON shape: {"name":"","phone":"","title":"","summary":"","city":"","country":"","category_ids":[1],' +
  '"employment_types":["FULL_TIME|PART_TIME|CONTRACTOR|TEMPORARY|INTERN"],"salary":{"amount":null,"currency":"","period":"HOUR|MONTH|YEAR or empty"},' +
  '"skills":[""],"languages":[{"language":"","level":""}],' +
  '"experience":[{"title":"","company":"","start":"YYYY-MM","end":"YYYY-MM or empty","current":false,"description":""}],' +
  '"education":[{"degree":"","field":"","school":"","year":"YYYY"}],"sections":[{"title":"","items":[""]}]}';

/**
 * File → plain text, without Workers AI: a PDF by its layout (layoutText), a DOCX from its XML. A PDF whose layout can't be read
 * falls back to pdf.js's plain text. `via` says which one produced the text.
 */
export async function cvFileToText(file: File): Promise<{ text: string; ms: number; via: 'layout' | 'pdf' | 'docx' }> {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  if (!CV_MIME_TYPES[ext]) throw new CvError('unsupported', `unsupported file type .${ext}`);
  if (file.size > MAX_UPLOAD_BYTES) throw new CvError('too_large', `file is ${file.size} bytes`);

  const started = Date.now();
  let text: string;
  let via: 'layout' | 'pdf' | 'docx' = ext === 'docx' ? 'docx' : 'layout';
  if (ext === 'docx') text = await docxText(file);
  else {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // pdf.js may take over the buffer it is given: each reader gets its own copy.
    text = await layoutText(bytes.slice());
    if (!readableText(text)) {
      const direct = await pdfText(bytes.slice());
      if (readableText(direct) || direct.length > text.length) {
        text = direct;
        via = 'pdf';
      }
    }
  }
  if (!readableText(text)) throw new CvError(ext === 'pdf' ? 'no_text' : 'convert_failed', `only ${text.length} characters of readable text`);
  console.info(`cv text via ${via}: ${text.length} characters`);
  return { text: text.slice(0, MAX_INPUT_CHARS), ms: Date.now() - started, via };
}

/**
 * Enough text, and text rather than noise: a broken font mapping gives long
 * output made of replacement characters or symbols, which would pass a length check.
 */
export function readableText(text: string): boolean {
  if (text.length < MIN_TEXT_CHARS) return false;
  const visible = text.replace(/\s/g, '');
  if (visible.length === 0) return false;
  const letters = (visible.match(/[\p{L}\p{N}]/gu) ?? []).length;
  // eslint-disable-next-line no-control-regex
  const broken = (visible.match(/[\uFFFD\u0000-\u0008]/g) ?? []).length;
  return letters / visible.length >= 0.5 && broken / visible.length < 0.02;
}

/** The text layer of a PDF in pdf.js's own order; the fallback when layoutText reads nothing. '' when it can't be read (scans, damaged files). */
async function pdfText(bytes: Uint8Array): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: true });
    return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch (err) {
    console.warn('pdf text layer failed', err instanceof Error ? err.message : err);
    return '';
  }
}

interface Piece { s: string; x: number; y: number; w: number; h: number }
const DATE_LIKE = /(19|20)\d{2}|present|actual|presente|σήμερα|today|current|now/i;

/**
 * A PDF's text by its layout (the CV test, 2026-12-17). pdf.js's own text follows the PDF's drawing order, which on two-column CVs
 * puts a dates column or a sidebar in a block of its own, away from the jobs. Per page:
 *   - a column split is a vertical strip with no text between 15% and 85% of the width, with wide text on both sides: each column
 *     is then read on its own, the wider (main) one first. A narrow column made mostly of dates is no column: it stays on its lines;
 *   - pieces on the same baseline form one line, left to right; a wide gap between them becomes " | ".
 * '' when the PDF can't be read.
 */
export async function layoutText(bytes: Uint8Array): Promise<string> {
  try {
    const { getDocumentProxy } = await import('unpdf');
    const doc = await getDocumentProxy(bytes);
    const out: string[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const width = page.view[2] - page.view[0];
      const items: Piece[] = (await page.getTextContent()).items
        .map((it) => it as { str?: string; transform?: number[]; width?: number })
        .filter((it) => it.str && it.str.trim() && it.transform)
        .map((it) => ({ s: it.str!, x: it.transform![4], y: it.transform![5], w: it.width ?? 0, h: Math.abs(it.transform![3]) || 10 }));
      if (items.length) for (const col of columnsOf(items, width)) out.push(linesOf(col).join('\n'));
    }
    return out.join('\n\n').trim();
  } catch (err) {
    console.warn('pdf layout failed', err instanceof Error ? err.message : err);
    return '';
  }
}

function columnsOf(items: Piece[], width: number): Piece[][] {
  const strip = 4, n = Math.ceil(width / strip), cover = new Array<number>(n).fill(0);
  for (const it of items) for (let k = Math.max(0, Math.floor(it.x / strip)); k <= Math.min(n - 1, Math.floor((it.x + it.w) / strip)); k++) cover[k]++;
  let best: { run: number; at: number } | null = null;
  for (let k = Math.floor(n * 0.15), run = 0; k < Math.floor(n * 0.85); k++) {
    run = cover[k] === 0 ? run + 1 : 0;
    if (run >= 3 && (!best || run > best.run)) best = { run, at: (k - run / 2 + 0.5) * strip };
  }
  if (!best) return [items];
  const at = best.at;
  const left = items.filter((it) => it.x + it.w / 2 < at), right = items.filter((it) => it.x + it.w / 2 >= at);
  const chars = (a: Piece[]) => a.reduce((s, it) => s + it.s.length, 0);
  // A dates column: mostly short pieces that are dates ("2019 - 2021", "Present"); job lines that merely contain a year don't count.
  const datesOnly = (a: Piece[]) => chars(a.filter((it) => it.s.trim().length <= 25 && DATE_LIKE.test(it.s))) / Math.max(1, chars(a)) > 0.5;
  if (chars(left) <= 80 || chars(right) <= 80 || datesOnly(left) || datesOnly(right)) return [items];
  const span = (a: Piece[]) => Math.max(...a.map((it) => it.x + it.w)) - Math.min(...a.map((it) => it.x));
  return span(left) >= span(right) ? [left, right] : [right, left];
}

function linesOf(col: Piece[]): string[] {
  const hs = col.map((it) => it.h).sort((a, b) => a - b);
  const tol = (hs[Math.floor(hs.length / 2)] || 10) * 0.5;
  const rows: { y: number; items: Piece[] }[] = [];
  for (const it of [...col].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= tol);
    if (row) row.items.push(it);
    else rows.push({ y: it.y, items: [it] });
  }
  return rows.sort((a, b) => b.y - a.y).map((r) => {
    const its = r.items.sort((a, b) => a.x - b.x);
    let line = '';
    its.forEach((it, i) => {
      if (i > 0) {
        const prev = its[i - 1], gap = it.x - (prev.x + prev.w), cw = prev.w / Math.max(1, prev.s.length);
        line += gap > cw * 3 ? ' | ' : gap > cw * 0.25 && !/\s$/.test(line) && !/^\s/.test(it.s) ? ' ' : '';
      }
      line += it.s;
    });
    return line.replace(/\s+/g, ' ').trim();
  }).filter(Boolean);
}

/** DOCX is a zip; the text is in word/document.xml. Read it with the platform's inflate. */
async function docxText(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer);
  // Find the central directory via the end-of-central-directory record.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return '';
  let p = view.getUint32(eocd + 16, true);
  const entries = view.getUint16(eocd + 10, true);
  for (let n = 0; n < entries; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) return '';
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    if (name === 'word/document.xml') {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = buf.subarray(start, start + size);
      const xml = method === 0
        ? new TextDecoder().decode(data)
        : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      return xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:(br|cr)\s*\/>/g, '\n')
        .replace(/<w:tab\s*\/>/g, '\t')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return '';
}

export interface ParseUsage {
  ms: number;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Who answered: 'hetzner' (Qwen4) or 'cloudflare' (Workers AI's Mistral Small), and the model id, for llm_calls. */
  provider: 'hetzner' | 'cloudflare';
  model: string;
}

export interface ParseOptions {
  /** Workers AI's schema-enforced decoding (ops/cv-eval.mjs only; much slower). Uses Mistral, never Hetzner. */
  guided?: boolean;
  /** The board's HETZNER_INFERENCE_TOKEN: Qwen4 on Hetzner first. Without it, Workers AI's Mistral Small as before. */
  hetznerToken?: string;
}

/**
 * CV text → fields: Hetzner's Qwen4 when a token is given, else (or when Hetzner fails, times out, or answers with nothing usable)
 * Workers AI's Mistral Small. Throws CvError('truncated' | 'parse_failed') when the answer that counts is unusable.
 */
export async function parseCvText(ai: Ai, text: string, categories: CvCategory[], opts: ParseOptions = {}): Promise<{ cv: ParsedCv; usage: ParseUsage }> {
  const ids = new Set(categories.map((c) => c.id));
  if (opts.hetznerToken && !opts.guided) {
    try {
      return await fromAnswer(await askHetzner(opts.hetznerToken, text, categories), text, ids);
    } catch (err) {
      console.warn('cv parse on Hetzner failed, falling back to Workers AI:', err instanceof Error ? err.message : err);
    }
  }
  return fromAnswer(await askWorkersAi(ai, text, categories, Boolean(opts.guided)), text, ids);
}

interface Answer { response: unknown; usage: ParseUsage }

async function askHetzner(token: string, text: string, categories: CvCategory[]): Promise<Answer> {
  const started = Date.now();
  const res = await fetch(HETZNER_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: HETZNER_MODEL,
      messages: [{ role: 'system', content: `${systemPrompt(categories)}\n${SHAPE}` }, { role: 'user', content: text }],
      max_tokens: MAX_OUTPUT_TOKENS,
      temperature: 0,
      reasoning_effort: 'none',
    }),
    signal: AbortSignal.timeout(HETZNER_TIMEOUT_MS),
  });
  // 429 when the token's monthly cap or the rate limit is reached: the caller falls back to Workers AI.
  if (!res.ok) throw new Error(`Hetzner HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
  const j = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  return {
    response: j.choices?.[0]?.message?.content ?? '',
    usage: { ms: Date.now() - started, inputTokens: j.usage?.prompt_tokens ?? null, outputTokens: j.usage?.completion_tokens ?? null, provider: 'hetzner', model: HETZNER_MODEL },
  };
}

async function askWorkersAi(ai: Ai, text: string, categories: CvCategory[], guided: boolean): Promise<Answer> {
  const started = Date.now();
  const out = (await ai.run(CV_MODEL, {
    messages: [
      { role: 'system', content: guided ? systemPrompt(categories) : `${systemPrompt(categories)}\n${SHAPE}` },
      { role: 'user', content: text },
    ],
    ...(guided ? { guided_json: schemaFor(Math.max(1, ...categories.map((c) => c.id))) } : {}),
    max_tokens: MAX_OUTPUT_TOKENS,
    temperature: 0,
  })) as { response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  return {
    response: out.response,
    usage: { ms: Date.now() - started, inputTokens: out.usage?.prompt_tokens ?? null, outputTokens: out.usage?.completion_tokens ?? null, provider: 'cloudflare', model: CV_MODEL },
  };
}

/** The model's answer → checked fields. Throws CvError when it holds nothing usable. */
function fromAnswer(answer: Answer, text: string, categoryIds: Set<number>): { cv: ParsedCv; usage: ParseUsage } {
  const { usage } = answer;
  const parsed = decodeModelJson(answer.response);
  if (!parsed) {
    const truncated = (usage.outputTokens ?? 0) >= MAX_OUTPUT_TOKENS - 8;
    throw new CvError(truncated ? 'truncated' : 'parse_failed', truncated ? `output stopped at the ${MAX_OUTPUT_TOKENS}-token budget` : 'no usable JSON in the answer');
  }
  const cv = ground(normalize(parsed, categoryIds), text);
  if (!cv.name && cv.experience.length === 0 && cv.education.length === 0 && cv.sections.length === 0) {
    throw new CvError('parse_failed', 'nothing in the answer appears in the CV text');
  }
  return { cv, usage };
}

/**
 * Keeps only what the CV text actually contains: the model must copy, not
 * invent. A field counts as present when most of its words appear in the text
 * (accents and case ignored). Dates and categories are not checked here.
 */
function ground(cv: ParsedCv, text: string): ParsedCv {
  const fold = (v: string) => v.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l');
  const words = new Set(fold(text).split(/[^\p{L}\p{N}+#.]+/u).filter(Boolean));
  const present = (v: string) => {
    const w = fold(v).split(/[^\p{L}\p{N}+#.]+/u).filter((x) => x.length > 1);
    return w.length > 0 && w.filter((x) => words.has(x) || words.has(x.replace(/\.$/, ''))).length / w.length >= 0.6;
  };
  const digitsIn = (v: string) => v.replace(/\D/g, '').length >= 6 && text.replace(/\D/g, '').includes(v.replace(/\D/g, '').slice(-6));
  return {
    ...cv,
    name: present(cv.name) ? cv.name : '',
    phone: digitsIn(cv.phone) ? cv.phone : '',
    title: present(cv.title) ? cv.title : '',
    city: present(cv.city) ? cv.city : '',
    skills: cv.skills.filter(present),
    experience: cv.experience.filter((e) => present(e.company) || present(e.title)),
    education: cv.education.filter((e) => present(e.school) || present(e.degree)),
    sections: cv.sections.map((x) => ({ ...x, items: x.items.filter(present) })).filter((x) => x.items.length > 0),
  };
}

/**
 * The model's answer arrives as a JSON string, sometimes fenced, or already decoded. A string that doesn't parse is repaired once
 * (repairJson): Qwen once wrote a quoted phrase inside a value without escaping it.
 */
export function decodeModelJson(response: unknown): Record<string, unknown> | null {
  if (response && typeof response === 'object') return response as Record<string, unknown>;
  if (typeof response !== 'string') return null;
  let t = response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').replace(/\\_/g, '_');
  const m = /\{[\s\S]*\}/.exec(t);
  if (m) t = m[0];
  for (const candidate of [t, repairJson(t)]) {
    try {
      const v = JSON.parse(candidate);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      // try the repaired text next
    }
  }
  return null;
}

/**
 * Escapes what models get wrong inside string values: a double quote that doesn't end the value becomes \" (it ends the value
 * when } ] or : follows, or a comma and then another value; a quoted phrase in the text, `"…", and more`, stays text), and raw
 * line breaks and tabs become \n and \t. Text outside strings is left alone; a valid answer comes out unchanged.
 */
export function repairJson(s: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inStr) {
      if (c === '"') inStr = true;
      out += c;
      continue;
    }
    if (c === '\\') {
      out += c + (s[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      let ends = j >= s.length || '}]:'.includes(s[j]);
      if (!ends && s[j] === ',') {
        let k = j + 1;
        while (k < s.length && /\s/.test(s[k])) k++;
        ends = k >= s.length || /["{[\]}\d-]|true|false|null/.test(s.slice(k, k + 5));
      }
      if (ends) inStr = false;
      out += ends ? c : '\\"';
      continue;
    }
    out += c === '\n' ? '\\n' : c === '\r' ? '' : c === '\t' ? '\\t' : c;
  }
  return out;
}

const s = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().replace(/^(n\/?a|none|-)$/i, '').slice(0, max) : '');
const list = (v: unknown) => (Array.isArray(v) ? v : []);
const month = (v: unknown) => {
  const m = /^(\d{4})(?:-(\d{1,2}))?/.exec(s(v, 20));
  return m ? (m[2] ? `${m[1]}-${m[2].padStart(2, '0')}` : m[1]) : '';
};

function normalize(raw: Record<string, unknown>, categoryIds: Set<number>): ParsedCv {
  const salary = (raw.salary ?? {}) as Record<string, unknown>;
  const amount = typeof salary.amount === 'number' && salary.amount > 0 ? salary.amount : null;
  return {
    name: s(raw.name, 120),
    phone: s(raw.phone, 40),
    title: s(raw.title, 120),
    summary: s(raw.summary, 1200),
    city: s(raw.city, 80),
    country: s(raw.country, 80),
    category_ids: [...new Set(list(raw.category_ids).map(Number).filter((n) => Number.isInteger(n) && categoryIds.has(n)))].slice(0, 3),
    employment_types: [...new Set(list(raw.employment_types).filter((t): t is EmploymentType =>
      ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN'].includes(t as string)))],
    salary: { amount, currency: amount ? s(salary.currency, 8).toUpperCase() : '', period: amount ? s(salary.period, 8).toUpperCase() : '' },
    skills: [...new Set(list(raw.skills).map((x) => s(x, 60)).filter(Boolean))].slice(0, 40),
    languages: list(raw.languages).map((l) => ({ language: s((l as Record<string, unknown>)?.language, 40), level: s((l as Record<string, unknown>)?.level, 40) }))
      .filter((l) => l.language).slice(0, 10),
    experience: list(raw.experience).map((e) => {
      const x = (e ?? {}) as Record<string, unknown>;
      const current = x.current === true;
      return { title: s(x.title, 120), company: s(x.company, 120), start: month(x.start), end: current ? '' : month(x.end), current, description: s(x.description, 2000) };
    }).filter((e) => e.title || e.company).slice(0, 30),
    education: list(raw.education).map((e) => {
      const x = (e ?? {}) as Record<string, unknown>;
      return { degree: s(x.degree, 160), field: s(x.field, 160), school: s(x.school, 160), year: month(x.year).slice(0, 4) };
    }).filter((e) => e.degree || e.school).slice(0, 15),
    sections: list(raw.sections).map((x) => {
      const section = (x ?? {}) as Record<string, unknown>;
      return { title: s(section.title, 120), items: list(section.items).map((i) => s(i, 600)).filter(Boolean).slice(0, 60) };
    }).filter((x) => x.items.length > 0).slice(0, 15),
  };
}
