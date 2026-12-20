/**
 * Multi-file projects.
 *
 * A single HTML file is a demo. Some requests deserve real software: an app
 * that saves data, split into `index.html` + `app.js` + `styles.css` +
 * `tests.js`, built by the agent file by file and then verified.
 *
 * This module owns the file contract: how the builder emits files, how noisy
 * model output is parsed back into them, how they are bundled into one offline
 * document for preview/sharing/testing, and what static checks a project must
 * pass before it ships. Everything is pure so it can be unit-tested without the
 * gateway.
 */

import {
  auditArtifactHtml,
  checkScriptSyntax,
  type ArtifactIssue,
} from "./artifactAudit";
import { buildDataClient } from "./dataBridge";

export interface ProjectFile {
  /** e.g. "app.js" (leading "./" is stripped). */
  path: string;
  /** e.g. "javascript" — used for editor labelling and syntax checks. */
  language: string;
  content: string;
}

const MARKER_RE = /===\s*FILE:\s*([^\n]*?)\s*===/g;
const END_RE = /===\s*END\s*===/;
const SAFE_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,60}$/;

/** The exact output contract, pasted into the builder prompt. */
export const PROJECT_FORMAT = `Output the project as separate files using EXACTLY this format, one file per section:

=== FILE: index.html ===
\`\`\`html
<!DOCTYPE html>…complete document…
\`\`\`
=== FILE: app.js ===
\`\`\`js
…all behaviour…
\`\`\`
=== FILE: styles.css ===
\`\`\`css
…all styling…
\`\`\`
=== FILE: tests.js ===
\`\`\`js
…your own tests…
\`\`\`
=== END ===

RULES:
- index.html must be a COMPLETE document (<!DOCTYPE html> … </html>) whose markup carries every \`id\` your JavaScript needs. Link your own files: \`<link rel="stylesheet" href="styles.css">\` and \`<script src="app.js"></script>\`.
- Put ALL JavaScript in app.js and ALL CSS in styles.css. No inline <script> or <style> in index.html except the Forje data client.
- Absolute local paths only: "app.js", "styles.css". No CDN, no frameworks, no build step, no imports.
- No file may be left with a placeholder or a comment saying what should go there.\n- You may add a functions.js file defining custom backend functions (see the builder prompt).`;

/** Short planning-step instructions for project builds. */
export const PROJECT_PLAN_NOTE =
  "This is a MULTI-FILE APP WITH A BACKEND. The plan must name the files (index.html, app.js, styles.css, tests.js), the collections persisted through the DB data client (with their fields), the screens/sections, and the user flows that must work end to end.";

function normalizePath(raw: string): string {
  return raw.replace(/^\.\//, "").replace(/^\/+/, "").trim();
}

/** Syntax-highlighting language for a file path. */
export function languageForPath(path: string): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "html":
    case "htm":
      return "html";
    case "css":
      return "css";
    case "js":
    case "mjs":
      return "javascript";
    case "json":
      return "json";
    case "md":
      return "markdown";
    default:
      return "text";
  }
}

/** Strip a wrapping fence when the whole body is one. */
function unbody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const match = trimmed.match(/^```[a-z]*\s*\n?([\s\S]*?)\n?```\s*$/i);
  return match?.[1]?.trimEnd() ?? trimmed;
}

/**
 * Parse the builder's multi-file output. Tolerates fences, prose between
 * sections, a missing trailing `=== END ===`, and repeated markers. Sections
 * with no path or no body are dropped rather than shipped half-empty.
 */
export function parseProjectFiles(raw: string): ProjectFile[] {
  if (!raw) return [];
  const marks: Array<{ path: string; start: number; end: number }> = [];
  MARKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MARKER_RE.exec(raw))) {
    marks.push({
      path: normalizePath(m[1] ?? ""),
      start: m.index,
      end: MARKER_RE.lastIndex,
    });
  }

  const files: ProjectFile[] = [];
  for (const [i, mark] of marks.entries()) {
    const from = mark.end;
    const to = i + 1 < marks.length ? marks[i + 1].start : raw.length;
    let body = raw.slice(from, to);
    const endMatch = body.match(END_RE);
    if (endMatch && endMatch.index !== undefined) body = body.slice(0, endMatch.index);
    const content = unbody(body);
    if (!SAFE_PATH_RE.test(mark.path) || !content.trim()) continue;
    files.push({
      path: mark.path,
      language: languageForPath(mark.path),
      content,
    });
  }
  return files;
}

