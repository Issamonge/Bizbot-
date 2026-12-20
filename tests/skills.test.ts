import { describe, expect, test } from "bun:test";
import {
  SKILLS,
  SKILL_GROUPS,
  getSkill,
  buildSkillSystemPrompt,
  detectSkill,
  deriveTitle,
  impliesLearning,
  isBuildRequest,
  isFreshBuildRequest,
  isRevisionRequest,
  shouldBuildInstead,
  type SkillId,
} from "../src/lib/skills";
import {
  cleanAssistantText,
  stripHtmlDocuments,
} from "../src/lib/assistantText";
import {
  detectLanguage,
  LOCALIZED_SKILL_TRIGGERS,
  SUPPORTED_LANGUAGES,
} from "../src/lib/i18n";

describe("i18n", () => {
  test("detects the user's language from scripts and common words", () => {
    expect(detectLanguage("Traduce mi correo al español")).toBe("es");
    expect(detectLanguage("Übersetze meine Landingpage für morgen")).toBe("de");
    expect(detectLanguage("Traduire mon email pour demain")).toBe("fr");
    expect(detectLanguage("翻译这封邮件")).toBe("zh");
    expect(detectLanguage("ترجمة البريد")).toBe("ar");
    expect(detectLanguage("Tafsiri barua hii kwa Kiswahili")).toBe("sw");
    expect(detectLanguage("Hindura iyi baruwa kuri Kinyarwanda")).toBe("rw");
    expect(detectLanguage("Hindura iyi baruwa kuri Kirundi")).toBe("rn");
    expect(detectLanguage("hello there")).toBe("en");
  });

  test("language list has unique codes", () => {
    const codes = SUPPORTED_LANGUAGES.map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain("en");
    expect(codes).toContain("sw");
    expect(codes).toContain("rw");
    expect(codes).toContain("rn");
  });
});

describe("SKILLS catalog integrity", () => {
  test("contains the expanded skills including Tool Builder and the agent skills", () => {
    expect(SKILLS.length).toBe(39);
    const ids = SKILLS.map((s) => s.id);
    expect(ids).toContain("toolbuilder");
    expect(ids).toContain("generalist");
    for (const id of [
      "claudecode",
      "cursor",
      "tasklet",
      "deepseek",
      "grokbot",
      "freebuff",
    ]) {
      expect(ids).toContain(id as SkillId);
    }
  });

  test("skill ids are unique", () => {
    const ids = new Set(SKILLS.map((s) => s.id));
    expect(ids.size).toBe(SKILLS.length);
  });

  test("every skill has required presentation fields", () => {
    for (const s of SKILLS) {
      expect(s.name.length).toBeGreaterThan(0);
      expect(s.tagline.length).toBeGreaterThan(0);
      expect(s.description.length).toBeGreaterThan(0);
      expect(s.emoji.length).toBeGreaterThan(0);
      expect(s.examples.length).toBeGreaterThan(0);
      expect(s.examples.length).toBeGreaterThanOrEqual(3);
      expect(s.systemPrompt.length).toBeGreaterThan(20);
      expect(SKILL_GROUPS).toContain(s.group);
    }
  });

  test("toolbuilder skill is in the Creative group with build-flavored examples", () => {
    const tb = getSkill("toolbuilder");
    expect(tb.id).toBe("toolbuilder");
    expect(tb.group).toBe("Creative");
    expect(tb.examples.some((e) => /build|make|create/i.test(e))).toBe(true);
  });

  test("agent skills live in the Agents group and have strong procedures", () => {
    const agentIds = [
      "claudecode",
      "cursor",
      "tasklet",
      "deepseek",
      "grokbot",
      "freebuff",
    ] as const;
    for (const id of agentIds) {
      const skill = getSkill(id);
      expect(skill.id).toBe(id);
      expect(skill.group).toBe("Agents");
      expect(skill.systemPrompt.length).toBeGreaterThan(250);
      expect(skill.examples.length).toBeGreaterThanOrEqual(4);
    }
    expect(getSkill("claudecode").systemPrompt).toMatch(/inspect|read files/i);
    expect(getSkill("cursor").systemPrompt).toMatch(/diff|pair programmer/i);
    expect(getSkill("tasklet").systemPrompt).toMatch(/definition of done|checkpoint/i);
    expect(getSkill("deepseek").systemPrompt).toMatch(/pass rate|test harness/i);
    expect(getSkill("grokbot").systemPrompt).toMatch(/live web|source URLs/i);
    expect(getSkill("freebuff").systemPrompt).toMatch(/build-and-ship|run tests/i);
  });
});

