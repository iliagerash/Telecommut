import { describe, expect, it } from "vitest";

import { cleanMarkdown, CvError, cvFileToText, parseCvText, readableText } from "../src/lib/cv/parse";
import { resumeFromCv } from "../src/lib/cv/resume";

const CV = [
  "Jane Example",
  "Accountant at Example Ltd",
  "jane@example.com",
  "Experience",
  "Senior accountant, Example Ltd, 2019 - present. Month-end close, VAT returns and payroll for a team of twelve.",
  "Accountant, Sample Co, 2014 - 2019. Accounts payable and receivable, audit support.",
  "Education",
  "BSc Accounting, University of Example, 2010 - 2014",
  "Skills: Excel, SQL, Xero",
].join("\n");

const fakeAi = (answer: unknown, markdown = CV) =>
  ({
    toMarkdown: async () => [{ format: "markdown", data: markdown }],
    run: async () => ({ response: typeof answer === "string" ? answer : JSON.stringify(answer), usage: { prompt_tokens: 10, completion_tokens: 20 } }),
  }) as unknown as Ai;

const categories = [{ id: 1, title: "Software Development" }, { id: 9, title: "Finance" }];

describe("CV text", () => {
  it("wants enough text that is text", () => {
    expect(readableText("")).toBe(false);
    expect(readableText("�".repeat(200))).toBe(false);
    expect(readableText(CV)).toBe(true);
  });

  it("drops the converter's metadata and page markers", () => {
    const md = "## Metadata\n- PDFFormatVersion: 1.4\n- Creator: Word\n\n### Page 1\nJane Example\n### Page 2\nMore";
    expect(cleanMarkdown(md)).toMatch(/^Jane Example\s+More$/);
  });

  it("refuses other file types and files without text", async () => {
    await expect(cvFileToText(fakeAi({}), new File(["x"], "cv.exe"))).rejects.toMatchObject({ code: "unsupported" });
    await expect(cvFileToText(fakeAi({}, "tiny"), new File(["x"], "cv.pdf"))).rejects.toBeInstanceOf(CvError);
  });

  it("reads the text through toMarkdown", async () => {
    const out = await cvFileToText(fakeAi({}), new File(["%PDF"], "cv.pdf"));
    expect(out.via).toBe("tomarkdown");
    expect(out.text).toContain("Jane Example");
  });
});

describe("CV parse", () => {
  const answer = {
    name: "Jane Example", phone: "", title: "Accountant", summary: "", city: "", country: "", category_ids: [9, 99],
    employment_types: ["FULL_TIME"], salary: { amount: null, currency: "", period: "" }, skills: ["Excel", "SQL", "Invented Skill"],
    languages: [], experience: [{ title: "Senior accountant", company: "Example Ltd", start: "2019-01", end: "", current: true, description: "Month-end close" }],
    education: [{ degree: "BSc Accounting", field: "", school: "University of Example", year: "2014" }], sections: [],
  };

  it("keeps what the CV says, only the categories of the board, and drops invented items", async () => {
    const { cv } = await parseCvText(fakeAi(answer), CV, categories);
    expect(cv.category_ids).toEqual([9]);
    expect(cv.skills).toEqual(["Excel", "SQL"]);
    expect(cv.title).toBe("Accountant");
  });

  it("fails on an answer that is not in the CV", async () => {
    const empty = { ...answer, name: "Nobody Atall", experience: [{ ...answer.experience[0], title: "Zzz", company: "Qqq" }], education: [] };
    await expect(parseCvText(fakeAi(empty), CV, categories)).rejects.toMatchObject({ code: "parse_failed" });
    await expect(parseCvText(fakeAi("not json"), CV, categories)).rejects.toMatchObject({ code: "parse_failed" });
  });
});

describe("resume fields from a CV", () => {
  it("builds the form fields and the editor's HTML", async () => {
    const { cv } = await parseCvText(
      fakeAi({ name: "Jane Example", title: "Accountant", summary: "", city: "", country: "", phone: "", category_ids: [9], employment_types: ["CONTRACTOR", "FULL_TIME"],
        salary: { amount: 50, currency: "USD", period: "HOUR" }, skills: ["Excel"], languages: [{ language: "English", level: "native" }],
        experience: [{ title: "Senior accountant", company: "Example Ltd", start: "2019-01", end: "", current: true, description: "Month-end <close>" }], education: [], sections: [] }),
      CV, categories,
    );
    const fields = resumeFromCv(cv, [1, 9], ["full_time", "contractor"]);
    expect(fields).toMatchObject({ position: "Accountant", categoryId: 9, contractCode: "contractor", salaryMin: 50, salaryPeriod: "hour", skills: "Excel" });
    expect(fields.description).toContain("<h3>Experience</h3>");
    expect(fields.description).toContain("<strong>Senior accountant</strong>");
    expect(fields.description).toContain("Month-end &lt;close&gt;");
    expect(resumeFromCv(cv, [1], ["part_time"]).categoryId).toBeNull();
  });
});
