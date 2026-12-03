/** The "fill the form from your CV" box on the new-resume form: upload, poll, fill the fields. */
const box = document.querySelector<HTMLElement>("[data-cv-upload]");
if (box) {
  const file = box.querySelector<HTMLInputElement>("[data-cv-file]")!;
  const start = box.querySelector<HTMLButtonElement>("[data-cv-start]")!;
  const status = box.querySelector<HTMLElement>("[data-cv-status]")!;
  const messages: Record<string, string> = {
    unsupported: "Please upload a PDF or Word (.docx) file.",
    too_large: "The file is larger than 5 MB.",
    no_text: "We could not read any text in this file. A scanned PDF or a photo cannot be read; try a Word or text-based PDF file.",
    convert_failed: "We could not read this file. Try saving it again as PDF or Word.",
    parse_failed: "We could not find a CV in this file.",
    truncated: "This CV is too long for us to read in full.",
    rate: "You have used today's CV readings. Please fill the form by hand or try again tomorrow.",
    login: "Please sign in again.",
    failed: "Something went wrong. Please try again, or fill the form by hand.",
  };
  const field = (id: string) => document.getElementById(id) as unknown as { value: string; dispatchEvent(e: Event): boolean } | null;
  const set = (id: string, value: string | number | null | undefined) => {
    const el = field(id);
    if (el && value !== null && value !== undefined && value !== "") {
      el.value = String(value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };

  start.addEventListener("click", async () => {
    const chosen = file.files?.[0];
    if (!chosen) {
      status.textContent = "Choose a file first.";
      return;
    }
    start.disabled = true;
    status.textContent = "Uploading…";
    try {
      const body = new FormData();
      body.append("file", chosen);
      const up = await fetch("/api/cv", { method: "POST", body, credentials: "same-origin" });
      const upJson = (await up.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!up.ok || !upJson.token) {
        status.textContent = messages[upJson.error ?? "failed"] ?? messages.failed!;
        return;
      }
      const began = Date.now();
      for (;;) {
        status.textContent = `Reading your CV… ${Math.round((Date.now() - began) / 1000)} s`;
        await new Promise((r) => setTimeout(r, 2000));
        const res = await fetch(`/api/cv/${upJson.token}`, { credentials: "same-origin" });
        const out = (await res.json().catch(() => ({}))) as { status?: string; error?: string; resume?: Record<string, string | number | null> };
        if (out.status === "done" && out.resume) {
          const r = out.resume;
          set("position", r.position);
          set("category_id", r.categoryId);
          set("contract_code", r.contractCode);
          set("salary_min", r.salaryMin);
          set("salary_period", r.salaryPeriod);
          set("skills", r.skills);
          field("description")?.dispatchEvent(new CustomEvent("rte-load", { detail: String(r.description ?? "") }));
          status.textContent = "Done: please check the form below before saving.";
          return;
        }
        if (out.status === "failed") {
          status.textContent = messages[out.error ?? "failed"] ?? messages.failed!;
          return;
        }
        if (out.status === "gone" || Date.now() - began > 150_000) {
          status.textContent = messages.failed!;
          return;
        }
      }
    } catch {
      status.textContent = messages.failed!;
    } finally {
      start.disabled = false;
    }
  });
}
