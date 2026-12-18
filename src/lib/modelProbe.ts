/**
 * Classification of one raw completion, used by the builder's model probe.
 *
 * Picking a build model by name or benchmark is guesswork: on this gateway the
 * strong models are "thinking" models whose hidden reasoning tokens are billed
 * against the SAME output budget as the code, and a weak model pads its answer
 * with a prose preamble that has to be stripped before the artifact is usable.
 * The probe therefore asks every candidate for a real (small) HTML artifact
 * and classifies what actually came back, so the chain is ordered by measured
 * behaviour on the build task itself.
 */

export interface CompletionShape {
  /** Total characters returned. */
  chars: number;
  /** Characters of prose/thinking junk before the document or fence starts. */
  preambleChars: number;
  /** Characters that are actually artifact content. */
  contentChars: number;
  hasDoctype: boolean;
  hasClosingHtml: boolean;
  /** A shippable document: opens with a doctype and closes with </html>. */
  isCompleteDoc: boolean;
}

/** Where the artifact itself starts, skipping any thinking preamble/fence. */
function contentStart(text: string): number {
  const doctype = text.search(/<!DOCTYPE/i);
  const fence = text.search(/```/);
  const starts = [doctype, fence].filter((i) => i >= 0);
  return starts.length ? Math.min(...starts) : 0;
}

export function classifyCompletion(raw: string | undefined | null): CompletionShape {
  // Trim first: a whitespace-only response is an EMPTY response (the same
  // rule completeModel applies), not three characters of content.
  const text = (raw ?? "").trim();
  const start = contentStart(text);
  const body = text.slice(start);
  const hasDoctype = /<!DOCTYPE/i.test(body);
  const hasClosingHtml = /<\/html>/i.test(body);
  return {
    chars: text.length,
    preambleChars: start,
    contentChars: body.length,
    hasDoctype,
    hasClosingHtml,
    isCompleteDoc: hasDoctype && hasClosingHtml,
  };
}
