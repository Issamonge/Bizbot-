/**
 * Agent-app builds: when the user asks for a chatbot / assistant / agent,
 * the Builder needs different rules than a dashboard or website. These helpers
 * detect the intent and produce the extra prompt block that turns the request
 * into a working offline chat app instead of a static mockup.
 */

/** Nouns that mean "the artifact should behave like an agent". */
const AGENT_OBJECT_RE =
  /\b(chat ?bot|chatbot|chat ?agent|chat ?assistant|assistant|agent|copilot|ai ?(chat ?bot|assistant|agent|companion|helper)|concierge|companion|helper)\b/;

/** Signals that the user means a conversational product, not a static page. */
const AGENT_SIGNAL_RE =
  /\b(chat|convers(e|ation)|talk|message|reply|answer|respond|talk to|asks?|asking|text me|calls? me|call ?tool|tool ?call|takes? questions|tells? me|helps? me|guides? me|onboard|reply to|answers?)\b/;

/** "what is an AI assistant?", "how does a chatbot work" — a definitional question. */
const DEFINITION_RE =
  /^(what|who|why|how|when|where)\b[^?.!]{0,60}\b(chat ?bot|chatbot|assistant|agent|copilot|concierge)\b[^?.!]{0,40}[?.!]?\s*$/;

/** Verbs that mean "produce something". */
const BUILD_VERB_RE =
  /\b(build|make|create|generate|design|code|develop|scaffold|launch|set up)\b/;

/**
 * Nouns that name an agent product outright, so no build verb is needed —
 * "a chatbot for my bakery" is an agent request on its own.
 */
const AGENT_STRONG_RE =
  /\b(chat ?bot|chatbot|chat ?agent|chat ?assistant|concierge|copilot|ai ?(chat ?bot|assistant|agent|companion|helper))\b/;

/** "a tool like you", "like ChatGPT", "like Claude" — a request for an agent. */
const AGENT_ALIKE_RE =
  /\blike (you|me|us|forje|chat ?gpt|claude|gemini|copilot|an? (ai )?(assistant|agent|chat ?bot))\b/;

/**
 * True when the request describes an agent-style app: a chat interface, an
 * assistant persona, or something that answers/acts for the user.
 */
export function isAgentAppRequest(text: string): boolean {
  const t = text.toLowerCase().trim();
  if (!t) return false;
  // Asking what an assistant IS is a question, not a request to build one.
  if (DEFINITION_RE.test(t)) return false;
  // "a tool like you" names an agent even without the noun.
  if (AGENT_ALIKE_RE.test(t)) return true;
  const object = AGENT_OBJECT_RE.test(t);
  const signal = AGENT_SIGNAL_RE.test(t);
  const build = BUILD_VERB_RE.test(t);
  // An explicit assistant/bot noun plus either a strong product noun, a
  // conversational signal, or an explicit build verb ("create an agent that
  // books appointments").
  if (object && (AGENT_STRONG_RE.test(t) || signal || build)) return true;
  // Action-first phrasing with no noun: "build me something that answers emails".
  return signal && build && /\b(answers?|replies|responds?|guides?|handles?)\b/.test(t);
}

/**
 * The extra build rules for agent-style artifacts. It is injected into the
 * Builder system prompt and the planning step so the plan and the file both
 * target a working chat app: local intent engine, memory, tools, persona.
 */
export const AGENT_APP_GUIDANCE = `THIS IS AN AGENT APP (chatbot / assistant / agent). Build a real conversational product, not a static chat mockup:

- CHAT UI: header with the agent's name, avatar (inline SVG), live status; scrollable message list with distinct user vs assistant bubbles, timestamps, and a typing indicator (animated dots) shown while the agent "thinks".
- IT MUST ACTUALLY REPLY. There is no network, so implement a small local intent engine in vanilla JS: a seeded knowledge base (array of { patterns: [...], answer } entries) plus fuzzy/keyword matching, topic fallbacks, and a helpful "I don't know that yet — ask me about X, Y, Z" reply. Never a hardcoded single canned response, never an echo loop.
- STREAMING FEEL: reveal the reply word-by-word (or chunk-by-chunk) with a short delay so it reads like a live response.
- TOOLS IT CAN CALL: a panel listing 3-5 capabilities (e.g. "Look up order", "Draft reply", "Schedule meeting") with their inputs and results. Calling a tool must render a real tool-call card in the transcript (tool name, arguments, result) produced from seeded local data.
- MEMORY: persist conversation + facts in localStorage; show a "New chat" button, conversation history/sidebar with seeded past threads, and a way to clear memory. Remember user facts stated earlier in the session (name, preferences) and use them in later replies.
- PERSONALITY: an editable "Persona / behavior" field (tone, name, instructions) that visibly changes the agent's replies, plus quick-reply suggestion chips that insert real prompts.
- COPY / RESET / REGENERATE: every message row has working buttons (copy reply, regenerate, thumbs up/down) that actually do something.
- CHATBOX MODE: also render a compact embeddable widget version with a launcher button, so the artifact can be dropped onto a site.
- Keep every other quality rule: seeded realistic demo conversation (6+ messages, realistic domain content), inline validation, no alert()/prompt(), accessible labels and focus states, dark cohesive palette with one accent.\n\nOPENCLAW-STYLE ACTING (lightweight, API-key driven — no GPU):\n- The agent must be able to ACT, not just chat: expose a small tool set driven by the user's API keys (web_search, web_fetch, memory_search, memory_save, build_tool).\n- Run the agent loop with a TINY model (the project's light model) so it works on low resources; fall back across the configured API keys (FreeAI, Gemini, Groq, OpenRouter, ...) round-robin.\n- No local GPU: all inference goes through the configured providers; if no key is set, degrade to the built-in keyless web search + a canned intent engine.\n- Keep tools sandboxed: no shell/exec, no arbitrary file system access; only the in-app data client and web search.\n- Show a tool-call card for every action (tool name, arguments, result) so the user sees what the agent did.\n- Persist actions and memory in localStorage so the agent remembers across sessions.\n- Label any simulated data as \"Simulated\" and never present guesses as facts.`;

/** Planning-step instructions for agent builds (kept short to save tokens). */
export const AGENT_APP_PLAN_NOTE =
  "This is an AGENT APP. The plan must cover: chat UI structure, the seeded conversation, the local intent engine and knowledge base it answers from, the tool-call cards it can produce, localStorage memory (threads, facts, persona), and how the persona changes replies.";