/**
 * CV file → text → structured profile fields, with Workers AI .
 * The file is never stored; callers pass it in and get fields back for the
 * candidate to review.
 *
 * Model and budgets follow what mycarriera.gr measured on real CVs: Mistral
 * Small 3.1 24B, 8192 output tokens (2048 truncated most parses), input
 * capped at 40,000 characters as a backstop.
 */

export const CV_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';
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

export interface CvCategory {
  id: number;
  title: string;
}

export class CvError extends Error {
  readonly code: 'unsupported' | 'too_large' | 'no_text' | 'convert_failed' | 'parse_failed' | 'truncated' | 'rate';
  // No parameter property: the node tests load this file with type stripping only.
  constructor(code: CvError['code'], message: string) {
    super(message);
    this.code = code;
  }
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
    category_ids: { type: 'array', items: { type: 'integer', minimum: 1, maximum: maxCategory }, maxItems: 3 },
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

const systemPrompt = (categories: CvCategory[]) => [
  'You read a CV (resume) and return its content as JSON matching the given schema. Return only the JSON object.',
  'Rules:',
  '- Copy text in the language of the CV; do not translate.',
  '- Use "" for anything the CV does not say, and [] for empty lists. Never invent facts and never write "N/A".',
  '- title: the job the person is looking for, or their latest job title.',
  '- summary: the profile/summary paragraph if there is one, at most 600 characters.',
  '- experience: one entry per distinct job, newest first. start/end as YYYY-MM (or YYYY if only the year is known); end "" and current true for a job still held. Industry labels are not jobs.',
  '- education: one entry per degree or course; year = year finished.',
  '- languages: level in the CV\'s own words (e.g. "native", "C1", "flytande").',
  '- sections: every other section of the CV that is none of summary, experience, education, skills or languages (for example accomplishments, certifications, projects, awards, volunteering, publications, interests, references). One entry per section or sub-section, with its title as written; items: one per bullet or line, each complete (with its place and dates). Do not drop content.',
  `- category_ids: up to 3 of these categories that fit the person best: ${categories.map((c) => `${c.id} ${c.title}`).join('; ')}.`,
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
 * File → plain text. `toMarkdown` first (it keeps headings, lists and reading
 * order); when it returns too little or unreadable text, the file's own text
 * layer is read: a DOCX from its XML, a PDF with pdf.js. toMarkdown comes back
 * empty on some PDFs (Apache FOP, LinkedIn exports: a subset CID font), the
 * same case Workus handles with a PHP reader. `via` says which one produced the text.
 */
export async function cvFileToText(ai: Ai, file: File): Promise<{ text: string; ms: number; via: 'tomarkdown' | 'docx' | 'pdf' }> {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  if (!CV_MIME_TYPES[ext]) throw new CvError('unsupported', `unsupported file type .${ext}`);
  if (file.size > MAX_UPLOAD_BYTES) throw new CvError('too_large', `file is ${file.size} bytes`);

  const started = Date.now();
  let text = '';
  try {
    const [res] = await ai.toMarkdown([{ name: `cv.${ext}`, blob: new Blob([await file.arrayBuffer()], { type: CV_MIME_TYPES[ext] }) }]);
    if (res && res.format !== 'error') text = cleanMarkdown(res.data);
    else console.warn('toMarkdown returned no text', res?.format);
  } catch (err) {
    console.warn('toMarkdown failed', err instanceof Error ? err.message : err);
  }
  let via: 'tomarkdown' | 'docx' | 'pdf' = 'tomarkdown';
  if (!readableText(text)) {
    const direct = ext === 'docx' ? await docxText(file) : await pdfText(file);
    // Keep the fallback only if it is better: a short but readable converter result still beats nothing.
    if (readableText(direct) || direct.length > text.length) {
      text = direct;
      via = ext === 'docx' ? 'docx' : 'pdf';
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

/** The text layer of a PDF, read with pdf.js (unpdf); loaded only when toMarkdown fell short. '' when it can't be read (scans, damaged files). */
async function pdfText(file: File): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));
    const { text } = await extractText(pdf, { mergePages: true });
    return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch (err) {
    console.warn('pdf text layer failed', err instanceof Error ? err.message : err);
    return '';
  }
}

/**
 * toMarkdown prefixes every PDF with a "## Metadata" list (version, creator,
 * dates, title) and marks pages with "### Page N". Neither is CV text: left in,
 * an image-only PDF passes the length check and the model invents a CV from
 * the metadata alone.
 */
export function cleanMarkdown(md: string): string {
  return md
    .replace(/^#{1,6}\s*Metadata\s*\n(?:\s*-\s.*(?:\n|$))*/im, '')
    .replace(/^#+\s*cv\.(pdf|docx)\s*$/im, '')
    .replace(/^#{1,6}\s*Contents\s*$/im, '')
    .replace(/^#{0,6}\s*Page \d+(\s+of\s+\d+)?\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
}

/** CV text → fields. Throws CvError('truncated' | 'parse_failed') on unusable output. */
export async function parseCvText(ai: Ai, text: string, categories: CvCategory[], opts: { guided?: boolean } = {}): Promise<{ cv: ParsedCv; usage: ParseUsage }> {
  const started = Date.now();
  const out = (await ai.run(CV_MODEL, {
    messages: [
      { role: 'system', content: opts.guided ? systemPrompt(categories) : `${systemPrompt(categories)}\n${SHAPE}` },
      { role: 'user', content: text },
    ],
    ...(opts.guided ? { guided_json: schemaFor(Math.max(1, ...categories.map((c) => c.id))) } : {}),
    max_tokens: MAX_OUTPUT_TOKENS,
    temperature: 0,
  })) as { response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  const usage: ParseUsage = {
    ms: Date.now() - started,
    inputTokens: out.usage?.prompt_tokens ?? null,
    outputTokens: out.usage?.completion_tokens ?? null,
  };

  const parsed = decodeModelJson(out.response);
  if (!parsed) {
    const truncated = (usage.outputTokens ?? 0) >= MAX_OUTPUT_TOKENS - 8;
    throw new CvError(truncated ? 'truncated' : 'parse_failed', truncated ? `output stopped at the ${MAX_OUTPUT_TOKENS}-token budget` : 'no usable JSON in the answer');
  }
  const cv = ground(normalize(parsed, new Set(categories.map((c) => c.id))), text);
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

/** The model's answer arrives as a JSON string, sometimes fenced, or already decoded. */
function decodeModelJson(response: unknown): Record<string, unknown> | null {
  if (response && typeof response === 'object') return response as Record<string, unknown>;
  if (typeof response !== 'string') return null;
  let t = response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').replace(/\\_/g, '_');
  const m = /\{[\s\S]*\}/.exec(t);
  if (m) t = m[0];
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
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
