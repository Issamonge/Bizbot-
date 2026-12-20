/** Deep research: plan queries, check sources, cite them. */

export interface SimpleSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface ResearchSource {
  title: string;
  url: string;
  snippet: string;
  content?: string;
  domain: string;
  trusted: boolean;
  score: number;
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
}

export interface ResearchPlan {
  round1: string[];
  gapQuery: string;
}

export interface CitationCheck {
  ok: boolean;
  cited: number[];
  invalid: number[];
  totalSources: number;
}

export interface DeepResearchTraceStep {
  step: number;
  label: string;
  detail?: string;
  status: "ok" | "error";
  durationMs: number;
}

export interface DeepResearchResult {
  answer: string;
  sources: ResearchSource[];
  rounds: number;
  queries: string[];
  gaps: string[];
  citation: CitationCheck;
  trace: DeepResearchTraceStep[];
}

const TRUSTED_DOMAINS = [
  "wikipedia.org",
  "reuters.com",
  "apnews.com",
  "bbc.com",
  "bbc.co.uk",
  "gov.uk",
  "who.int",
  "worldbank.org",
  "statista.com",
  "nih.gov",
  "nature.com",
  "sciencedirect.com",
  "economist.com",
  "ft.com",
  "forbes.com",
  "techcrunch.com",
  "europa.eu",
  "un.org",
  "oecd.org",
  "arxiv.org",
];

