/**
 * Cleans description HTML (jobs, resumes, imported jobs) with an allowlist: known tags only, no attributes,
 * links only as `<a href rel>` to http(s) or mailto addresses. Everything unknown is unwrapped (tag gone, text kept);
 * scripts, styles, frames and images are dropped. Workers have HTMLRewriter, so no DOM library is needed.
 */
const KEEP = new Set(["p", "br", "ul", "ol", "li", "strong", "em", "h2", "h3", "h4", "blockquote", "table", "thead", "tbody", "tr", "th", "td"]);
/** Renamed, then kept. Headings are renamed by `headingTag`. */
const RENAME: Record<string, string> = { b: "strong", i: "em", div: "p", section: "p", article: "p", dl: "ul", dt: "li", dd: "li" };
const DROP = new Set([
  "script", "style", "iframe", "object", "embed", "form", "input", "button", "select", "textarea", "svg", "math",
  "noscript", "template", "img", "picture", "video", "audio", "canvas", "link", "meta", "head", "title", "base",
]);
const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s"'<>]+$/i;

interface RewriterElement {
  tagName: string;
  readonly attributes: Iterable<[string, string]>;
  remove(): void;
  removeAndKeepContent(): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/**
 * Headings in a description: `h2`, `h3` and `h4` are kept; `h1` belongs to the page. A text that uses `h1` is shifted
 * down a level, not flattened, so its title and sections stay apart: `h1` becomes `h2`, `h2` becomes `h3`, `h3` to `h6`
 * become `h4`. A text without an `h1` keeps its levels (`h5` and `h6` become `h4`).
 */
export const hasTopHeading = (html: string) => /<h1[\s>]/i.test(html);

/** The tag a heading is stored as (`shift`: the text has an `h1`); any other tag is returned as it is. */
export function headingTag(tag: string, shift: boolean): string {
  const match = /^h([1-6])$/.exec(tag);
  if (!match) return tag;
  const level = Math.min(4, Math.max(2, Number(match[1]) + (shift ? 1 : 0)));
  return `h${level}`;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Plain text (no tags at all) becomes paragraphs; HTML is cleaned. */
export async function sanitizeHtml(raw: string): Promise<string> {
  const text = raw.trim();
  if (!text) return "";
  if (!/<\/?[a-z][\s\S]*>/i.test(text)) {
    return text
      .split(/\n{2,}/)
      .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`)
      .join("");
  }

  const shift = hasTopHeading(text);
  const rewriter = new HTMLRewriter()
    .on("*", {
      element(element) {
        const el = element as unknown as RewriterElement;
        const tag = el.tagName.toLowerCase();
        if (DROP.has(tag)) {
          el.remove();
          return;
        }
        if (tag === "a") {
          const href = (el.getAttribute("href") ?? "").trim();
          for (const [name] of [...el.attributes]) el.removeAttribute(name);
          if (SAFE_HREF.test(href)) {
            el.setAttribute("href", href);
            el.setAttribute("rel", "nofollow noopener");
          } else el.removeAndKeepContent();
          return;
        }
        const target = RENAME[tag] ?? headingTag(tag, shift);
        if (!KEEP.has(target)) {
          el.removeAndKeepContent();
          return;
        }
        if (target !== tag) el.tagName = target;
        for (const [name] of [...el.attributes]) el.removeAttribute(name);
      },
    })
    .onDocument({
      comments(comment) {
        comment.remove();
      },
    });

  const html = await rewriter.transform(new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } })).text();
  return html
    .replace(/<p>(\s|&nbsp;|<br>)*<\/p>/gi, "")
    .replace(/(<br>\s*){3,}/gi, "<br><br>")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