describe("getSkill", () => {
  test("returns the matching skill by id", () => {
    expect(getSkill("analyst").name).toBe("Data Analyst");
  });

  test("falls back to the generalist for unknown/empty ids", () => {
    expect(getSkill("does-not-exist").id).toBe("generalist");
    expect(getSkill(undefined).id).toBe("generalist");
    expect(getSkill(null).id).toBe("generalist");
  });
});

describe("buildSkillSystemPrompt", () => {
  test("embeds the skill name and tagline", () => {
    const prompt = buildSkillSystemPrompt(getSkill("toolbuilder"));
    expect(prompt).toContain("Tool Builder");
    expect(prompt).toContain("Builds working tools");
    expect(prompt).toContain("Forje");
  });

  test("includes the skill's own rules", () => {
    const prompt = buildSkillSystemPrompt(getSkill("finance"));
    expect(prompt).toContain("Finance mode");
  });
});

describe("detectSkill", () => {
  test("routes agent-style requests to the new agent skills", () => {
    const probes: Array<[string, string]> = [
      ["Use Claude Code to fix the failing tests in my repo", "claudecode"],
      ["Inspect this codebase as an agentic coding agent", "claudecode"],
      ["Use Cursor to refactor this component into smaller pieces", "cursor"],
      ["show me a multi-file edit diff for my project", "cursor"],
      ["Use Tasklet Agent to finish my weekly report", "tasklet"],
      ["run this task step by step with a definition of done", "tasklet"],
      ["Build a DeepSeek harness for my support prompt", "deepseek"],
      ["create an eval harness and score my prompt pass rate", "deepseek"],
      ["Use Grok Bot to monitor today's AI news", "grokbot"],
      ["set up social listening for my brand", "grokbot"],
      ["Use Freebuff to build and ship a booking app", "freebuff"],
      ["I need a build-and-ship coding agent", "freebuff"],
    ];
    for (const [text, expected] of probes) {
      expect(detectSkill(text)).toBe(expected as SkillId);
    }
  });

  test("agent triggers do not hijack existing build or chat routes", () => {
    expect(detectSkill("build me a profit margin calculator")).toBe("toolbuilder");
    expect(detectSkill("build a landing page for my bakery")).toBe("toolbuilder");
    expect(detectSkill("write a cold outreach email")).toBe("sales");
    expect(detectSkill("debug my sql query")).toBe("engineer");
    expect(detectSkill("translate my sales email into Spanish")).toBe("multilingual");
  });

  test("routes tool-building requests to toolbuilder", () => {
    expect(detectSkill("build me a profit margin calculator")).toBe("toolbuilder");
    expect(detectSkill("I need a tracker for my habits")).toBe("toolbuilder");
    expect(detectSkill("make an invoice generator please")).toBe("toolbuilder");
  });

  test("does not false-positive on generic words like 'marketing' or 'contract'", () => {
    // 'marketing' alone shouldn't trigger; 'contract' should route to legal.
    expect(detectSkill("review my marketing strategy")).toBe("marketer");
    expect(detectSkill("draft a contract for my client")).toBe("legal");
    expect(detectSkill("build me a calculator")).toBe("toolbuilder");
  });

  test("returns null for unmatched general chat", () => {
    expect(detectSkill("hello there, how are you today?")).toBeNull();
  });

  test("routes new agent and automation skills", () => {
    const probes: Array<[string, string]> = [
      ["create an agent for support", "agentbuilder"],
      ["create a reusable skill", "skillbuilder"],
      ["schedule a weekly routine", "scheduler"],
      ["lead capture and qualify prospects", "leadgen"],
      ["sync contacts into CRM", "crmsync"],
      ["ai workflow to summarize tickets", "aiworkflow"],
      ["qualify a new inbound lead for my SaaS", "b2bsales"],
      ["build an account plan for my top customer", "accountmgmt"],
      ["negotiate a discount request from a buyer", "negotiation"],
      ["translate my sales email into Spanish", "multilingual"],
      ["orchestrate multiple agents", "projectmanager"],
      ["manage my tools inventory", "operations"],
      ["develop an agent system", "engineer"],
      ["connect a third-party integration", "automation"],
      ["automated welcome drip email", "marketer"],
      ["build a KPI dashboard report", "analyst"],
    ];
    for (const [text, expected] of probes) {
      expect(detectSkill(text)).toBe(expected);
    }
  });

  test("tightened b2bsales triggers keep existing sales and customer success matches", () => {
    expect(detectSkill("write a cold outreach email")).toBe("sales");
    expect(detectSkill("how do I handle the too expensive objection")).toBe("negotiation");
    expect(detectSkill("draft a QBR agenda")).toBe("customersuccess");
    expect(detectSkill("Write a QBR agenda for a key account")).toBe("customersuccess");
    expect(detectSkill("build an account plan for my key customer")).toBe("accountmgmt");
    expect(detectSkill("customer success retention plan")).toBe("customersuccess");
    expect(detectSkill("help me qualify a prospect")).toBeNull();
    expect(detectSkill("qualify a new inbound lead for my SaaS")).toBe("b2bsales");
    expect(detectSkill("b2b enterprise sales pipeline")).toBe("b2bsales");
  });

  test("tightened multilingual triggers keep their own and existing matches", () => {
    expect(detectSkill("translate my sales email into Spanish")).toBe("multilingual");
    expect(detectSkill("localize my landing page for Germany")).toBe("multilingual");
    expect(detectSkill("Reply to a French customer in French")).toBe("multilingual");
    expect(detectSkill("build a landing page for my bakery")).toBe("toolbuilder");
    expect(detectSkill("build a translation app for my shop")).not.toBe("multilingual");
    expect(detectSkill("Traduce mi landing page al español")).toBe("multilingual");
    expect(detectSkill("write a blog post about coffee")).toBe("writer");
    expect(detectSkill("how do I handle a refund request")).toBe("support");
  });

  test("routes localized requests into multilingual and b2bsales", () => {
    expect(detectSkill("Traduce mi correo de ventas al español")).toBe("multilingual");
    expect(detectSkill("Übersetze meine Landingpage ins Deutsche")).toBe("multilingual");
    expect(detectSkill("Traduire mon email commercial en français")).toBe("multilingual");
    expect(detectSkill("Ventas B2B para mi empresa")).toBe("b2bsales");
    expect(detectSkill("Qualifier un prospect pour mon SaaS")).toBe("b2bsales");
    expect(detectSkill("Qualifizieren Sie einen Lead für mein Produkt")).toBe("b2bsales");
    expect(detectSkill("Tafsiri barua hii kwa Kiswahili")).toBe("multilingual");
    expect(detectSkill("Hindura iyi baruwa kuri Kinyarwanda")).toBe("multilingual");
    expect(detectSkill("Hindura iyi baruwa kuri Kirundi")).toBe("multilingual");
    expect(detectSkill("mauzo kwa makampuni kwa bidhaa zangu")).toBe("b2bsales");
  });

  test("routes Swahili requests to the common skills", () => {
    const probes: Array<[string, string]> = [
      ["Nisaidie na malalamiko ya mteja", "support"],
      ["Andaa usaili kwa mfanyakazi mpya", "hr"],
      ["Andika mkataba wa ushirikiano", "legal"],
      ["Tengeneza bajeti ya mwezi", "finance"],
      ["Uchambuzi wa takwimu za mwaka", "analyst"],
      ["Andaa kampeni ya matangazo", "marketer"],
      ["Mauzo kwa makampuni ya teknolojia", "b2bsales"],
      ["Andika barua baridi kwa wateja", "sales"],
      ["Nisaidie na mazungumzo ya bei", "negotiation"],
      ["Kukamata wateja watarajiwa", "leadgen"],
      ["Mpango wa kuhifadhi wateja", "customersuccess"],
      ["Andaa mpango wa mradi", "projectmanager"],
      ["Weka kikumbusho cha kila wiki", "scheduler"],
      ["Mtiririko wa AI wa kusoma nyaraka", "aiworkflow"],
      ["Mtiririko wa kazi wa malipo", "automation"],
      ["Duka la mtandaoni la nguo", "ecommerce"],
      ["Tafuta maneno muhimu kwa tovuti", "seo"],
      ["Mpango wa mitandao ya kijamii", "social"],
      ["Kalenda ya maudhui kwa mwezi", "content"],
      ["Andika makala kuhusu kahawa", "writer"],
      ["Chagua rangi za chapa yangu", "designer"],
      ["Kurekebisha hitilafu katika msimbo wangu", "engineer"],
      ["Utafiti wa soko la kahawa", "researcher"],
      ["Mahitaji ya bidhaa kwa kipengele kipya", "product"],
      ["Andaa orodha ya ukaguzi", "operations"],
      ["Tengeneza chatbot kwa duka langu", "agentbuilder"],
      ["Unda ujuzi mpya kwa timu", "skillbuilder"],
      ["Andaa taarifa kwa vyombo vya habari", "pr"],
      ["Sawazisha CRM na fomu zangu", "crmsync"],
      ["Tafsiri barua hii kwa Kiswahili", "multilingual"],
    ];
    for (const [text, expected] of probes) {
      expect(detectSkill(text)).toBe(expected as SkillId);
    }
  });

  test("routes Kinyarwanda requests to the common skills", () => {
    const probes: Array<[string, string]> = [
      ["Nkeneye ubufasha ku bakiriya", "support"],
      ["Tangiza ikiganiro cy'akazi", "hr"],
      ["Andika amasezerano y'ubufatanye", "legal"],
      ["Ikora ingengo y'imari y'ukwezi", "finance"],
      ["Isesengura ry'imibare y'ubucuruzi", "analyst"],
      ["Tegura ubukangurambaga bw'ibyamamaza", "marketer"],
      ["Kugurisha ku masosiyete", "b2bsales"],
      ["Kugurisha ibicuruzwa byanjye", "sales"],
      ["Kuganira ku giciro cy'ubucuruzi", "negotiation"],
      ["Gushaka abakiriya bazaza", "leadgen"],
      ["Kubungabunga abakiriya banjye", "customersuccess"],
      ["Igenamigambi ry'umushinga wanjye", "projectmanager"],
      ["Shyiraho ibutsa buri cyumweru", "scheduler"],
      ["Mtiririko wa AI mu kazi", "aiworkflow"],
      ["Guhuza sisitemu zanjye", "automation"],
      ["Gurisha ku iduka kuri interineti", "ecommerce"],
      ["Shakisha amagambo y'ibanze", "seo"],
      ["Inkuru zo ku mbuga nkoranyambaga", "social"],
      ["Kalendari y'ibikubiyemo", "content"],
      ["Kwandika ingingo ku buhinzi", "writer"],
      ["Hitamo amabara y'igishushanyo", "designer"],
      ["Gukemura ikibazo muri porogaramu", "engineer"],
      ["Ubushakashatsi ku isoko", "researcher"],
      ["Ibisabwa ku gicuruzwa gishya", "product"],
      ["SOP y'ibikorwa by'amaduka", "operations"],
      ["Tengeneza chatbot y'amakuru", "agentbuilder"],
      ["Unda ujuzi mpya", "skillbuilder"],
      ["Tangaza mu itangazamakuru", "pr"],
      ["Hindura iyi baruwa kuri Kinyarwanda", "multilingual"],
    ];
    for (const [text, expected] of probes) {
      expect(detectSkill(text)).toBe(expected as SkillId);
    }
  });

  test("routes Rundi (Kirundi) requests to the common skills", () => {
    const probes: Array<[string, string]> = [
      ["Nkeneye ubufasha ku bakiriya", "support"],
      ["Tangiza ikiganiro c'akazi", "hr"],
      ["Andika amasezerano y'ubufatanye", "legal"],
      ["Ikora ingengo y'imari", "finance"],
      ["Isesengura ry'imibare", "analyst"],
      ["Tegura ubukangurambaga", "marketer"],
      ["Kugurisha ku masosiyete", "b2bsales"],
      ["Kugurisha ibicuruzwa", "sales"],
      ["Kuganira ku giciro", "negotiation"],
      ["Gushaka abakiriya bazaza", "leadgen"],
      ["Kubungabunga abakiriya", "customersuccess"],
      ["Igenamigambi ry'umushinga", "projectmanager"],
      ["Shyiraho ibutsa", "scheduler"],
      ["Mtiririko wa AI", "aiworkflow"],
      ["Guhuza sisitemu", "automation"],
      ["Iduka kuri interineti", "ecommerce"],
      ["Shakisha amagambo y'ibanze", "seo"],
      ["Amakuru ku mbuga nkoranyambaga", "social"],
      ["Kalendari y'ibikubiyemo", "content"],
      ["Kwandika ingingo", "writer"],
      ["Hitamo amabara", "designer"],
      ["Gukemura ikibazo muri porogaramu", "engineer"],
      ["Ubushakashatsi ku isoko", "researcher"],
      ["Ibisabwa ku gicuruzwa", "product"],
      ["SOP y'ibikorwa", "operations"],
      ["Tengeneza chatbot", "agentbuilder"],
      ["Unda ujuzi mpya", "skillbuilder"],
      ["Tangaza mu itangazamakuru", "pr"],
      ["Hindura iyi baruwa kuri Kirundi", "multilingual"],
    ];
    for (const [text, expected] of probes) {
      expect(detectSkill(text)).toBe(expected as SkillId);
    }
  });

  test("localized trigger table has no duplicate skill ids", () => {
    const ids = LOCALIZED_SKILL_TRIGGERS.map(([id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every detectable id exists in the catalog", () => {
    const valid = new Set(SKILLS.map((s) => s.id));
    const probes: Array<[string, string]> = [
      ["ticket refund", "support"],
      ["cold email outreach", "sales"],
      ["ad copy variants", "marketer"],
      ["analyze churn KPI", "analyst"],
      ["budget cash flow", "finance"],
      ["contract NDA", "legal"],
      ["job post interview", "hr"],
      ["PRD user story", "product"],
      ["debug my sql", "engineer"],
      ["font pairing palette", "designer"],
      ["newsletter subject line", "writer"],
      ["build a calculator", "toolbuilder"],
    ];
    for (const [text, expected] of probes) {
      const got = detectSkill(text);
      expect(got).toBe(expected);
      expect(valid.has(got as SkillId)).toBe(true);
    }
  });
});

describe("deriveTitle", () => {
  test("uses the first sentence and collapses whitespace", () => {
    expect(deriveTitle("Build   a calculator.\nThen add charts")).toBe(
      "Build a calculator",
    );
  });

  test("truncates long messages with an ellipsis", () => {
    const long = "x".repeat(200);
    const t = deriveTitle(long);
    expect(t.length).toBeLessThanOrEqual(48);
    expect(t.endsWith("…")).toBe(true);
  });

  test("handles empty input", () => {
    expect(deriveTitle("")).toBe("New chat");
    expect(deriveTitle("   ")).toBe("New chat");
  });
});

describe("isBuildRequest", () => {
  test("catches tool builds in varied phrasings", () => {
    const probes = [
      "build me a tip calculator",
      "make an invoice tracker",
      "create a habit checklist",
      "design a countdown timer",
      "I want you to generate a profit dashboard",
      "code me a small quiz game",
      "develop a loyalty widget",
    ];
    for (const p of probes) {
      expect(isBuildRequest(p)).not.toBeNull();
    }
  });

  test("catches website and web app requests — the dating-site bug", () => {
    const probes = [
      "build me a web for dating",
      "build a dating website",
      "create a dating web site for me",
      "make a web app for managing clients",
      "build a landing page for my bakery",
      "design a portfolio site",
      "create a one-pager for my startup",
      "make a web page that shows my menu",
    ];
    for (const p of probes) {
      expect(isBuildRequest(p)).not.toBeNull();
    }
  });

  test("does not hijack ordinary questions that merely mention artifacts", () => {
    const probes = [
      "how do I price my web app subscription?",
      "what makes a good landing page?",
      "analyze the conversion rate of my calculator idea",
      "write ad copy for my dating app",
      "help me plan a website redesign budget",
      "",
    ];
    for (const p of probes) {
      expect(isBuildRequest(p)).toBeNull();
    }
  });

  // The regression that made Forje answer with code instead of building:
  // natural phrasings ("I need a tool that…", "give me a website for…") missed
  // the old verb+noun whitelist and fell through to the chat router.
  test("catches ordinary ways of asking for an idea", () => {
    const probes = [
      "I need a tool that tracks my invoices",
      "I want an app where I can manage my clients",
      "can you make something that plans my wedding seating",
      "give me a website for my dog grooming business",
      "I need something to keep track of my daily expenses",
      "help me build a workout planner",
      "show me a tool that splits the bill",
      "I want a way to organize my recipes",
      "a tip splitter for our team lunches",
      "invoice generator for my freelance work",
      "I have an idea for a tool that compares car insurance — build it",
      "make me a little app that reminds me about birthdays",
    ];
    for (const p of probes) {
      expect(isBuildRequest(p)).not.toBeNull();
    }
  });

  test("still refuses advice, writing, and business-outcome asks", () => {
    const probes = [
      "give me tips for my website copy",
      "draft an email to my customers",
      "write 5 names for my cafe",
      "I want my app to be more profitable",
      "how can I get more traffic to my site?",
      "explain what a CRM should do",
      "my tracker is slow, what should I change?",
      "compare Shopify and Squarespace for my store",
      "review my marketing strategy",
      "what should I price my app at?",
    ];
    for (const p of probes) {
      expect(isBuildRequest(p)).toBeNull();
    }
  });
});

describe("shouldBuildInstead", () => {
  test("escalates when the reply is a full HTML document", () => {
    const answer = "Here you go:\n<!DOCTYPE html><html><body><h1>Hi</h1></body></html>";
    expect(shouldBuildInstead("make me a bakery page", answer)).toBe(true);
  });

  test("escalates when the reply is a wall of code", () => {
    const answer =
      "Sure! Here is the code:\n```js\n" + "const x = 1;\n".repeat(80) + "\n```";
    expect(shouldBuildInstead("I want a tip calculator", answer)).toBe(true);
  });

  test("escalates for an unnamed artifact request even with a short answer", () => {
    expect(
      shouldBuildInstead(
        "I want something that helps me with my invoices",
        "You could use a spreadsheet with these columns…",
      ),
    ).toBe(true);
    expect(shouldBuildInstead("can you build me something for my shop", "Sure!")).toBe(
      true,
    );
  });

  test("leaves normal chat answers alone", () => {
    expect(
      shouldBuildInstead(
        "what are good tips for my website copy?",
        "Use active voice and keep paragraphs short.",
      ),
    ).toBe(false);
    expect(shouldBuildInstead("", "anything")).toBe(false);
    expect(
      shouldBuildInstead("summarize this", "```\nSELECT * FROM t;\n```"),
    ).toBe(false);
  });
});

describe("isRevisionRequest", () => {
  test("catches modification requests anchored to the existing artifact", () => {
    const probes = [
      "add products to it",
      "The tool hasn't products there is empty. You need to build it with some products",
      "it's empty — add some products",
      "make it dark mode",
      "improve it",
      "add a tip field",
      "change the color to green",
      "remove the footer",
      "populate the table",
      "fix it",
      "make the site more actionable",
    ];
    for (const p of probes) {
      expect(isRevisionRequest(p)).not.toBeNull();
    }
  });

  test("does not fire on plain chat or questions", () => {
    const probes = [
      "how do I add a domain to my site?",
      "what should I improve in my marketing?",
      "why does my store need reviews?",
      "help me plan a website redesign budget",
      "write ad copy for my store",
      "hello!",
      "",
    ];
    for (const p of probes) {
      expect(isRevisionRequest(p)).toBeNull();
    }
  });
});

describe("isFreshBuildRequest", () => {
  // Scenario: a store was already built earlier in the chat. A follow-up
  // "build me a tip calculator" must create a NEW tool, not edit the store.
  test("treats requests for a new artifact as fresh builds", () => {
    const probes = [
      "build me a tip calculator",
      "build me a web for e-commerce",
      "create a habit tracker I can use daily",
      "now build a landing page for my bakery",
      "also create an invoice generator for my freelance work",
      "build another dashboard, this time for sales calls",
      "build a calculator that shows days left until launch",
    ];
    for (const p of probes) {
      expect(isFreshBuildRequest(p)).toBe(true);
    }
  });

  test("treats back-references as revisions of the existing artifact", () => {
    const probes = [
      "make it dark mode",
      "add a search bar to it",
      "The tool hasn't products there is empty. You need to build it with some products",
      "fix the store",
      "make the site more actionable",
      "update my tracker",
      "change the header color",
    ];
    for (const p of probes) {
      expect(isFreshBuildRequest(p)).toBe(false);
    }
  });

  test("empty input is not a fresh build", () => {
    expect(isFreshBuildRequest("")).toBe(false);
    expect(isFreshBuildRequest("   ")).toBe(false);
  });

  // End-to-end routing intent: with an artifact already in the chat, a plain
  // "build me a X" is BOTH a build request and a fresh one, while a tweak
  // phrasing is a revision, not a fresh build.
  test("build-vs-revision discrimination matches router expectations", () => {
    const fresh = "build me a tip calculator";
    expect(isBuildRequest(fresh)).not.toBeNull();
    expect(isFreshBuildRequest(fresh)).toBe(true);

    const revision = "add products to it";
    expect(isRevisionRequest(revision)).not.toBeNull();
    expect(isFreshBuildRequest(revision)).toBe(false);
  });
});

describe("impliesLearning", () => {
  test("detects learn/research intent in build requests", () => {
    const probes = [
      "learn how to make a wedding seating planner and build me one",
      "research the best tips calculator UX and build it",
      "study how modern dating sites work, then build me a dating website",
      "look up invoice best practices and generate an invoice generator",
      "find out what a good loyalty program tracker needs and make one",
      "search the web for pricing page patterns and build a landing page",
      "use industry standards to create a KPI dashboard",
    ];
    for (const p of probes) {
      expect(impliesLearning(p)).toBe(true);
    }
  });

  test("does not fire on plain build or plain chat requests", () => {
    const probes = [
      "build me a tip calculator",
      "make an invoice tracker",
      "build me a web for dating",
      "what makes a good landing page?",
      "help me plan a website redesign budget",
      "",
    ];
    for (const p of probes) {
      expect(impliesLearning(p)).toBe(false);
    }
  });

  test("combined learn+build requests route to build AND trigger learning", () => {
    const combined = [
      "learn how to make a wedding seating planner and build me one",
      "research dating site best practices and build me a dating website",
    ];
    for (const p of combined) {
      expect(isBuildRequest(p)).not.toBeNull();
      expect(impliesLearning(p)).toBe(true);
    }
  });

  // Regression guard: a plain build request must NOT trigger web research.
  // Every build request goes through buildArtifact(); research is gated purely
  // on impliesLearning(), so a false positive here would fire a needless search
  // on every ordinary "build me a ..." message.
  test("plain build requests never trigger research", () => {
    const plain = [
      "build me a profit margin calculator",
      "make an invoice generator for my freelance work",
      "create a habit tracker I can use daily",
      "build me a web for dating",
      "design a portfolio site",
    ];
    for (const p of plain) {
      expect(isBuildRequest(p)).not.toBeNull();
      expect(impliesLearning(p)).toBe(false);
    }
  });
});

describe("assistantText cleanup", () => {
  test("strips Thinking Process preambles", () => {
    const dirty =
      "Thinking Process:\n\nAnalyze the Request: user wants a store.\n\nLet's build it.\n\nHere is your store plan: 1) Pick a niche.";
    const clean = cleanAssistantText(dirty);
    expect(clean).not.toContain("Thinking Process");
    expect(clean).toContain("Here is your store plan");
  });

  test("removes <think> blocks", () => {
    const dirty = "<think>secret reasoning</think>The answer is 42.";
    expect(cleanAssistantText(dirty)).toBe("The answer is 42.");
  });

  test("collapses duplicated phrase runs from stream retries", () => {
    const dirty =
      "Analyze the Request: **Analyze the Request: **Analyze the Request:** The user wants a store.";
    const clean = cleanAssistantText(dirty);
    expect(clean).not.toContain("Analyze the Request: **Analyze");
  });

  test("replaces leaked full HTML documents with a note", () => {
    const dirty =
      "Here is your site:\n\n<!DOCTYPE html><html><head><title>X</title></head><body>" +
      "x".repeat(500) +
      "</body></html>";
    const clean = stripHtmlDocuments(dirty);
    expect(clean).not.toContain("<!DOCTYPE");
    expect(clean).toContain("open the tool panel");
  });

  test("keeps small code snippets intact", () => {
    const snippet = "Use `SELECT id FROM orders` to fetch orders.";
    expect(stripHtmlDocuments(snippet)).toBe(snippet);
  });

  test("falls back to a real message when nothing survives", () => {
    const clean = cleanAssistantText("<think>only reasoning here</think>");
    expect(clean).toContain("artifact is ready");
  });
});
