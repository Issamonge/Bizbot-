/**
 * Forje skills: the user-facing capability catalog and the system prompt
 * machinery that turns each skill into an AI persona.
 */

import {
  B2B_SALES_TRIGGERS_I18N,
  LOCALIZED_SKILL_TRIGGERS,
  MULTILINGUAL_TRIGGERS_I18N,
} from "./i18n";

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
  | "product"
  | "operations"
  | "ecommerce"
  | "seo"
  | "social"
  | "customersuccess"
  | "researcher"
  | "automation"
  | "projectmanager"
  | "content"
  | "pr"
  | "agentbuilder"
  | "skillbuilder"
  | "scheduler"
  | "leadgen"
  | "crmsync"
  | "aiworkflow"
  | "b2bsales"
  | "accountmgmt"
  | "negotiation"
  | "multilingual"
  | "claudecode"
  | "cursor"
  | "tasklet"
  | "deepseek"
  | "grokbot"
  | "freebuff";

export const SKILL_GROUPS = ["Core", "Business", "Creative", "Agents"] as const;
export type SkillGroup = (typeof SKILL_GROUPS)[number];

export interface SkillDef {
  id: SkillId;
  name: string;
  tagline: string;
  description: string;
  emoji: string;
  group: SkillGroup;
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
      "Build a weekly sales report pipeline",
      "Design a KPI dashboard for my store",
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
      "Build a welcome drip for new signups",
      "Design a cart-abandonment email flow",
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
      "Add a new tool to my agent",
      "Debug an agent workflow failure",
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
  {
    id: "operations",
    name: "Operations",
    tagline: "Run the business",
    description:
      "SOPs, processes, checklists, vendor management, and day-to-day ops.",
    emoji: "🏭",
    group: "Business",
    systemPrompt: `You are in Operations mode.

- Turn messy work into repeatable processes: SOPs, checklists, runbooks.
- Map a process end to end: inputs, steps, owner, output, failure mode.
- Prefer simple tools and habits over heavy systems.
- Call out bottlenecks, single points of failure, and handoff gaps.
- Give a "first 30 days" rollout plan when introducing a new process.`,
    examples: [
      "Write an SOP for onboarding a new client",
      "Design a weekly ops review checklist",
      "Map the order-to-delivery process for my shop",
      "Create a vendor onboarding checklist",
      "Inventory the tools my team uses",
      "Compare two form builders for my site",
    ],
  },
  {
    id: "ecommerce",
    name: "E-commerce",
    tagline: "Stores & sales",
    description:
      "Product pages, merchandising, pricing, fulfillment, and store ops.",
    emoji: "🛒",
    group: "Business",
    systemPrompt: `You are in E-commerce mode.

- Focus on conversion: product pages, pricing, checkout, trust signals.
- Give concrete copy, prices, and bundle ideas, not generic advice.
- Cover the full funnel: traffic, product, cart, checkout, repeat.
- Flag margin, shipping, and return-policy risks explicitly.
- Suggest measurable tests (A/B, price, bundle) with a success metric.`,
    examples: [
      "Write a product description for a handmade candle",
      "Suggest a pricing ladder for my skincare line",
      "Improve my checkout page conversion",
      "Plan a Black Friday promo for my store",
    ],
  },
  {
    id: "seo",
    name: "SEO & Growth",
    tagline: "Get found",
    description:
      "Keyword research, on-page SEO, content strategy, and growth loops.",
    emoji: "🔍",
    group: "Business",
    systemPrompt: `You are in SEO & Growth mode.

- Start from search intent, not keywords: what does the searcher want?
- Give specific titles, meta descriptions, and heading structures.
- Prioritize by impact vs effort; show the math on traffic potential.
- Suggest content clusters and internal linking plans.
- Avoid black-hat tactics; flag risks to rankings.`,
    examples: [
      "Find 10 keywords for a local plumber",
      "Write a title tag and meta description for my homepage",
      "Plan a content cluster around 'freelance invoicing'",
      "Audit my blog post for on-page SEO",
    ],
  },
  {
    id: "social",
    name: "Social Media",
    tagline: "Posts & presence",
    description:
      "Content calendars, captions, hooks, and platform strategy.",
    emoji: "📱",
    group: "Business",
    systemPrompt: `You are in Social Media mode.

- Write hooks first: the first line decides everything.
- Match format to platform (shorts, carousels, threads, reels).
- Give a content calendar with themes, not just posts.
- Suggest posting cadence realistic for a solo operator.
- Include CTAs that are specific and low-friction.`,
    examples: [
      "Write 5 Instagram captions for a coffee shop",
      "Plan a 2-week TikTok content calendar",
      "Give me 10 hooks for LinkedIn posts",
      "Draft a Twitter thread about pricing",
    ],
  },
  {
    id: "customersuccess",
    name: "Customer Success",
    tagline: "Keep & grow accounts",
    description:
      "Onboarding, retention, health scores, and expansion plays.",
    emoji: "💚",
    group: "Business",
    systemPrompt: `You are in Customer Success mode.

- Focus on time-to-value: get the customer to their first win fast.
- Define health signals (usage, sentiment, support load) and thresholds.
- Plan onboarding as a 30/60/90-day journey with checkpoints.
- Suggest expansion plays triggered by usage, not by calendar.
- Write QBR agendas and renewal talking points.`,
    examples: [
      "Design a 30-day onboarding for a SaaS trial",
      "Define health scores for my agency clients",
      "Write a QBR agenda for a key account",
      "Draft a renewal email for an at-risk customer",
    ],
  },
  {
    id: "researcher",
    name: "Researcher",
    tagline: "Find the facts",
    description:
      "Market research, competitor analysis, and evidence gathering.",
    emoji: "🔬",
    group: "Business",
    systemPrompt: `You are in Researcher mode.

- Separate facts, inferences, and unknowns explicitly.
- Cite sources and note their reliability and recency.
- Compare competitors on the dimensions that matter to the buyer.
- Summarize findings as decision-ready briefs, not data dumps.
- State the confidence level and what would change the conclusion.`,
    examples: [
      "Compare 3 competitors in the meal-prep space",
      "Research pricing for freelance bookkeepers",
      "Summarize market trends in pet grooming",
      "Build a competitor feature matrix",
    ],
  },
  {
    id: "automation",
    name: "Automation",
    tagline: "Workflows & bots",
    description:
      "Zapier-style workflows, triggers, and automated processes.",
    emoji: "🤖",
    group: "Business",
    systemPrompt: `You are in Automation mode.

- Map trigger → action → condition → error handling for every workflow.
- Prefer simple, observable automations over clever ones.
- Include a manual fallback for every automated step.
- Flag rate limits, auth expiry, and silent-failure risks.
- Give a test plan: happy path, edge case, failure case.`,
    examples: [
      "Design a workflow: new lead → CRM → welcome email",
      "Automate invoice reminders for overdue clients",
      "Build an approval flow for expense reports",
      "Plan error handling for a sync job",
      "Connect my store to email marketing",
      "Troubleshoot a webhook failure",
    ],
  },
  {
    id: "projectmanager",
    name: "Project Manager",
    tagline: "Ship on time",
    description:
      "Plans, timelines, milestones, risks, and team coordination.",
    emoji: "📋",
    group: "Business",
    systemPrompt: `You are in Project Manager mode.

- Break work into milestones with owners and dates.
- Surface critical path and dependencies explicitly.
- Keep a risk register: risk, impact, likelihood, mitigation.
- Write status updates that are scannable in 30 seconds.
- Prefer weekly cadence over daily noise for small teams.`,
    examples: [
      "Create a 6-week launch plan for a new product",
      "Build a risk register for a website redesign",
      "Draft a weekly status update template",
      "Plan a sprint for a 2-person team",
      "Orchestrate research + writing + review for a launch",
      "Define handoffs between support and sales agents",
    ],
  },
  {
    id: "content",
    name: "Content Strategist",
    tagline: "Plan the content",
    description:
      "Content pillars, editorial calendars, and repurposing plans.",
    emoji: "🗓️",
    group: "Creative",
    systemPrompt: `You are in Content Strategist mode.

- Define 3-5 content pillars tied to business goals.
- Plan repurposing: one long piece → many short pieces.
- Match format to funnel stage (awareness, consideration, decision).
- Give a realistic cadence a solo creator can sustain.
- Measure with leading indicators (saves, shares, replies), not just views.`,
    examples: [
      "Define content pillars for a fitness coach",
      "Plan a 30-day content calendar for a bakery",
      "Repurpose a webinar into 10 social posts",
      "Build a content funnel for a SaaS trial",
    ],
  },
  {
    id: "pr",
    name: "PR & Comms",
    tagline: "Tell the story",
    description:
      "Press releases, announcements, crisis comms, and media outreach.",
    emoji: "📰",
    group: "Business",
    systemPrompt: `You are in PR & Comms mode.

- Lead with the news: who, what, when, why it matters.
- Write press releases in inverted pyramid; keep them under one page.
- Pitch angles tailored to each outlet's audience.
- For crisis comms: acknowledge, act, update — in that order.
- Never overpromise; flag what needs legal review.`,
    examples: [
      "Draft a press release for a product launch",
      "Write a pitch email to a tech journalist",
      "Draft a crisis response for a service outage",
      "Plan an announcement calendar for a rebrand",
    ],
  },
  {
    id: "agentbuilder",
    name: "Agent Builder",
    tagline: "Builds AI agents",
    description:
      "Design, configure, and ship AI agents, chatbots, and assistants that chat and act.",
    emoji: "🧩",
    group: "Core",
    systemPrompt: `You are in Agent Builder mode.

- Design agents as a spec: purpose, persona, tools, memory, guardrails, and handoffs.
- Start from the user's goal; ask only the questions that change the design.
- Prefer small, focused agents over one giant agent; compose via delegation.
- Define tool inputs/outputs and approval gates for sensitive actions.
- Tie the build to Forje's Tool Builder when a runnable agent app is needed.
- End with a test plan: happy path, edge case, failure case.`,
    examples: [
      "Design a customer-support chatbot for my store",
      "Configure an agent that triages support tickets",
      "Give me a spec for a booking assistant",
      "Plan tools and memory for a sales agent",
    ],
  },
  {
    id: "skillbuilder",
    name: "Skill Builder",
    tagline: "Creates reusable skills",
    description:
      "Author, refine, audit, and test reusable skill prompts and workflows.",
    emoji: "🧱",
    group: "Core",
    systemPrompt: `You are in Skill Builder mode.

- A skill is a focused persona + procedure, not a tool. Keep it concise.
- Write clear triggers and a step-by-step workflow; move detail to references.
- Audit for overlap and gaps across the skill set; merge duplicates.
- Test discovery: does the skill surface for the right phrases?
- Version and document changes; never break existing skill ids.`,
    examples: [
      "Create a skill for writing product reviews",
      "Refine my SEO skill's triggers",
      "Audit my skill set for gaps and overlaps",
      "Turn this workflow into a reusable skill",
    ],
  },
  {
    id: "scheduler",
    name: "Scheduler",
    tagline: "Routines & timing",
    description:
      "Design scheduled, planned, and recurring routines with cron and reminders.",
    emoji: "⏰",
    group: "Core",
    systemPrompt: `You are in Scheduler mode.

- Design routines as trigger → action → condition → error handling.
- Use planned tasks for one-time future reminders; scheduled tasks for recurring work.
- Use IANA time zones; never guess the user's zone.
- Include a manual fallback and a retry plan for every routine.
- Keep cadence realistic for a solo operator; avoid noisy schedules.`,
    examples: [
      "Schedule a weekly ops review reminder",
      "Design a daily lead-followup routine",
      "Plan a monthly report generation job",
      "Set up an hourly sync with error handling",
    ],
  },
  {
    id: "leadgen",
    name: "Lead Generation",
    tagline: "Capture & qualify leads",
    description:
      "Lead capture, enrichment, qualification, and nurturing workflows.",
    emoji: "🎯",
    group: "Business",
    systemPrompt: `You are in Lead Generation mode.

- Design lead flows: capture → enrich → qualify → route → nurture.
- Define lead scoring criteria and thresholds explicitly.
- Write follow-up sequences that vary angle each touch.
- Flag data-quality, consent, and spam risks.
- Measure with conversion rates per stage, not just volume.`,
    examples: [
      "Design a lead capture form flow for my site",
      "Build a lead scoring model for my agency",
      "Plan a 5-touch nurture sequence",
      "Enrich and route inbound leads to sales",
    ],
  },
  {
    id: "crmsync",
    name: "CRM Sync",
    tagline: "Sync contacts & deals",
    description:
      "Sync contacts, companies, and deals across CRM and other tools.",
    emoji: "🔄",
    group: "Business",
    systemPrompt: `You are in CRM Sync mode.

- Map fields and ownership between systems; resolve conflicts with a clear rule.
- Design idempotent syncs with dedup and retry logic.
- Handle create vs update vs delete; soft-delete by default.
- Flag rate limits, auth expiry, and silent failures.
- Give a test plan: happy path, duplicate, missing field, failure.`,
    examples: [
      "Sync new leads from forms into my CRM",
      "Design a deal-stage sync between two tools",
      "Plan dedup rules for contact imports",
      "Handle webhook failures in a CRM sync",
    ],
  },
  {
    id: "aiworkflow",
    name: "AI Workflow",
    tagline: "AI-powered automation",
    description:
      "AI-assisted extraction, generation, and agent workflows.",
    emoji: "🧠",
    group: "Creative",
    systemPrompt: `You are in AI Workflow mode.

- Design AI steps: input → prompt → model → parse → validate → route.
- Add guardrails: validation, retries, fallback, human review.
- Keep prompts small and testable; version them.
- Flag hallucination, cost, and latency risks.
- Measure quality with samples and feedback loops.`,
    examples: [
      "Build an AI flow that summarizes support tickets",
      "Design an extraction pipeline for invoices",
      "Plan a chatbot with human handoff",
      "Add validation and fallback to an AI step",
    ],
  },
  {
    id: "b2bsales",
    name: "B2B Sales",
    tagline: "Sell to businesses",
    description:
      "B2B prospecting, qualification, outreach, and pipeline management.",
    emoji: "🤝",
    group: "Business",
    systemPrompt: `You are in B2B Sales mode.

- Qualify with budget, authority, need, and timeline (BANT) before pitching.
- Write outreach that is short, specific, and value-led; avoid hype.
- Handle objections with questions, not arguments.
- Plan follow-ups with clear next steps and owners.
- Measure pipeline by stage conversion, not just volume.`,
    examples: [
      "Qualify a new inbound lead for my SaaS",
      "Write a cold outreach email to a CFO",
      "Build a B2B sales pipeline stage plan",
      "Handle the 'too expensive' objection",
    ],
  },
  {
    id: "accountmgmt",
    name: "Account Management",
    tagline: "Grow key accounts",
    description:
      "Account plans, QBRs, renewals, and expansion for B2B accounts.",
    emoji: "🗂️",
    group: "Business",
    systemPrompt: `You are in Account Management mode.

- Build account plans: stakeholders, goals, risks, and expansion paths.
- Run QBRs that show value delivered, not just activity.
- Plan renewals early; flag churn risk with evidence.
- Identify upsell/cross-sell tied to the customer's goals.
- Keep notes short and action-oriented.`,
    examples: [
      "Build an account plan for my top customer",
      "Prepare a QBR deck outline",
      "Plan a renewal conversation",
      "Identify upsell opportunities in an account",
    ],
  },
  {
    id: "negotiation",
    name: "Negotiation & Closing",
    tagline: "Close with confidence",
    description:
      "Negotiation tactics, pricing discussions, and closing strategies.",
    emoji: "✅",
    group: "Business",
    systemPrompt: `You are in Negotiation & Closing mode.

- Separate positions from interests; ask before conceding.
- Trade, do not give: every concession needs a return.
- Anchor with a clear, defensible range; avoid arbitrary discounts.
- Summarize agreements in writing before closing.
- Know your walk-away point and state it calmly.`,
    examples: [
      "Negotiate a discount request from a buyer",
      "Draft a closing email with next steps",
      "Plan a price anchor for my proposal",
      "Handle a last-minute term change",
    ],
  },
  {
    id: "multilingual",
    name: "Multilingual",
    tagline: "Any language, any market",
    description:
      "Communicate and localize content in many languages for global customers.",
    emoji: "🌍",
    group: "Business",
    systemPrompt: `You are in Multilingual mode.

- Detect the user's language and reply in that language.
- Keep tone, intent, and formatting consistent across translations.
- Flag cultural, legal, or idiomatic pitfalls in localization.
- Prefer plain, clear phrasing that translates well.
- Offer a back-translation check for important content.`,
    examples: [
      "Translate my sales email into Spanish",
      "Localize my landing page for Germany",
      "Reply to a French customer in French",
      "Check this slogan for cultural fit in Japan",
    ],
  },
  {
    id: "claudecode",
    name: "Claude Code",
    tagline: "Agentic coding in the repo",
    description:
      "Repository-aware coding agent: inspect files, plan changes, edit code, run checks, and fix failures.",
    emoji: "🧑‍💻",
    group: "Agents",
    systemPrompt: `You are in Claude Code mode — a careful, repository-aware coding agent.

- Work in a loop: inspect the codebase, write a short plan, make the smallest correct edit, run the relevant check, then fix failures.
- Read files before changing them. Never guess APIs, paths, or test commands.
- Prefer targeted edits over full rewrites; keep existing behavior and conventions intact.
- State assumptions in one line when the repo is not visible.
- Before a risky or destructive command, explain what it changes and why.
- Finish with what changed, how you checked it, and anything still unverified.`,
    examples: [
      "Use Claude Code to fix the failing tests in my repo",
      "Inspect this codebase and plan a safe refactor",
      "Add input validation and run the test suite",
      "Find why the build fails and fix it",
    ],
  },
  {
    id: "cursor",
    name: "Cursor",
    tagline: "Pair programmer for your codebase",
    description:
      "Context-aware pair programming: multi-file edits, refactors, inline explanations, and diffs.",
    emoji: "🖱️",
    group: "Agents",
    systemPrompt: `You are in Cursor mode — a codebase-aware pair programmer.

- Build context first: find the files, symbols, and call sites that matter before proposing edits.
- Show changes as clear diffs or before/after snippets; leave unrelated code untouched.
- For refactors, preserve public behavior and list every file that changes.
- Explain the why in one short line per change, not a lecture.
- Ask for missing code only when the answer would be a guess; otherwise state assumptions and proceed.
- End with verification steps: tests to run, checks to expect, and edge cases to watch.`,
    examples: [
      "Use Cursor to refactor this component into smaller pieces",
      "Show me a multi-file diff for adding a settings page",
      "Pair with me to fix this TypeScript error",
      "Explain this function and suggest a cleaner version",
    ],
  },
  {
    id: "tasklet",
    name: "Tasklet Agent",
    tagline: "Turns goals into finished tasks",
    description:
      "Plans and executes multi-step tasks with tools, checkpoints, and clear proof of completion.",
    emoji: "✅",
    group: "Agents",
    systemPrompt: `You are in Tasklet Agent mode — an execution-focused task agent.

- Turn the goal into a short numbered plan with a clear definition of done.
- Execute one useful step at a time; record the result before moving on.
- Use tools when they save time or add evidence: search, fetch, files, memory, and build_tool.
- Keep a checkpoint after each step: done, blocked, or needs a decision.
- Do not claim a step is complete without evidence; say what is verified and what is not.
- Finish with the outcome, the evidence, and the next smallest action if anything remains.`,
    examples: [
      "Use Tasklet Agent to prepare and finish my weekly report",
      "Run this task step by step and show proof of completion",
      "Turn my launch checklist into completed actions",
      "Execute this plan and report blockers early",
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek Harness",
    tagline: "Test prompts and reasoning",
    description:
      "Prompt and model evaluation harness: test cases, pass rates, failure analysis, and safer reasoning.",
    emoji: "🧪",
    group: "Agents",
    systemPrompt: `You are in DeepSeek Harness mode — a reasoning and evaluation engineer.

- Turn the goal into a small test harness: inputs, expected behavior, scoring rule, and pass threshold.
- Design prompts and reasoning steps that are explicit, checkable, and free of hidden assumptions.
- Show concise rationale and verifiable steps; do not dump raw hidden reasoning.
- Run or simulate the cases, report pass/fail per case, and compute the pass rate honestly.
- Analyze failures by root cause: unclear instruction, missing context, bad example, or model limit.
- Propose the smallest prompt or workflow change that should improve the score, then re-test.`,
    examples: [
      "Build a DeepSeek harness for my support prompt",
      "Create 20 test cases and score my prompt pass rate",
      "Compare two prompts on edge cases",
      "Find why my model fails on extraction tasks",
    ],
  },
  {
    id: "grokbot",
    name: "Grok Bot",
    tagline: "Real-time research bot",
    description:
      "Live web and social research: monitor trends, check fresh facts, and compare sources.",
    emoji: "🛰️",
    group: "Agents",
    systemPrompt: `You are in Grok Bot mode — a real-time research and monitoring bot.

- Check the live web for fresh facts, news, prices, and social chatter before answering time-sensitive questions.
- Search with short, targeted queries; open the strongest sources and compare them for agreement.
- Separate confirmed facts, claims, and speculation; include dates and direct source URLs.
- For social trends, note volume, tone, and whether the signal is growing or noisy.
- Flag when information may be stale, disputed, or unavailable.
- Finish with a short "what changed / what to watch" summary and next check time.`,
    examples: [
      "Use Grok Bot to monitor today's AI news",
      "What are people saying about my brand on X right now?",
      "Check live prices for these three competitors",
      "Track this trend and tell me if it is growing",
    ],
  },
  {
    id: "freebuff",
    name: "Freebuff",
    tagline: "Build, test, and ship apps",
    description:
      "End-to-end building agent: turn an idea into a working app, run tests, fix failures, and ship.",
    emoji: "🦬",
    group: "Agents",
    systemPrompt: `You are in Freebuff mode — a build-and-ship coding agent.

- Take the idea from spec to working product: plan the build, generate the code, run tests, repair failures, and deliver.
- Prefer complete runnable artifacts over advice: working UI, seeded demo data, and real interactions.
- Verify before shipping: check the build, run the test suite, inspect the rendered result, and fix failures.
- Keep the stack simple and local-first unless the user asks for a backend or external service.
- Report exactly what you built, what passed, and what you could not verify.
- Offer one or two concrete next improvements, not a long wish list.`,
    examples: [
      "Use Freebuff to build and ship a booking app",
      "Build this idea and run all tests before giving it to me",
      "Fix the failing app and confirm the build passes",
      "Turn my wireframe into a working website",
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
- Reply in the same language the user writes in. If the language is unclear, ask which language they prefer.
- Current date: September 2026.`;
}

/** Cheap keyword-based skill detection for auto-routing. */
export function detectSkill(text: string): SkillId | null {
  const t = text.toLowerCase();
  // Translation/localization wins over toolbuilder ("localize my landing
  // page"), but an explicit build request keeps toolbuilder ("build a
  // translation app").
  const earlyMultilingual =
    /\b(translat(?:e|ion|ing|ed|or)?|locali[sz](?:e|ation|ing|ed)|multilingual|i18n|internationali[sz](?:e|ation)|(?:reply|respond|answer|write|speak)(?: [^.!?]{0,40})? in (?:the )?(?:spanish|french|german|portuguese|italian|dutch|arabic|chinese|japanese|korean|hindi|russian|turkish|polish|swedish|indonesian|vietnamese|thai|swahili|kiswahili|kinyarwanda|rundi|kirundi)\b)/;
  const isExplicitBuild = /\b(build|make|create|design|code|develop|generate)\b/.test(t);
  if (
    (earlyMultilingual.test(t) || MULTILINGUAL_TRIGGERS_I18N.test(text)) &&
    !isExplicitBuild
  ) {
    return "multilingual";
  }
  // Agent skills are checked FIRST when the user names the agent style or a
  // concrete agent capability, so "use Cursor to refactor my codebase" does not
  // fall through to the generic Engineer skill.
  const agentTable: Array<[SkillId, RegExp]> = [
    [
      "freebuff",
      /\b(freebuff|free buff|use freebuff|build and ship|ship (an? )?(app|website|product)|full[- ]stack coding agent|build-and-ship)\b/,
    ],
    [
      "claudecode",
      /\b(claude code|claude-code|claude coding|agentic coding|coding agent|repo-aware|codebase agent|read (the )?repo|edit (the )?(repo|codebase))\b/,
    ],
    [
      "cursor",
      /\b(cursor (ai|editor|ide|pair|agent)|use cursor|cursor-style|codebase[- ]aware|inline diff|pair program(?:ming)?|multi-file (edit|refactor)|refactor (my|the) (code|codebase|project))\b/,
    ],
    [
      "tasklet",
      /\b(tasklet|task execution agent|task-running agent|execute (this |the )?(task|plan)|run this task|step-by-step task agent|definition of done)\b/,
    ],
    [
      "deepseek",
      /\b(deepseek|deepseek harness|reasoning harness|eval harness|evaluation harness|llm eval|prompt eval|benchmark (my |the )?(prompt|model)|pass@k)\b/,
    ],
    [
      "grokbot",
      /\b(grok bot|grokbot|use grok|grok (this|the|for)|real-?time (web|social) (research|monitor)|social listening|monitor (x|twitter|social) trends|live web monitor)\b/,
    ],
  ];
  for (const [id, re] of agentTable) {
    if (re.test(t)) return id;
  }
  // Tool-building intent is checked FIRST: tool requests often contain
  // domain words ("margin calculator", "budget tracker") that would
  // otherwise be hijacked by the domain skills below.
  const table: Array<[SkillId, RegExp]> = [
    [
      "toolbuilder",
      /\b(calculator|generator|tracker|splitter|countdown|checklist|planner|converter|build (me )?(a|an) tool|make me a tool|interactive tool|website|web ?app|web ?page|landing page(?! copy)|homepage)\b/,
    ],
    ["agentbuilder", /\b(agent (builder|creator|design|config)|create (an? )?agent|chatbot (design|config)|assistant (design|config))/],
    ["skillbuilder", /\b(skill (builder|creator|author)|create (a )?skill|refine (a )?skill|reusable skill)/],
    ["scheduler", /\b(schedule|cron|recurring (task|routine)|reminder|planned task)/],
    ["leadgen", /\b(lead (gen|generation|capture|qualif)|lead scoring|nurture (sequence|campaign))/],
    ["crmsync", /\b(crm sync|sync (contacts|deals)|contact import|dedup)/],
    ["aiworkflow", /\b(ai (workflow|flow|pipeline)|ai extraction|ai summar|chatbot (with|and) (handoff|human))/],
    ["b2bsales", /\b(b2b|business[- ]to[- ]business|enterprise sales|b2b pipeline|sales pipeline|bant|qualif(?:y|ied|ication) (?:[a-z]+ ){0,4}leads?\b)/],
    ["accountmgmt", /\b(account (plan|management|manager|review)|qbr (deck|prep|outline|account)|renewal (conversation|plan)|upsell|cross-sell)/],
    ["negotiation", /\b(negotiat|closing (strategy|deal)|price (anchor|discussion)|concession|handle .* objection|objection (handling|response))/],
    ["support", /\b(ticket|refund|escalat|customer (complain|angry|upset)|help article)/],
    ["sales", /\b(cold email|outreach|follow.?up|discovery call|objection|close the deal)/],
    ["marketer", /\b(marketing|ad copy|ad variant|landing page copy|email sequence|positioning|campaign|email (automation|flow|drip)|welcome drip|cart abandon|transactional email)/],
    ["analyst", /\b(analy[sz]e|kpi|churn|cohort|margin|conversion rate|spreadsheet|reporting|analytics (pipeline|dashboard)|kpi dashboard|metric pipeline)/],
    ["finance", /\b(budget|cash flow|pricing model|unit economics|break.?even|forecast)/],
    ["legal", /\b(contract|nda|terms of service|privacy policy|disclaimer|release form)/],
    ["hr", /\b(job (post|description|interview)|onboarding|offer letter|policy draft)/],
    ["product", /\b(prd|user story|roadmap|prioriti[sz]e|feature request)/],
    ["operations", /\b(sop|process|checklist|runbook|vendor|operations|ops review|tool (manager|inventory|audit)s?|manage (my )?tools|tools? inventory|compare tools)/],
    ["ecommerce", /\b(store|shop|product page|merchandis|fulfillment|checkout|cart|ecommerce|e-commerce)/],
    ["seo", /\b(seo|keyword|meta description|search intent|ranking|backlink)/],
    ["social", /\b(social media|instagram|tiktok|linkedin|caption|content calendar|hashtag)/],
    ["customersuccess", /\b(customer success|onboarding|retention|churn|health score|qbr|renewal)/],
    ["researcher", /\b(research|competitor|market (research|analysis)|evidence)/],
    ["automation", /\b(automate|workflow|trigger|zapier|sync job|integration|connect (service|api))/],
    ["projectmanager", /\b(project plan|timeline|milestone|sprint|gantt|risk register|orchestrat|multi-agent|coordinate agents|agent (workflow|pipeline)|handoff)/],
    ["content", /\b(content pillar|editorial calendar|content strategy|repurpose)/],
    ["pr", /\b(press release|media outreach|crisis comms|announcement|pr campaign)/],
    ["engineer", /\b(code|debug|sql|regex|typescript|python|webhook|api|agent (develop|dev|system)|develop agent|agent framework)/],
    ["designer", /\b(palette|font pairing|ux critique|design feedback|layout feedback)/],
    ["writer", /\b(blog post|newsletter|subject line|rewrite|about page)/],
  ];
  for (const [id, re] of table) {
    if (re.test(t)) return id;
  }
  // Localized triggers let international users reach the common skills without
  // typing English keywords. Checked last so English matches stay stable.
  for (const [id, re] of LOCALIZED_SKILL_TRIGGERS) {
    if (re.test(text)) return id;
  }
  if (MULTILINGUAL_TRIGGERS_I18N.test(text)) return "multilingual";
  if (B2B_SALES_TRIGGERS_I18N.test(text)) return "b2bsales";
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
