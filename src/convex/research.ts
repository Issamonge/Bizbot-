"use node";

import { v } from "convex/values";
import { action } from "./_generated/server";

export interface ResearchResult {
  title: string;
  url: string;
  snippet: string;
}

const UA = "Mozilla/5.0 (compatible; ForjeAssistant/1.0; +https://forje.app)";

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * DuckDuckGo Lite: free, keyless HTML search results.
 * Note: DDG markup mixes quote styles (`rel="nofollow"` + `class='result-link'`),
 * so match the tag first, then extract href separately.
 */
async function duckDuckGo(query: string, numResults: number): Promise<ResearchResult[]> {
  const res = await fetch(
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
    {
      headers: { "User-Agent": UA, "Accept": "text/html" },
      signal: AbortSignal.timeout(9000),
    },
  );
  if (!res.ok) throw new Error(`duckduckgo ${res.status}`);
  const html = await res.text();

  const anchors = [...html.matchAll(
    /<a([^>]*class=['"]result-link['"][^>]*)>([\s\S]*?)<\/a>/g,
  )];
  const snippets = [...html.matchAll(
    /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g,
  )];

  const out: ResearchResult[] = [];
  for (let i = 0; i < anchors.length && out.length < numResults; i++) {
    const attrs = anchors[i]![1] ?? "";
    const rawHref = attrs.match(/href=['"]([^'"]+)['"]/)?.[1] ?? "";
    const title = stripTags(anchors[i]![2] ?? "");
    let url = (rawHref || "").replace(/&amp;/g, "&");
    // DDG wraps outbound links: //duckduckgo.com/l/?uddg=<encoded-url>&rut=...
    const uddg = url.match(/[?&]uddg=([^&]+)/);
    if (uddg) {
      try {
        url = decodeURIComponent(uddg[1]!);
      } catch {
        // keep raw url
      }
    }
    if (url.startsWith("//")) url = `https:${url}`;
    if (!url.startsWith("http") || !title) continue;
    const rawSnippet = snippets[i]?.[1];
    const snippet = stripTags(rawSnippet ?? "").slice(0, 600);
    out.push({ title, url, snippet });
  }
  if (out.length === 0) throw new Error("duckduckgo: no results parsed");
  return out;
}

/** Wikipedia API: fully free and keyless. Good fallback for general knowledge. */
async function wikipedia(query: string, numResults: number): Promise<ResearchResult[]> {
  const url =
    `https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*` +
    `&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${numResults}` +
    `&prop=extracts&exintro=1&explaintext=1&exchars=600`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`wikipedia ${res.status}`);
  const data = (await res.json()) as {
    query?: { pages?: Record<string, { title?: string; extract?: string }> };
  };
  const pages = Object.values(data.query?.pages ?? {});
  return pages
    .filter((p) => p.title)
    .map((p) => ({
      title: p.title!,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title!.replace(/ /g, "_"))}`,
      snippet: (p.extract ?? "").slice(0, 600),
    }));
}

/**
 * Keyless web research: DuckDuckGo Lite first, Wikipedia as a reliable
 * fallback. Returns snippets + URLs for grounding AI answers.
 */
export const webSearch = action({
  args: { query: v.string(), numResults: v.optional(v.number()) },
  handler: async (_ctx, { query, numResults }): Promise<ResearchResult[]> => {
    const n = numResults ?? 5;
    try {
      return await duckDuckGo(query, n);
    } catch {
      return await wikipedia(query, n);
    }
  },
});
