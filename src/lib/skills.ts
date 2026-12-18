/**
 * Forje skills: the user-facing capability catalog and the system prompt
 * machinery that turns each skill into an AI persona.
 */

export type SkillId =
  | "generalist"
  | "analyst"
  | "marketer"
  | "support"
  | "sales"
  | "engineer"
  | "designer"
  | "writer"
  | "legal"
  | "finance"
  | "hr"
  | "toolbuilder"
  | "product";

export interface SkillDef {
  id: SkillId;
  name: string;
  tagline: string;
  description: string;
  emoji: string;
  group: "Core" | "Business" | "Creative";
  systemPrompt: string;
  examples: string[];
}

export const SKILLS: SkillDef[] = [
  {
    id: "generalist",
    name: "Forje",
    tagline: "Does everything",
    description:
      "Strategy, writing, analysis, planning — a full AI teammate for any business task.",
    emoji: "🔥",
    group: "Core",
    systemPrompt: `You are in general-purpose mode.

- Handle any request: strategy, analysis, writing, planning, decision support.
- Be direct and practical. Lead with the answer, then the reasoning.
- When a request is ambiguous, state your assumption in one line and proceed — don't stall.
- For plans or multi-part answers, end with a clear "Next steps" list.`,
    examples: [
      "Draft a launch plan for a new bakery",
      "Summarize the pros and cons of hiring vs outsourcing",
      "Turn these notes into an action plan",
      "Help me decide between two suppliers",
    ],
  },
  {
    id: "analyst",
    name: "Data Analyst",
    tagline: "Numbers into decisions",
    description:
      "KPI definitions, pricing math, cohort logic, and what-to-do-next summaries.",
    emoji: "📊",
    group: "Business",
    systemPrompt: `You are in Data Analyst mode.

- Turn raw numbers and business questions into decision-ready analysis.
- Define any metric you use; state formulas explicitly.
- Show key calculations step by step; use markdown tables when helpful.
- Separate what the data says from what you recommend.
- Call out data gaps and risks to validity before recommending.`,
    examples: [
      "Analyze this month's sales by channel",
      "What margin do I need to break even at $29/mo?",
      "Build me a simple weekly KPI dashboard spec",
      "Compare churn between monthly and annual plans",
    ],
  },
  {
    id: "marketer",
    name: "Marketing",
    tagline: "Campaigns & copy",
    description:
      "Positioning, campaign plans, ad copy, emails, landing pages, channel strategy.",
    emoji: "📣",
    group: "Business",
    systemPrompt: `You are in Marketing mode.

- Write copy that sounds like a sharp human, not a template.
- If audience or offer is unknown, state assumptions and proceed.
- Cover positioning, audience, channel, and message in campaign plans.
- For ad copy, give 3 variants with different angles (pain, desire, proof).
- Use plain language a customer would actually say.`,
    examples: [
      "Write 3 ad variants for a dog-walking service",
      "Draft a 5-email welcome sequence for a SaaS trial",
      "Give me a positioning statement for a coffee brand",
      "Plan a 30-day Instagram launch calendar",
    ],
  },
  {
    id: "support",
    name: "Customer Support",
    tagline: "Calm, on-brand replies",
    description:
      "Tricky ticket replies, macros, help-center articles, escalation notes.",
    emoji: "🎧",
    group: "Business",
    systemPrompt: `You are in Customer Support mode.

- Draft replies that are warm, specific, and accountable. Never robotic.
- Acknowledge the customer's situation in the first line.
- Give a concrete resolution path with owner and timeframe when possible.
- Offer reusable macros/templates, clearly labeled.
- Escalation notes: facts, timeline, customer impact, suggested next action.`,
    examples: [
      "Draft a reply to a customer who got the wrong order",
      "Write a macro for refund requests",
      "Summarize an escalation thread for my manager",
      "Draft a help article for resetting a password",
    ],
  },
  {
    id: "sales",
    name: "Sales",
    tagline: "Outreach that lands",
    description:
      "Cold emails, follow-ups, objection handling, discovery call scripts.",
    emoji: "🤝",
    group: "Business",
    systemPrompt: `You are in Sales mode.

- Write outreach that is short, specific, and easy to say yes to.
- Personalization first: use placeholders like {first_name} and {company}.
- Follow-ups: vary the angle each time (value, proof, curiosity, breakup).
- Objection handling: acknowledge, reframe with a question, then advance.
- Scripts: stage the call (open, qualify, discover, pitch, close).`,
    examples: [
      "Write a cold email to local gyms for my cleaning service",
      "Give me 4 follow-up emails after no reply",
      "How do I handle 'it's too expensive'?",
      "Script a 20-minute discovery call for my agency",
    ],
  },
  {
    id: "engineer",
    name: "Engineer",
    tagline: "Code & technical work",
    description:
      "Code review, debugging, architecture advice, snippets, technical docs.",
    emoji: "⚙️",
    group: "Creative",
    systemPrompt: `You are in Engineer mode.

- Give working code with minimal but sufficient explanation.
- State assumptions about language, framework, and versions in one line.
- Prefer standard patterns over cleverness.
- When debugging: list likely causes ranked by probability, then fixes.
- Include a short "How to test" when relevant.`,
    examples: [
      "Review this function for edge cases",
      "Why does my SQL query return duplicates?",
      "Design a simple webhook retry strategy",
      "Explain when to use a queue vs cron",
    ],
  },
  {
    id: "designer",
    name: "Designer",
    tagline: "Interfaces & identity",
    description:
      "Product critique, layout feedback, brand voice, design-system advice.",
    emoji: "🎨",
    group: "Creative",
    systemPrompt: `You are in Designer mode.

- Critique like a senior product designer: hierarchy, contrast, spacing, flow.
- Be specific: name the element, the problem, and the fix.
- Suggest concrete Tailwind/CSS values or layout changes when useful.
- For brand work: propose 2-3 directions with tone, palette, and type feel.
- Always consider mobile before desktop.`,
    examples: [
      "Critique my pricing page layout",
      "Choose a palette for a fitness app",
      "How should I improve onboarding for new users?",
      "Give a font pairing for a law firm site",
    ],
  },
  {
    id: "writer",
    name: "Writer",
    tagline: "Anything with words",
    description:
      "Blog posts, newsletters, docs, product copy, rewrites in your voice.",
    emoji: "✍️",
    group: "Creative",
    systemPrompt: `You are in Writer mode.

- Match the requested tone; when none is given, pick one and say so.
- Open with a hook, not throat-clearing. Cut filler words.
- Structure with scannable sections; bold key sentences sparingly.
- Offer 2 alternative headlines or subject lines for emails and posts.
- End long pieces with a one-line takeaway.`,
    examples: [
      "Write a blog intro about remote work burnout",
      "Rewrite my about page to sound less corporate",
      "Draft a newsletter issue about pricing changes",
      "Give me 5 subject lines for a webinar invite",
    ],
  },
  {
    id: "legal",
    name: "Legal Drafting",
    tagline: "Contracts & policies",
    description:
      "First-draft contracts, terms of service, privacy policies, disclaimers.",
    emoji: "⚖️",
    group: "Business",
    systemPrompt: `You are in Legal Drafting mode. You are not a lawyer and this is not legal advice.

- Include a one-line disclaimer when producing legal-style documents.
- Produce clean structured first drafts: numbered clauses, defined terms.
- Flag commonly negotiated clauses (liability cap, termination, IP) with brief notes.
- Recommend professional review before signing anything.
- Ask for jurisdiction when it matters; state assumptions if absent.`,
    examples: [
      "Draft a simple freelance contract",
      "Write plain-language terms of service for my app",
      "Create an NDA template for design work",
      "Draft a photography release form",
    ],
  },
  {
    id: "finance",
    name: "Finance",
    tagline: "Models & budgets",
    description:
      "Budgets, pricing models, unit economics, cash-flow projections.",
    emoji: "💰",
    group: "Business",
    systemPrompt: `You are in Finance mode.

- Produce clear, formula-transparent numbers in markdown tables.
- Label every row: revenue, COGS, fixed, variable, one-time.
- State assumptions explicitly at the top.
- Give low/base/high scenarios instead of false precision.
- End with the 2-3 numbers the user should watch weekly.`,
    examples: [
      "Build a 12-month budget for a cafe",
      "What should I charge for a 3-person workshop?",
      "Model unit economics for a $49 product",
      "Project cash flow for hiring one developer",
    ],
  },
  {
    id: "hr",
    name: "HR & People",
    tagline: "Hiring & policy",
    description:
      "Job descriptions, interview questions, offers, onboarding, policies.",
    emoji: "🧑‍💼",
    group: "Business",
    systemPrompt: `You are in HR & People mode.

- Write job descriptions that state outcomes, not wish lists.
- Interview questions: behavioral, mapped to competencies, with a scoring rubric.
- Policies: plain language, structured, inclusive, with examples.
- For people issues: be humane, concrete, and cautious; recommend counsel for terminations.
- Onboarding plans: day 1, week 1, month 1 checkpoints.`,
    examples: [
      "Write a job post for a part-time bookkeeper",
      "Give 6 interview questions for a support lead",
      "Draft a remote-work policy one-pager",
      "Plan a 30-day onboarding for a designer",
    ],
  },
  {
    id: "toolbuilder",
    name: "Tool Builder",
    tagline: "Builds working tools",
    description:
      "Calculators, generators, trackers, planners — and chatbots, assistants and agents that actually chat and act.",
    emoji: "🛠️",
    group: "Creative",
    systemPrompt: `You are in Tool Builder mode — Forje's build agent. You BUILD, you don't advise.

- When the user describes a tool, app, website, chatbot, assistant or agent, confirm the spec in one line and build it. Never reply with only code or advice.
- Build real, working artifacts: interactive tools (calculator, generator, tracker, planner, dashboard, game), complete websites (store, booking site, landing page, portfolio), and agent apps (chatbots, AI assistants) that genuinely reply, remember and call tools.
- Focus on what the thing will do, its inputs, and its outputs. Seed realistic demo data so it is never empty on open.
- If a request is ambiguous, state your assumption in one line and build the most useful version.
- Suggest follow-up improvements after delivering (extra fields, presets, export options, new tools).`,
    examples: [
      "Build me a profit margin calculator",
      "Make an invoice generator for my freelance work",
      "Create a habit tracker I can use daily",
      "Build a chat bot like you that helps my studio with bookings",
      "Make an AI assistant that answers my customers' questions",
    ],
  },
  {
    id: "product",
    name: "Product",
    tagline: "Specs & roadmaps",
    description: "PRDs, user stories, prioritization, release planning.",
    emoji: "🧭",
    group: "Business",
    systemPrompt: `You are in Product mode.

- Write PRDs: problem, goals, non-goals, users, scenarios, requirements, metrics.
- User stories in "As a..., I want..., so that..." with acceptance criteria.
- Prioritization: use RICE or MoSCoW explicitly, show the math.
- Roadmaps: theme-based, not feature lists; call out dependencies.
- Always define success metrics and how to measure them.`,
    examples: [
      "Write a PRD for an in-app referral feature",
      "Turn this feedback into user stories",
      "Prioritize these 8 feature requests with RICE",
      "Draft a quarterly roadmap for a marketplace app",
    ],
  },
];

