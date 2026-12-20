/** Tests that a learned skill must pass before it is saved. */

export interface SkillSpec {
  name: string;
  tagline: string;
  emoji?: string;
  systemPrompt: string;
  sources?: string[];
}

export interface SkillTestResult {
  name: string;
  ok: boolean;
  error?: string;
  detail?: string;
}

export interface SkillTestReport {
  passed: boolean;
  results: SkillTestResult[];
  score: number;
  summary: string;
}

const PLACEHOLDER_RE = /<[^>]+>|\[insert[^\]]*\]|TODO|lorem ipsum|xxx/i;

function countRules(prompt: string): number {
  const lines = prompt.split(/\r?\n/);
  let n = 0;
  for (const line of lines) {
    const t = line.trim();
    if (/^[-*•]\s+\S/.test(t)) n += 1;
    else if (/^\d+[.)]\s+\S/.test(t)) n += 1;
  }
  return n;
}

/** Run the quality tests for one learned skill. */
export function testSkillSpec(
  spec: SkillSpec,
  previous?: SkillSpec,
): SkillTestReport {
  const results: SkillTestResult[] = [];

  const name = (spec.name ?? "").trim();
  results.push({
    name: "name is valid",
    ok: name.length >= 2 && name.length <= 40 && !PLACEHOLDER_RE.test(name),
    error: "name must be 2-40 characters with no placeholders",
    detail: `got "${name}"`,
  });

  const tagline = (spec.tagline ?? "").trim();
  results.push({
    name: "tagline is valid",
    ok: tagline.length >= 5 && tagline.length <= 90 && !PLACEHOLDER_RE.test(tagline),
    error: "tagline must be 5-90 characters with no placeholders",
    detail: `got "${tagline}"`,
  });

  const prompt = (spec.systemPrompt ?? "").trim();
  results.push({
    name: "prompt has useful length",
    ok: prompt.length >= 80 && prompt.length <= 2500,
    error: "prompt must be 80-2500 characters",
    detail: `${prompt.length} characters`,
  });

  const firstLine = prompt.split(/\r?\n/)[0] ?? "";
  results.push({
    name: "role statement",
    ok: /you are\b/i.test(firstLine) || /you are\b/i.test(prompt.slice(0, 120)),
    error: "prompt must state the role it plays",
  });

  const rules = countRules(prompt);
  results.push({
    name: "clear rules",
    ok: rules >= 3,
    error: "prompt must list at least 3 rules or steps",
    detail: `${rules} rules found`,
  });

  results.push({
    name: "output guidance",
    ok:
      /\b(output|format|respond|answer|reply)\b/i.test(prompt) &&
      /\b(markdown|bullets?|table|json|sections?|steps?|list|headings?)\b/i.test(prompt),
    error: "prompt must tell the skill how to format its answer",
  });

  results.push({
    name: "no placeholders",
    ok: !PLACEHOLDER_RE.test(prompt),
    error: "prompt contains placeholder text",
  });

  if (previous) {
    results.push({
      name: "differs from previous",
      ok: prompt !== previous.systemPrompt.trim(),
      error: "the improved prompt must change the previous one",
    });
  }

  const passedCount = results.filter((r) => r.ok).length;
  const passed = results.every((r) => r.ok);
  return {
    passed,
    results,
    score: results.length ? passedCount / results.length : 1,
    summary: passed
      ? `all ${results.length} skill tests passed`
      : `skill tests failed: ${results
          .filter((r) => !r.ok)
          .map((r) => r.name)
          .join(", ")}`,
  };
}

/** Build the prompt used to ask the model for an improved skill. */
export function buildSkillImprovementPrompt(
  skill: SkillSpec,
  feedback?: string,
): string {
  return `You are Forje's skill improver. You improve a learned expert skill so the next chat answer is better.

Current skill:
name: ${skill.name}
tagline: ${skill.tagline}
emoji: ${skill.emoji ?? "🌐"}
systemPrompt:
${skill.systemPrompt}

${feedback ? `User feedback to fold in: ${feedback}\n\n` : ""}Return an improved version of the SAME skill. Keep the same name unless the feedback asks for a rename. Make the prompt more concrete: add clearer rules, a sharper output format, and one or two extra checks. Output JSON only, no markdown fences.

Respond with ONLY this JSON shape:
{"name":"<skill name>","tagline":"<short tagline>","emoji":"<one emoji>","systemPrompt":"<improved prompt, 120-250 words, with role line, at least 3 rules, and output format guidance>"}`;
}

/** Read the improved skill JSON out of a model reply. */
export function parseImprovedSkill(
  raw: string,
  previous: SkillSpec,
): SkillSpec | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as Partial<SkillSpec>;
    const name = typeof parsed.name === "string" ? parsed.name.trim() : previous.name;
    const tagline =
      typeof parsed.tagline === "string" ? parsed.tagline.trim() : previous.tagline;
    const emoji =
      typeof parsed.emoji === "string" && parsed.emoji.trim()
        ? parsed.emoji.trim().slice(0, 4)
        : previous.emoji;
    const systemPrompt =
      typeof parsed.systemPrompt === "string" ? parsed.systemPrompt.trim() : "";
    if (name.length < 2 || tagline.length < 5 || systemPrompt.length < 80) {
      return null;
    }
    return {
      name: name.slice(0, 40),
      tagline: tagline.slice(0, 90),
      emoji,
      systemPrompt: systemPrompt.slice(0, 2500),
      sources: previous.sources,
    };
  } catch {
    return null;
  }
}

/** A guaranteed-valid fallback skill used when research fails. */
export function fallbackSkillSpec(nameHint?: string): SkillSpec {
  const name = (nameHint ?? "Web Specialist").trim().slice(0, 40) || "Web Specialist";
  return {
    name,
    tagline: "Learned from live web research",
    emoji: "🌐",
    systemPrompt:
      "You are a helpful specialist for the user's domain.\n\nRules:\n- Answer from the research you were given.\n- State assumptions when a fact is missing.\n- Keep the answer tight and structured.\n- Use markdown with headings, bullets, and tables when they help.\n\nOutput format:\n- Short summary first.\n- Then bullet points with the key facts.\n- End with one next step the user can take.",
  };
}