/** The document a browser opens: index.html (or the only HTML file). */
export function entryFile(files: ProjectFile[]): ProjectFile | null {
  return (
    files.find((f) => /^index\.html?$/i.test(f.path)) ??
    files.find((f) => f.language === "html") ??
    null
  );
}

/** The agent's own test file, if it wrote one. */
export function testFile(files: ProjectFile[]): ProjectFile | null {
  return files.find((f) => /(^|\/)tests?\.js$/i.test(f.path)) ?? null;
}

/**
 * Bundle a project into one self-contained HTML document.
 *
 * This is what actually ships: the preview, the share link and the test run
 * all use the bundle, and it is why "multi-file source" and "single offline
 * file" are not in conflict. Referenced CSS/JS is inlined; a script the markup
 * forgot to reference is appended so the app still works.
 *
 * When `appKey` is given, Forje's own data client is injected ahead of the
 * app's first script. That is the promise the builder prompt makes ("the
 * backend is already deployed, call DB.*"), so it has to be kept here rather
 * than trusted to the model — a project that forgets the client would crash on
 * every load with `DB is not defined`.
 */
export function bundleProject(
  files: ProjectFile[],
  appKey?: string,
): string | null {
  const entry = entryFile(files);
  if (!entry) return null;
  const byPath = new Map(files.map((f) => [f.path.toLowerCase(), f]));
  const used = new Set<string>([entry.path.toLowerCase()]);

  let html = entry.content.replace(
    /<link\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi,
    (tag, href: string) => {
      const file = byPath.get(normalizePath(href).toLowerCase());
      if (!file) return tag;
      used.add(file.path.toLowerCase());
      return `<style>\n${file.content}\n</style>`;
    },
  );

  html = html.replace(
    /<script\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']([^>]*)><\/script>/gi,
    (tag, _before: string, src: string) => {
      const file = byPath.get(normalizePath(src).toLowerCase());
      if (!file) return tag;
      used.add(file.path.toLowerCase());
      return `<script>\n${file.content}\n</script>`;
    },
  );

  // A forgotten <script src> is the classic silent break: the file exists, the
  // page never runs it. Append it rather than shipping a dead app.
  const orphans = files.filter(
    (f) =>
      !used.has(f.path.toLowerCase()) &&
      // The agent's own test file is a development artifact: shipping it to the
      // user's browser would run the suite (and its `test()` calls, which have
      // no harness out there) on every page load.
      !testFile([f]) &&
      (f.language === "javascript" || f.language === "css"),
  );
  const scripts = orphans.filter((f) => f.language === "javascript");
  const styles = orphans.filter((f) => f.language === "css");
  const additions = [
    styles.map((f) => `<style>\n${f.content}\n</style>`).join("\n"),
    scripts.map((f) => `<script>\n${f.content}\n</script>`).join("\n"),
  ]
    .filter(Boolean)
    .join("\n");
  if (additions) {
    html = html.replace(/<\/body>/i, `${additions}\n</body>`) || html + additions;
  }

  if (appKey) {
    const client = `<script>\n${buildDataClient(appKey)}\n</script>\n`;
    const firstScript = html.search(/<script\b/i);
    html =
      firstScript >= 0
        ? html.slice(0, firstScript) + client + html.slice(firstScript)
        : html.replace(/<\/body>/i, (m) => `${client}${m}`) || html + client;
  }

  return html;
}