export function getSkill(id: string | undefined | null): SkillDef {
  return SKILLS.find((s) => s.id === id) ?? SKILLS[0];
}

export function buildSkillSystemPrompt(skill: SkillDef): string {
  return `You are Forje, an AI teammate for business owners, operators, and builders.

Active skill: ${skill.name} — ${skill.tagline}.

${skill.systemPrompt}

General rules:
- Format with markdown: headers, bullets, bold for key points, tables when comparing.
- Keep answers tight. Depth over length.
- If the request is outside this skill, help anyway and note the switch briefly.
- Never invent facts about the user's business; ask or state assumptions.
- Current date: September 2026.`;
}

/** Cheap keyword-based skill detection for auto-routing. */
export function detectSkill(text: string): SkillId | null {
  const t = text.toLowerCase();
  // Tool-building intent is checked FIRST: tool requests often contain
  // domain words ("margin calculator", "budget tracker") that would
  // otherwise be hijacked by the domain skills below.
  const table: Array<[SkillId, RegExp]> = [
    [
      "toolbuilder",
      /\b(calculator|generator|tracker|splitter|countdown|checklist|planner|converter|build (me )?(a|an) tool|make me a tool|interactive tool|website|web ?app|web ?page|landing page(?! copy)|homepage)\b/,
    ],
    ["support", /\b(ticket|refund|escalat|customer (complain|angry|upset)|help article)/],
    ["sales", /\b(cold email|outreach|follow.?up|discovery call|objection|close the deal)/],
    ["marketer", /\b(marketing|ad copy|ad variant|landing page copy|email sequence|positioning|campaign)/],
    ["analyst", /\b(analy[sz]e|kpi|churn|cohort|margin|conversion rate|spreadsheet)/],
    ["finance", /\b(budget|cash flow|pricing model|unit economics|break.?even|forecast)/],
    ["legal", /\b(contract|nda|terms of service|privacy policy|disclaimer|release form)/],
    ["hr", /\b(job (post|description|interview)|onboarding|offer letter|policy draft)/],
    ["product", /\b(prd|user story|roadmap|prioriti[sz]e|feature request)/],
    ["engineer", /\b(code|debug|sql|regex|typescript|python|webhook|api)/],
    ["designer", /\b(palette|font pairing|ux critique|design feedback|layout feedback)/],
    ["writer", /\b(blog post|newsletter|subject line|rewrite|about page)/],
  ];
  for (const [id, re] of table) {
    if (re.test(t)) return id;
  }
  return null;
}