const SHORTENERS = ["bit.ly", "t.co", "tinyurl.com", "goo.gl", "ow.ly", "is.gd"];

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isTrustedDomain(domain: string): boolean {
  if (!domain) return false;
  return (
    TRUSTED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`)) ||
    domain.endsWith(".gov") ||
    domain.endsWith(".edu")
  );
}

export function evaluateSource(raw: SimpleSearchResult & { content?: string }): ResearchSource {
  const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
  let score = 0;
  const title = (raw.title ?? "").trim();
  const url = (raw.url ?? "").trim();
  const snippet = (raw.snippet ?? "").trim();
  const content = raw.content ?? "";
  const domain = domainOf(url);

  let validUrl = false;
  try {
    const parsed = new URL(url);
    validUrl = parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    validUrl = false;
  }
  checks.push({ name: "valid url", ok: validUrl, detail: url });
  if (validUrl) score += 20;

  const https = url.startsWith("https://");
  checks.push({ name: "https", ok: https });
  if (https) score += 15;

  const hasTitle = title.length >= 5;
  checks.push({ name: "title present", ok: hasTitle });
  if (hasTitle) score += 10;

  const hasSnippet = snippet.length >= 40;
  checks.push({ name: "snippet present", ok: hasSnippet, detail: `${snippet.length} chars` });
  if (hasSnippet) score += 15;

  const trustedDomain = isTrustedDomain(domain);
  checks.push({ name: "trusted domain", ok: trustedDomain, detail: domain });
  if (trustedDomain) score += 25;

  const hasContent = content.length >= 200;
  checks.push({ name: "source text read", ok: hasContent, detail: `${content.length} chars` });
  if (hasContent) score += 15;

  const suspicious =
    SHORTENERS.some((s) => domain.includes(s)) ||
    /^\d+\.\d+\.\d+\.\d+$/.test(domain) ||
    domain === "localhost";
  if (suspicious) {
    score = Math.max(0, score - 30);
    checks.push({ name: "not suspicious", ok: false, detail: "shortener or raw IP" });
  } else {
    checks.push({ name: "not suspicious", ok: true });
  }

  const trusted = validUrl && https && !suspicious && trustedDomain;
  return {
    title: title || url,
    url,
    snippet: snippet.slice(0, 600),
    content: content ? content.slice(0, 4000) : undefined,
    domain,
    trusted,
    score: Math.min(100, Math.max(0, score)),
    checks,
  };
}

export function checkSources(raw: Array<SimpleSearchResult & { content?: string }>): ResearchSource[] {
  const seen = new Set<string>();
  const out: ResearchSource[] = [];
  for (const r of raw) {
    const url = (r.url ?? "").trim();
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(evaluateSource(r));
  }
  return out.sort((a, b) => {
    if (a.trusted !== b.trusted) return a.trusted ? -1 : 1;
    return b.score - a.score;
  });
}

export function isDeepResearchRequest(text: string): boolean {
  const t = (text ?? "").trim().toLowerCase();
  if (!t) return false;
  if (/^(what|who|why|how)\b/.test(t) && /deep research|in[- ]depth research/.test(t)) {
    return false;
  }
  return /\bdeep[- ]research\b/.test(t) || /\bresearch\b[^.!?]{0,40}\bin[- ]depth\b/.test(t) || /\bin[- ]depth research\b/.test(t) || /\bresearch\b[^.!?]{0,40}\bthoroughly\b/.test(t) || /\bthorough research\b/.test(t) || /\bdeep[- ]dive research\b/.test(t);
}

export function planResearch(question: string): ResearchPlan {
  const q = (question ?? "").trim();
  return {
    round1: [q, `${q} latest data statistics report`],
    gapQuery: `${q} official data report comparison`,
  };
}

export function findGaps(sources: ResearchSource[]): string[] {
  const gaps: string[] = [];
  const trusted = sources.filter((s) => s.trusted);
  if (sources.length === 0) gaps.push("no sources found");
  if (trusted.length < 2) gaps.push("fewer than two trusted sources");
  if (!sources.some((s) => s.content && s.content.length >= 200)) {
    gaps.push("no source text was read");
  }
  return gaps;
}

export function validateCitations(text: string, sourceCount: number): CitationCheck {
  const matches = [...String(text ?? "").matchAll(/\[(\d+)\]/g)];
  const citedSet = new Set<number>();
  const invalidSet = new Set<number>();
  for (const m of matches) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1 && n <= sourceCount) citedSet.add(n);
    else if (Number.isFinite(n)) invalidSet.add(n);
  }
  return {
    ok: invalidSet.size === 0 && citedSet.size > 0,
    cited: [...citedSet].sort((a, b) => a - b),
    invalid: [...invalidSet].sort((a, b) => a - b),
    totalSources: sourceCount,
  };
}

export function repairCitations(
  text: string,
  sources: ResearchSource[],
): { text: string; citation: CitationCheck } {
  let out = text;
  // Remove out-of-range markers.
  out = out.replace(/\[(\d+)\]/g, (m, n) => {
    const num = Number(n);
    if (Number.isFinite(num) && num >= 1 && num <= sources.length) return m;
    return "";
  });
  if (!validateCitations(out, sources.length).cited.length) {
    out += "\n\n_Note: the answer could not be tied to a numbered source; treat it as a lead, not a verified fact._";
  }
  return { text: out, citation: validateCitations(out, sources.length) };
}

function summarizeSources(sources: ResearchSource[]): string {
  return sources
    .slice(0, 5)
    .map((s, i) => `${i + 1}. ${s.title}: ${s.snippet.slice(0, 240)}`)
    .join("\n");
}

function formatResearchReport(
  sources: ResearchSource[],
  rounds: number,
  gaps: string[],
): string {
  const trusted = sources.filter((s) => s.trusted).length;
  const lines: string[] = [];
  lines.push("");
  lines.push("---");
  lines.push(
    `**Research notes** — ${sources.length} source${sources.length === 1 ? "" : "s"} checked, ${trusted} trusted, ${rounds} search round${rounds === 1 ? "" : "s"}.`,
  );
  sources.forEach((s, i) => {
    const badge = s.trusted ? "trusted source" : "unverified source";
    lines.push(`${i + 1}. [${s.title}](${s.url}) — ${badge} (${s.domain}, score ${s.score})`);
  });
  if (gaps.length) lines.push(`Gaps: ${gaps.join("; ")}.`);
  return lines.join("\n");
}

export async function runDeepResearch(deps: {
  question: string;
  search: (query: string) => Promise<SimpleSearchResult[]>;
  fetchPage: (url: string) => Promise<string>;
  complete: (prompt: string) => Promise<{ ok: boolean; text: string }>;
  maxSources?: number;
  onStep?: (step: DeepResearchTraceStep) => void;
}): Promise<DeepResearchResult> {
  const maxSources = deps.maxSources ?? 6;
  const trace: DeepResearchTraceStep[] = [];
  const queries: string[] = [];
  let rounds = 0;

  const addStep = (label: string, detail: string, status: "ok" | "error", startedAt: number) => {
    const step = { step: trace.length + 1, label, detail, status, durationMs: Date.now() - startedAt };
    trace.push(step);
    deps.onStep?.(step);
  };

  const plan = planResearch(deps.question);
  const planStarted = Date.now();
  addStep("Plan research", `round 1: ${plan.round1.join(" | ")}`, "ok", planStarted);

  // Round 1
  const round1Started = Date.now();
  const round1Results: SimpleSearchResult[] = [];
  try {
    const batches = await Promise.all(plan.round1.map((q) => deps.search(q)));
    for (let i = 0; i < plan.round1.length; i += 1) {
      queries.push(plan.round1[i]!);
      round1Results.push(...(batches[i] ?? []));
    }
    addStep("Search round 1", `${round1Results.length} results from ${plan.round1.length} queries`, "ok", round1Started);
  } catch {
    addStep("Search round 1", "search failed", "error", round1Started);
  }
  rounds = 1;

  let sources = checkSources(round1Results);

  // Fetch top trusted sources.
  const fetchStarted = Date.now();
  const toFetch = sources.filter((s) => s.trusted).slice(0, 3);
  if (toFetch.length === 0) {
    const fallback = sources.slice(0, 3);
    toFetch.push(...fallback);
  }
  const fetched = await Promise.all(
    toFetch.map(async (s) => {
      try {
        const content = await deps.fetchPage(s.url);
        return { ...s, content };
      } catch {
        return s;
      }
    }),
  );
  const fetchedByUrl = new Map(fetched.map((s) => [s.url, s]));
  sources = sources.map((s) => fetchedByUrl.get(s.url) ?? s);
  sources = checkSources(sources);
  addStep("Read sources", `read ${toFetch.length} pages`, "ok", fetchStarted);

  // Gap round
  const gaps = findGaps(sources);
  if (gaps.length > 0) {
    const gapStarted = Date.now();
    try {
      const results = await deps.search(plan.gapQuery);
      queries.push(plan.gapQuery);
      const merged = checkSources([...sources.map((s) => ({ title: s.title, url: s.url, snippet: s.snippet, content: s.content })), ...results]);
      const toFetch2 = merged.filter((s) => s.trusted && !sources.some((o) => o.url === s.url)).slice(0, 2);
      const fetched2 = await Promise.all(
        toFetch2.map(async (s) => {
          try {
            const content = await deps.fetchPage(s.url);
            return { ...s, content };
          } catch {
            return s;
          }
        }),
      );
      const map2 = new Map(fetched2.map((s) => [s.url, s]));
      const merged2 = merged.map((s) => map2.get(s.url) ?? s);
      sources = checkSources(merged2);
      rounds = 2;
      addStep("Search round 2 (gaps)", `${results.length} results, ${gaps.join("; ")}`, "ok", gapStarted);
    } catch {
      addStep("Search round 2 (gaps)", "gap search failed", "error", gapStarted);
    }
  }

  sources = sources.slice(0, maxSources);

  // Synthesis
  const synthStarted = Date.now();
  let answer = "";
  if (sources.length === 0) {
    answer = "I could not find reliable sources for this question. Try a narrower query or provide a source URL.";
    addStep("Synthesize", "no sources", "error", synthStarted);
  } else {
    const sourceBlock = sources
      .map((s, i) => `[${i + 1}] ${s.title} — ${s.url}\n${s.snippet}\n${s.content ? s.content.slice(0, 900) : ""}`)
      .join("\n\n");
    const prompt = `You are Forje's deep research agent. Answer the question below using ONLY the numbered sources. Cite every key claim with [n] matching the source number. If the sources do not confirm a claim, say so plainly. Keep it concise and structured with markdown.

Question: ${deps.question}

Sources:
${sourceBlock}

Write the answer now, citing sources inline like [1], [2].`;
    const res = await deps.complete(prompt);
    if (res.ok && res.text.trim()) {
      answer = res.text.trim();
      addStep("Synthesize", `answer from ${sources.length} sources`, "ok", synthStarted);
    } else {
      answer = `Summary from the sources:\n\n${summarizeSources(sources)}`;
      addStep("Synthesize", "model unavailable, used source snippets", "error", synthStarted);
    }
  }

  const repaired = repairCitations(answer, sources);
  answer = repaired.text + formatResearchReport(sources, rounds, findGaps(sources));

  const citation = repaired.citation;
  const citationStarted = Date.now();
  addStep(
    "Citation check",
    citation.ok
      ? `${citation.cited.length} citation(s) valid`
      : `invalid: ${citation.invalid.join(", ") || "none"}; cited: ${citation.cited.join(", ") || "none"}`,
    citation.ok ? "ok" : "error",
    citationStarted,
  );

  return {
    answer,
    sources,
    rounds,
    queries,
    gaps: findGaps(sources),
    citation,
    trace,
  };
}