/** Paths referenced by the markup that the project never provides. */
export function missingReferences(files: ProjectFile[]): string[] {
  const entry = entryFile(files);
  if (!entry) return [];
  const known = new Set(files.map((f) => f.path.toLowerCase()));
  const refs: string[] = [];
  const re = /(?:href|src)\s*=\s*["']([^"':#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(entry.content))) {
    const ref = normalizePath(m[1] ?? "");
    if (!ref || ref.startsWith("data:") || /^https?:/i.test(ref)) continue;
    if (!known.has(ref.toLowerCase())) refs.push(ref);
  }
  return [...new Set(refs)];
}

/** Element ids the markup declares — used to catch JS pointing at nothing. */
function markupIds(html: string): Set<string> {
  const ids = new Set<string>();
  const re = /\bid\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) ids.add(m[1] ?? "");
  return ids;
}

/**
 * Static review of a project. JS/CSS/HTML are compiled for real, the bundle is
 * audited with the same rules as single-file artifacts, and the file wiring is
 * checked both ways (markup → files, JavaScript → element ids).
 */
export function projectIssues(files: ProjectFile[]): ArtifactIssue[] {
  const issues: ArtifactIssue[] = [];
  const add = (code: string, severity: ArtifactIssue["severity"], message: string): void => {
    issues.push({ code, severity, message });
  };

  if (!files.length) {
    add("no-files", "blocker", "No project files were produced.");
    return issues;
  }

  const seen = new Set<string>();
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (seen.has(key)) {
      add(
        "duplicate-file",
        "blocker",
        `The file "${file.path}" appears twice — every file must be emitted exactly once.`,
      );
    }
    seen.add(key);
  }

  const entry = entryFile(files);
  if (!entry) {
    add(
      "no-entry",
      "blocker",
      "There is no index.html — a project must ship a complete HTML document.",
    );
    return issues;
  }
  if (!/<\/html>\s*$/i.test(entry.content.trim())) {
    add(
      "truncated-entry",
      "blocker",
      "index.html ends before </html> — generation was cut off. Return the complete file.",
    );
  }

  for (const file of files) {
    if (file.language === "javascript") {
      const syntax = checkScriptSyntax(`<script>${file.content}</script>`);
      if (syntax) {
        add(
          "js-syntax-error",
          "blocker",
          `${file.path}: ${syntax.message.replace(/^Inline script #1 /, "")}`,
        );
      }
    }
    if (/^(?:TODO|FIXME)\b|your code here|\/\/\s*<your/i.test(file.content)) {
      add(
        "placeholder-code",
        "warning",
        `${file.path} still contains placeholder code or a TODO — implement it for real.`,
      );
    }
  }

  for (const ref of missingReferences(files)) {
    add(
      "missing-file",
      "blocker",
      `index.html references "${ref}" but no such file was emitted — either write the file or remove the reference.`,
    );
  }

  // JavaScript that reaches for an id the markup never defines.
  const ids = markupIds(entry.content);
  const js = files.filter((f) => f.language === "javascript").map((f) => f.content).join("\n");
  const wanted = new Set<string>();
  const idRe = /getElementById\(\s*["']([^"']+)["']\s*\)/g;
  let idMatch: RegExpExecArray | null;
  while ((idMatch = idRe.exec(js))) wanted.add(idMatch[1] ?? "");
  const ghost = [...wanted].filter((id) => id && !ids.has(id));
  if (ghost.length) {
    add(
      "ghost-element",
      "blocker",
      `The JavaScript looks up element id(s) ${ghost
        .slice(0, 5)
        .map((g) => `"${g}"`)
        .join(", ")} that index.html does not contain — add the markup or fix the lookup.`,
    );
  }

  if (!/DB\s*\.\s*(?:list|save)/.test(js)) {
    add(
      "no-backend",
      "warning",
      "This project never calls DB.list/DB.save, so nothing persists. Wire the data client into create, edit and delete.",
    );
  }

  // The bundle is the thing that ships, so it gets the same audit as any other
  // artifact: offline contract, closed document, JS that parses.
  const bundle = bundleProject(files);
  if (bundle) issues.push(...auditArtifactHtml(bundle));

  return issues;
}

/** True when any issue would ship a broken project. */
export function hasProjectBlockers(issues: ArtifactIssue[]): boolean {
  return issues.some((i) => i.severity === "blocker");
}