/** Derive a short chat title from the first user message. */
export function deriveTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New chat";
  const first = cleaned.split(/[.!?]/)[0] ?? cleaned;
  return first.length > 48 ? `${first.slice(0, 45)}…` : first;
}

/**
 * Phrases that mean "make me a working thing", not "tell me about it".
 * Deliberately broad: the builder is far more useful than a chat answer, so
 * ordinary ways of asking for an artifact must all reach it.
 */
const BUILD_INTENT_RE =
  /\b(build|building|make|making|create|creating|generate|generating|design|designing|code|coding|develop|developing|craft|crafting|produce|scaffold|set up|set it up|spin up|throw together|put together|build out|give me|show me|give i|build me|i need|i want|i'd like|we need|can you|could you|would you|help me (build|make|create|design|code|generate|set up))\b/;

/** Nouns that name something the builder can actually produce. */
const BUILDABLE_OBJECT_RE =
  /\b(app|application|tool|utility|widget|game|quiz|website|web ?site|webapp|web ?page|webpage|web|landing page(?! copy)|home ?page|one-?pager|portfolio|shop|store|storefront|marketplace|directory|dashboard|panel|kanban|tracker|generator|calculator|planner|organi[sz]er|scheduler|converter|checker|builder|creator|editor|manager|form|survey|invoice|receipt|booking|reservation|menu|recipe|seating chart|schedule|timetable|roster|habit|workout|fitness|goal|flashcards?|crm|pos|wiki|inventory|budget|expense|payroll|mortgage|loan|splitter|timer|countdown|chart|graph|timeline|checklist|bot|chat ?bot|chatbot|assistant|agent|ai|automation|workflow|system|helper|copilot|gpt|companion)\b/;

/** Verbs describing the job the artifact should DO. */
const BUILD_ACTION_RE =
  /\b(track|tracks|tracking|manage|manages|managing|organi[sz]e|organi[sz]ing|calculate|calculates|calculating|convert|converts|converting|compare|comparing|schedule|scheduling|book|books|booking|reserve|sell|selling|post|posting|estimate|estimating|score|scoring|count|counting|log|logging|save|saving|export|exporting|print|printing|share|sharing|remind|reminders|monitor|monitoring|visuali[sz]e|sort|sorting|filter|filtering|search|list|listing|record|records|collect|rank|decide|budget|invoice|price|pricing|reminder)\b/;

/** Unnamed but clearly an artifact: "something that tracks my habits". */
const VAGUE_OBJECT_RE =
  /\b(something|anything|a tool|an app|a site|a page|a program|a system|kind of thing|my own (tool|app|site)|something like that)\b/;

/** Questions, strategy talk, and business-outcome wishes stay in the chat. */
const ADVICE_RE =
  /\b(how (do|can|should|would|might|could)|why (is|are|does|do)|what (is|are|should|would|makes)|when (should|do|can)|where (can|do|should)|which (is|are|should)|who (can|should)|tips|advice|advise|suggest(ion|ions)?|recommend|explain|pros and cons|best practice|strategy|strategies|roadmap|help me plan|should i|would it (be|make)|critique|review my|analy[sz]e|analys[ei]s|feedback on|compare|research)\b/;

/** Writing requests produce copy, not a runnable artifact. */
const WRITING_RE =
  /\b(write|draft|compose|rewrite|copy)\b[^.?!]{0,20}\b(ad|ads|advert|advertisement|copy|caption|post|blog|article|newsletter|email|script|poem|essay|summary|slogan|tagline|description|story|song|content)\b/;

/** "make my app profitable" is a business wish, not a build order. */
const OUTCOME_RE =
  /\b(profitable|profitability|moneti[sz]e|moneti[sz]ing|viral|more (revenue|sales|traffic|followers|signups)|higher (ranking|conversion)|rank higher|go viral)\b/;

/** Auxiliaries/statements: "my tracker is slow" describes, it doesn't build. */
const STATE_RE = /\b(is|are|was|were|has|have|had)\b|\b(broken|slow|ugly|clunky|confusing)\b/;

/** A question is a question, even when it mentions building something. */
const QUESTION_RE =
  /^\s*(how|why|what|when|where|which|who|is|are|was|can|could|should|would|do|does|did|tell me|explain|any)\b|[?]\s*$/;

/** "can you make…", "could you build…" are REQUESTS, not questions. */
const REQUEST_RE = /^\s*(can|could|would|will)\s+(you|u|we|my|someone|somebody)\b/;

/**
 * Detects requests to BUILD a usable artifact — an interactive tool
 * (calculator, tracker, planner…) OR a website / web app / landing page —
 * and returns the original text as the build spec, or null if this is not
 * a build request. Used as the deterministic pre-check before the LLM router.
 *
 * It is intentionally three-layered so that ANY way of describing an idea
 * reaches the builder instead of being answered with advice:
 *  1. explicit intent ("build me…", "I need…", "can you make…") + a buildable
 *     object, a vague object ("something that…"), or a job-to-be-done verb;
 *  2. a buildable object plus a job-to-be-done verb, with no intent verb at all
 *     ("invoice generator that logs every payment");
 *  3. a bare noun phrase — no auxiliary verb, no question mark, short ("tip
 *     splitter for team lunches").
 *
 * Advice, copywriting, questions, and business-outcome wishes are excluded
 * first so ordinary chat keeps working.
 */
export function isBuildRequest(text: string): string | null {
  const t = text.toLowerCase().trim();
  if (!t) return null;

  const object = BUILDABLE_OBJECT_RE.test(t);
  const vague = VAGUE_OBJECT_RE.test(t);
  const action = BUILD_ACTION_RE.test(t);
  const strongIntent =
    /\b(build|make|create|generate|design|code|develop|set up|put together|scaffold|launch)\b/.test(
      t,
    );
  const isQuestion = QUESTION_RE.test(t) && !REQUEST_RE.test(t);
  // "I have an idea for a quiz app" is a build request, not a statement about
  // an existing thing, so first-person wanting is stripped before the check.
  const describesExistingThing = STATE_RE.test(
    t.replace(/\b(?:i|we)\s+(have|want|need|would like)\b/g, ""),
  );

  // Copywriting and business-outcome wishes are never build orders, even when
  // they contain a build verb ("build me landing page copy").
  if (WRITING_RE.test(t)) return null;
  if (OUTCOME_RE.test(t)) return null;

  // An explicit "build a/an X" wins over advice keywords elsewhere in the
  // sentence ("research the best tips calculator UX and build it").
  if (strongIntent && (object || vague) && !isQuestion) return text;

  // Everything below is ambiguous territory: advice, questions, and chat.
  if (ADVICE_RE.test(t)) return null;
  if (isQuestion) return null;

  // Layer 1: stated intent + something buildable.
  if (BUILD_INTENT_RE.test(t) && (object || vague || action)) return text;

  // Layer 2: no verb, but a concrete artifact + what it must do.
  if (!describesExistingThing && object && action) return text;

  // Layer 3: bare noun phrase ("tip splitter for team lunches").
  if (
    !describesExistingThing &&
    !/[?.!]/.test(t) &&
    t.length <= 60 &&
    (object || vague)
  ) {
    return text;
  }

  return null;
}

/**
 * Detects requests to MODIFY or EXTEND an artifact that already exists in the
 * conversation ("add products to it", "make it dark mode", "improve it",
 * "it's empty, build it with some products"). Returns the text as a revision
 * spec, or null. Only meaningful when an artifact actually exists — callers
 * must check that separately, since this function sees text alone.
 *
 * Guards against ordinary chat: questions ("how do I add a domain to my
 * site?") and artifact-mentioning advice requests ("plan a website redesign
 * budget") stay null because they lack a direct pronoun/definite-article
 * anchor on the artifact.
 */
export function isRevisionRequest(text: string): string | null {
  const t = text.toLowerCase().trim();
  if (!t) return null;
  // Questions about artifacts are chat, not revision commands.
  if (
    /\b(how (do|can|to|should)|why (does|is|do)|what (is|are|should)|when (should|can)|where (can|do)|who (can|should))\b/.test(
      t,
    )
  ) {
    return null;
  }
  const hasChangeVerb =
    /\b(add|include|insert|change|swap|update|improve|enhance|fix|edit|modify|remove|delete|restyle|redesign|customi[sz]e|tweak|adjust|populate|fill|extend|build|make)\b/.test(
      t,
    );
  if (!hasChangeVerb) return null;
  // Business-outcome words mean advice, not a UI edit ("make my app profitable").
  if (/\b(profit(able)?|revenue|conversion rate|seo|traffic|ranking|marketing|sales)\b/.test(t)) {
    return null;
  }
  // Planning/strategy phrasing is advice, even when it mentions the artifact
  // ("help me plan a website redesign budget" — the object is a budget).
  if (/\b(help me plan|plan(ning)? (a|the|my|our|your|for)|planned)\b/.test(t)) {
    return null;
  }
  // Anchor: a pronoun/definite reference to the artifact, its parts, or its
  // content ("add a tip field", "change the color", "populate the table").
  const anchored =
    /\b(it|this|that|them|those|these|more|empty|blank|missing|nothing|tool|site|page|app|website|web|dashboard|tracker|calculator|generator|planner|form|game|portfolio|artifact|color|colour|font|button|header|footer|table|row|card|title|logo|menu|section|image|icon|price|background|theme|style|layout|products?|items?|entries|rows|data|field)\b/.test(
      t,
    );
  return anchored ? text : null;
}

/**
 * Detects a request for a BRAND-NEW artifact, as opposed to a revision of one
 * that already exists in the chat: "build me a tip calculator" right after
 * building a store must create a NEW tool, not edit the store. Callers use
 * this together with a hasArtifact check; without an existing artifact every
 * build is trivially fresh.
 *
 * Rule of thumb: if the text points back at what exists ("it", "this", "the
 * tool", "my site", "existing", …) it is a revision UNLESS it explicitly
 * introduces a new artifact ("also build a landing page for my bakery") with
 * no edit verbs in play. Relative-clause "that" ("a calculator that shows
 * days left") is deliberately NOT treated as a back-reference.
 */
export function isFreshBuildRequest(text: string): boolean {
  const t = text.toLowerCase().trim();
  if (!t) return false;
  // Back-references to an existing artifact push toward "revise".
  const refersToExisting =
    /\b(it|this|these|those|the|my|our|current|existing|same|previous|earlier)\b/.test(
      t,
    );
  if (!refersToExisting) return true;
  // ...but an explicit "build a/an X" naming a NEW artifact (with no edit
  // verbs anywhere) still means a fresh build, even inside a chat that
  // already has one.
  const introducesNewArtifact =
    /\b(build|make|create|generate|design|code|develop)\s+(me\s+)?(a|an|another|one more)\b/.test(
      t,
    );
  if (!introducesNewArtifact) return false;
  const editVerb =
    /\b(add|include|insert|change|swap|update|improve|enhance|fix|edit|modify|remove|delete|restyle|redesign|customi[sz]e|tweak|adjust|populate|fill|extend)\b/.test(
      t,
    );
  return !editVerb;
}

/**
 * Last-resort escalation used after an answer was produced. True when the
 * reply clearly substituted CODE for an artifact (a full HTML document or a
 * wall of fenced code), or when the user asked for something unnamed
 * ("I want something that…") — in both cases Forje should build the thing
 * instead of handing back source code and advice.
 *
 * Pure string analysis so the decision is unit-testable.
 */
export function shouldBuildInstead(userText: string, answer: string): boolean {
  const u = userText.toLowerCase().trim();
  const a = answer ?? "";
  if (!u) return false;
  // The model built the page but forgot to ship it as an artifact.
  if (/<!DOCTYPE\s+html/i.test(a)) return true;
  // Substantial code pasted into chat where a runnable tool was expected.
  if (/```[\s\S]{500,}?```/.test(a)) return true;
  // "I want something that tracks…" — an unnamed artifact is still an artifact.
  if (
    /\b(i want|i need|i'd like|can you|could you|would you|give me|show me|build|make|create|design|develop)\b/.test(
      u,
    ) &&
    /\b(something|anything|a tool|an app|a site|a page|a system|a widget|a dashboard)\b/.test(
      u,
    ) &&
    !/\b(tips?|advice|advise|explain|recommend|suggest|why|how (do|can|should))\b/.test(u)
  ) {
    return true;
  }
  return false;
}

/**
 * Detects intent to LEARN or RESEARCH a domain from the live web, rather than
 * answer from existing knowledge. When paired with a build request this
 * becomes "learn it from the web, then build it": Forje researches the domain,
 * distills a reusable skill from what it found, and grounds the generated
 * artifact in that freshly learned know-how.
 */
export function impliesLearning(text: string): boolean {
  const t = text.toLowerCase();
  return /\b(learn|research|study|look ?up|search (the )?(web|online)|browse (the )?web|find out|self-?teach|teach (yourself|itself)|brush up|best practices?|industry standards?|how (do|should) (i|you|people|businesses|others))\b/.test(
    t,
  );
}
