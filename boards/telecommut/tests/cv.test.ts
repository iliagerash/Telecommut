import { describe, expect, it } from "vitest";

import { CV_MODEL, CvError, cvFileToText, decodeModelJson, HETZNER_MODEL, parseCvText, readableText, repairJson } from "../src/lib/cv/parse";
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

const fakeAi = (answer: unknown) =>
  ({
    run: async () => ({ response: typeof answer === "string" ? answer : JSON.stringify(answer), usage: { prompt_tokens: 10, completion_tokens: 20 } }),
  }) as unknown as Ai;

const categories = [{ id: 1, title: "Software Development" }, { id: 9, title: "Finance" }];

describe("CV text", () => {
  it("wants enough text that is text", () => {
    expect(readableText("")).toBe(false);
    expect(readableText("�".repeat(200))).toBe(false);
    expect(readableText(CV)).toBe(true);
  });

  it("refuses other file types and files without text", async () => {
    await expect(cvFileToText(new File(["x"], "cv.exe"))).rejects.toMatchObject({ code: "unsupported" });
    await expect(cvFileToText(new File(["x"], "cv.pdf"))).rejects.toBeInstanceOf(CvError);
  });

  it("repairs a quote inside a value and leaves a valid answer alone", () => {
    expect(decodeModelJson('{"summary":"Known as "the fixer", reliable","title":"Engineer"}')?.summary).toBe('Known as "the fixer", reliable');
    expect(decodeModelJson("```json\n{\"title\":\"Engineer\"}\n```")?.title).toBe("Engineer");
    const valid = '{"a":"x \\"y\\" z","b":[1,2]}';
    expect(repairJson(valid)).toBe(valid);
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

describe("CV parse providers", () => {
  const answer = {
    name: "Jane Example", phone: "", title: "Accountant", summary: "", city: "", country: "", category_ids: [9],
    employment_types: [], salary: { amount: null, currency: "", period: "" }, skills: ["Excel"], languages: [],
    experience: [{ title: "Senior accountant", company: "Example Ltd", start: "2019", end: "", current: true, description: "" }], education: [], sections: [],
  };
  const withFetch = async <T>(reply: (url: string, init: RequestInit) => Response, fn: () => Promise<T>): Promise<T> => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => reply(String(url), init)) as typeof fetch;
    try { return await fn(); } finally { globalThis.fetch = real; }
  };

  it("asks Qwen4 on Hetzner first when the board has a token", async () => {
    let body: Record<string, unknown> = {};
    const { usage } = await withFetch((_url, init) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 100, completion_tokens: 80 } }));
    }, () => parseCvText(fakeAi("Workers AI must not answer"), CV, categories, { hetznerToken: "tok" }));
    expect(body.model).toBe(HETZNER_MODEL);
    expect(usage.provider).toBe("hetzner");
  });

  it("falls back to Workers AI when Hetzner fails", async () => {
    const { usage, cv } = await withFetch(() => new Response("cap reached", { status: 429 }), () => parseCvText(fakeAi(answer), CV, categories, { hetznerToken: "tok" }));
    expect(usage.provider).toBe("cloudflare");
    expect(usage.model).toBe(CV_MODEL);
    expect(cv.title).toBe("Accountant");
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