/** Format project issues for the repair prompt. */
export function formatProjectIssues(issues: ArtifactIssue[]): string[] {
  return issues.map((i) => `- [${i.severity}] ${i.message}`);
}

/**
 * Pull custom backend functions out of a `functions.js` file.
 *
 * Format (one per function):
 *   // @function <name> <query|mutation>
 *   async function <name>(ctx, args) { ...body... }
 *
 * Returns the function bodies, which Forje stores and runs on the backend.
 */
export function parseProjectFunctions(source: string): Array<{
  name: string;
  kind: string;
  code: string;
}> {
  const out: Array<{ name: string; kind: string; code: string }> = [];
  if (typeof source !== "string" || !source.trim()) return out;
  const re = /\/\/\s*@function\s+([A-Za-z_$][\w$]*)\s+(query|mutation)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const name = m[1]!;
    const kind = m[2]!;
    // Skip a function we already captured (duplicate marker).
    if (out.some((f) => f.name === name)) continue;
    const after = source.slice(m.index);
    const fnRe = new RegExp(
      "function\\s+" + name + "\\s*\\([^)]*\\)\\s*\\{",
    );
    const fnMatch = fnRe.exec(after);
    if (!fnMatch) continue;
    const bodyStart = fnMatch.index + fnMatch[0].length;
    // Walk to the matching close brace, ignoring braces inside strings,
    // template literals and comments so a body containing "}" does not
    // truncate early.
    let depth = 1;
    let i = bodyStart;
    let closed = false;
    while (i < after.length && depth > 0) {
      const ch = after[i];
      if (ch === '"' || ch === "'" || ch === "`") {
        const quote = ch;
        i++;
        while (i < after.length) {
          const c = after[i];
          if (c === "\\") {
            i += 2;
            continue;
          }
          if (c === quote) {
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (ch === "/" && after[i + 1] === "/") {
        const nl = after.indexOf("\n", i);
        i = nl === -1 ? after.length : nl;
        continue;
      }
      if (ch === "/" && after[i + 1] === "*") {
        const end = after.indexOf("*/", i + 2);
        i = end === -1 ? after.length : end + 2;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          closed = true;
          i++;
          break;
        }
      }
      i++;
    }
    if (!closed) continue;
    const body = after.slice(bodyStart, i - 1).trim();
    if (body && body.length <= 60_000) {
      out.push({ name, kind, code: body });
    }
  }
  return out;
}

/** Best-effort title from index.html. */
export function projectTitle(files: ProjectFile[]): string | null {
  const entry = entryFile(files);
  if (!entry) return null;
  const title = entry.content.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
  if (title) return title.slice(0, 60);
  const h1 = entry.content.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const text = h1?.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 60) : null;
}

/** Everything that asks for persistence or a real multi-file app. */
const DATA_PERSISTENCE_RE =
  /\b(databases?|back ?end|server[- ]side|persist\w*|sav(?:e|ing|ed) (?:the |my |their |real |customer |client )?data|keep(?:s|ing)? (?:the |my |their |real )?data|real data|between sessions|across devices|on (?:my|another) (?:phone|device|computer)|user accounts?|sign ?in|log ?in|multi[- ]?user|shared with my team|crm|erp|keep(?:ing)? track of|customer records?|client records?|supplier records?)\b/i;

/** Nouns that mean "this is an app, not a page". */
const APP_SHAPE_RE =
  /\b(web ?app|full[- ]stack|admin panel|back ?office|multi[- ]?page app)\b/i;

/** A question about databases is not a request to build one. */
const QUESTION_RE =
  /^\s*(?:what|why|how|when|where|which|is|are|do|does|can)\b[^?!.]{0,80}[?!.]?\s*$/i;

/**
 * Decide whether a build request deserves the multi-file + backend path.
 * Only consulted after routing decided this is a build, so it never competes
 * with the plain single-file tool path.
 */
export function isProjectRequest(text: string): boolean {
  const t = text.trim();
  if (!t || QUESTION_RE.test(t)) return false;
  return DATA_PERSISTENCE_RE.test(t) || APP_SHAPE_RE.test(t);
}