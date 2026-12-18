/**
 * Post-processing for assistant chat text.
 *
 * The gateway models occasionally leak internal artifacts into replies:
 * "Thinking Process:" preambles, <think> blocks, duplicated phrase runs from
 * stream retries, and — worst of all — the Builder's full HTML document pasted
 * into the chat. These helpers scrub that before anything reaches the user.
 */

/** Collapse runs of the same repeated substring. */
function collapseDuplicateRuns(text: string): string {
  // Capture an N-char chunk followed by 1+ repetitions of itself; replaced by
  // a single instance. Every unit length 4..80 is tried so odd-length repeat
  // units (e.g. "Analyze the Request: **" = 23 chars) are caught too. Each
  // pass is linear (fixed-length lookahead), so this stays cheap on prose.
  let out = text;
  for (let len = 4; len <= 80; len++) {
    const re = new RegExp(`(.{${len}})\\1{1,}`, "g");
    out = out.replace(re, "$1");
  }
  return out;
}

/** Leading lines that are model self-talk, not an answer. */
const PREAMBLE_RE =
  /^\s*(?:#+\s*)?(?:\*{0,2})?(thinking|thoughts?|reasoning|my (?:plan|approach|thinking|analysis)|the plan|analysis|analyzing|analyze (?:the )?(?:request|prompt|user|task|input)|self-correction|self correction|drafting|refining|review(?:ing)?|execution|constraints?|approach|plan(?:ning)?|let me|okay|alright|first,? (?:i|let|analyze)|i(?:'ll| will|'m going to) (?:start|analyze|begin|draft|break|plan))(?:\b[^:\n]{0,80})?(?:\*\*)?\s*(?::|\(during[^)]*\))?\s*:?\s*$/i;

/**
 * Stage labels the reasoning models prepend mid-line. Stripped from the text
 * start (with surrounding markdown bold and trailing colons) repeatedly.
 */
const STAGE_PREFIX_RE =
  /^\s*(?:#+\s*)?\**\s*(?:thinking(?: process)?|analy[sz]e the request|determine the approach|drafting(?: the content)?|refining(?: the output)?|review(?:ing)?(?: against constraints)?|self-correction|self correction|execution|final plan|constraints?|the plan|approach)\b[^:\n]{0,40}:?\s*\**\s*/i;

/** Collapse runs of a repeated stage label ("X: **X: **X:** ..." → "X:"). */
function dedupeStageLabels(text: string): string {
  return text.replace(
    /(\b[A-Z][\w'\s-]{2,40}:)(?:\s*\**\s*\1)+/g,
    "$1",
  );
}

/**
 * Remove <think>…</think> blocks (also unclosed ones at the start), collapse
 * duplicated phrase runs, drop leading meta-preamble lines, and normalize
 * spacing.
 */
function stripReasoningNoise(text: string): string {
  let out = text;

  // Closed <think> blocks anywhere; an unclosed <think> at the start means
  // everything up to the end is reasoning.
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (/<think>/i.test(out) && !/<\/think>/i.test(out)) {
    out = out.replace(/<think>[\s\S]*/i, "");
  }

  // Collapse repeated stage labels and strip the leading stage-label prefix
  // before the generic duplicate-run pass.
  out = dedupeStageLabels(out);
  while (STAGE_PREFIX_RE.test(out)) {
    out = out.replace(STAGE_PREFIX_RE, "");
  }

  out = collapseDuplicateRuns(out);

  // Drop leading lines that are clearly stage-setting self-talk.
  const lines = out.split("\n");
  let i = 0;
  while (i < lines.length && lines[i]!.trim() === "") i++;
  let dropped = 0;
  while (i < lines.length && PREAMBLE_RE.test(lines[i]!)) {
    i++;
    dropped++;
    while (i < lines.length && lines[i]!.trim() === "") i++;
  }
  out = dropped > 0 ? lines.slice(i).join("\n") : out;

  // Collapse 3+ consecutive blank lines.
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

const HTML_DOC_RE = /<!DOCTYPE\s+html[\s\S]*?<\/html>|<html[\s\S]{400,}?<\/html>/i;
const FENCED_HTML_RE = /```(?:html)?\s*\n?<!DOCTYPE[\s\S]*?<\/html>\s*```/gi;

const OMITTED_NOTE = "_[Full HTML omitted — open the tool panel to view the artifact.]_";

/**
 * Replace full HTML documents (fenced or bare) with a short note. Small code
 * snippets (SQL, JSON, a few lines of JS) are untouched — only complete
 * documents or large <html> chunks are considered leaks.
 */
export function stripHtmlDocuments(text: string): string {
  let out = text.replace(FENCED_HTML_RE, `\n${OMITTED_NOTE}\n`);
  out = out.replace(HTML_DOC_RE, `\n${OMITTED_NOTE}\n`);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Full cleanup pipeline for assistant replies: reasoning noise + HTML leaks.
 * Returns sensible fallback text if nothing meaningful survives.
 */
export function cleanAssistantText(raw: string): string {
  if (!raw) return "";
  const cleaned = stripHtmlDocuments(stripReasoningNoise(raw));
  if (cleaned.replace(/\s/g, "").length < 2) {
    // The reply was entirely reasoning or a raw document — say something real.
    return "Done — your artifact is ready in the tool panel. Let me know if you'd like any changes.";
  }
  return cleaned;
}
