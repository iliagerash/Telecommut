/** A parsed CV → the fields of a new resume, for the candidate to review before saving. Pure, so tests can load it. */
import type { ParsedCv } from "./parse";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const paragraphs = (text: string) =>
  text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");

export interface ResumeFields {
  position: string;
  categoryId: number | null;
  /** A contract code of the board (full_time, part_time, contractor, intern …) when the CV states what the person looks for. */
  contractCode: string | null;
  salaryMin: number | null;
  salaryPeriod: "hour" | "month" | "year" | null;
  skills: string;
  /** HTML for the editor. */
  description: string;
}

const CONTRACT_BY_TYPE: Record<string, string> = { FULL_TIME: "full_time", PART_TIME: "part_time", CONTRACTOR: "contractor", INTERN: "intern", TEMPORARY: "temporary" };

/**
 * The text is HTML: the summary, then a heading per section (experience with the job title in bold and the period in
 * italics, education, languages, and every other section of the CV as the model found it), lists where the CV has lists.
 */
export function resumeFromCv(cv: ParsedCv, validCategoryIds: number[], contractCodes: string[]): ResumeFields {
  const parts: string[] = [];
  const heading = (title: string) => parts.push(`<h3>${escapeHtml(title)}</h3>`);
  const list = (items: string[]) => parts.push(`<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`);
  if (cv.summary) parts.push(paragraphs(cv.summary));
  if (cv.experience.length) {
    heading("Experience");
    for (const e of cv.experience) {
      const when = e.start ? `${e.start}–${e.current ? "" : e.end}` : "";
      const title = [e.title, e.company].filter(Boolean);
      parts.push(`<p><strong>${escapeHtml(title[0] ?? "")}</strong>${title[1] ? ` · ${escapeHtml(title[1])}` : ""}${when ? ` <em>(${escapeHtml(when)})</em>` : ""}</p>`);
      if (e.description) parts.push(paragraphs(e.description));
    }
  }
  if (cv.education.length) {
    heading("Education");
    list(cv.education.map((e) => [e.degree, e.field, e.school, e.year].filter(Boolean).join(", ")));
  }
  if (cv.languages.length) {
    heading("Languages");
    list(cv.languages.map((l) => [l.language, l.level].filter(Boolean).join(" – ")));
  }
  for (const section of cv.sections ?? []) {
    if (section.title) heading(section.title);
    list(section.items);
  }
  const contract = cv.employment_types.map((t) => CONTRACT_BY_TYPE[t]).find((c) => c && contractCodes.includes(c)) ?? null;
  const period = cv.salary.period.toLowerCase();
  return {
    position: cv.title,
    categoryId: cv.category_ids.find((c) => validCategoryIds.includes(c)) ?? null,
    contractCode: contract,
    salaryMin: cv.salary.amount ?? null,
    salaryPeriod: cv.salary.amount && (period === "hour" || period === "month" || period === "year") ? period : null,
    skills: cv.skills.slice(0, 25).join(", ").slice(0, 255),
    description: parts.join("\n"),
  };
}
