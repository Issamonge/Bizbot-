/**
 * Lightweight i18n helpers for Forje.
 *
 * - detectLanguage: guesses the user's language from the text itself.
 * - Localized skill triggers: lets detectSkill route requests written in
 *   languages other than English, so international customers get the right
 *   skill without typing English keywords.
 */

import type { SkillId } from "./skills";

export type LanguageCode =
  | "en"
  | "es"
  | "fr"
  | "de"
  | "pt"
  | "it"
  | "nl"
  | "tr"
  | "pl"
  | "ru"
  | "ar"
  | "zh"
  | "ja"
  | "hi"
  | "id"
  | "sw"
  | "rw"
  | "rn";

export const SUPPORTED_LANGUAGES: Array<{ code: LanguageCode; name: string }> = [
  { code: "en", name: "English" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "pt", name: "Portuguese" },
  { code: "it", name: "Italian" },
  { code: "nl", name: "Dutch" },
  { code: "tr", name: "Turkish" },
  { code: "pl", name: "Polish" },
  { code: "ru", name: "Russian" },
  { code: "ar", name: "Arabic" },
  { code: "zh", name: "Chinese" },
  { code: "ja", name: "Japanese" },
  { code: "hi", name: "Hindi" },
  { code: "id", name: "Indonesian" },
  { code: "sw", name: "Swahili" },
  { code: "rw", name: "Kinyarwanda" },
  { code: "rn", name: "Rundi (Kirundi)" },
];

/** Script-only rules first: these are reliable even for short text. */
const SCRIPT_RULES: Array<[RegExp, LanguageCode]> = [
  [/[\u0600-\u06FF]/, "ar"],
  [/[\u3040-\u30FF]/, "ja"],
  [/[\u4E00-\u9FFF]/, "zh"],
  [/[\u0900-\u097F]/, "hi"],
  [/[\u0400-\u04FF]/, "ru"],
];

/** Common function words per language for quick stopword scoring. */
const STOPWORDS: Partial<Record<LanguageCode, string[]>> = {
  es: ["el", "la", "los", "las", "de", "que", "para", "con", "una", "por", "mi", "cómo", "qué"],
  fr: ["le", "la", "les", "de", "des", "pour", "avec", "une", "est", "mon", "comment", "quoi"],
  de: ["der", "die", "das", "und", "für", "mit", "ein", "eine", "ist", "mein", "wie", "was"],
  pt: ["o", "a", "os", "as", "de", "para", "com", "uma", "por", "meu", "como", "que"],
  it: ["il", "lo", "gli", "di", "per", "con", "una", "sono", "mio", "come", "che"],
  nl: ["de", "het", "een", "van", "voor", "met", "mijn", "hoe", "wat", "is"],
  tr: ["ve", "için", "ile", "bir", "benim", "nasıl", "neden", "bu"],
  pl: ["i", "w", "na", "dla", "z", "jak", "co", "moje"],
  id: ["dan", "untuk", "dengan", "yang", "saya", "bagaimana", "apa", "ini"],
  sw: ["na", "kwa", "ya", "wa", "katika", "ni", "mimi", "jinsi", "nini"],
  rw: ["kuri", "cya", "ndi", "iki", "gute", "murakoze", "amakuru", "iyi"],
  rn: ["kuri", "ndi", "iki", "gute", "urakoze", "amakuru", "iyi"],
};

export function detectLanguage(text: string): LanguageCode {
  const t = text.toLowerCase();
  if (!t.trim()) return "en";
  for (const [re, code] of SCRIPT_RULES) {
    if (re.test(text)) return code;
  }
  // Language names are stronger signals than stopwords (Kinyarwanda and
  // Kirundi share many words, so the name settles that pair).
  if (/\bkinyarwanda\b/.test(t)) return "rw";
  if (/\b(kirundi|rundi|ikirundi)\b/.test(t)) return "rn";
  if (/\b(kiswahili|swahili)\b/.test(t)) return "sw";
  const words = t.split(/[^\p{L}]+/u).filter(Boolean);
  let best: LanguageCode = "en";
  let bestScore = 0;
  for (const [code, list] of Object.entries(STOPWORDS) as Array<[LanguageCode, string[]]>) {
    const set = new Set(list);
    let score = 0;
    for (const w of words) if (set.has(w)) score++;
    if (score > bestScore) {
      best = code;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : "en";
}

/**
 * Translation / localization intent in major languages.
 * Kept separate from the English regex in skills.ts so the trigger lists can
 * grow without touching routing logic.
 */
export const MULTILINGUAL_TRIGGERS_I18N: RegExp =
  /(?<![\p{L}])(?:traduc(?:ir|e|ción|ao)|tradu[iz]?(?:re|ction|ire|ise|zione)|übersetz(?:en|ung|e)|lokalisier(?:en|ung)|localiz(?:ar|ación|er|ation)|verta(?:len|ling|al)|terjemah(?:kan|an)|çevir(?:i)?|przetłumacz|tłumaczenie|перевести|перевод|ترجم(?:ة)?|翻译|本地化|翻訳|ローカライズ|tafsiri(?:a|wa)?|kutafsiri|guhindura|ubuhinduzi|hindura(?: [^.!?]{0,30})? (?:ururimi|kinyarwanda|kirundi|rundi|ikirundi))(?![\p{L}])/iu;

/** B2B sales intent in major languages. */
export const B2B_SALES_TRIGGERS_I18N: RegExp =
  /(?<![\p{L}])(?:ventas? b2b|venta empresarial|vente[sn]? b2b|vente entre entreprises|b2b[- ]vertrieb|geschäftskunden|vendas? b2b|vendite b2b|b2b[- ]verkoop|b2b satış|mauzo kwa makampuni|kugurisha ku makampuni|qualifizier(?:e|en)(?: sie)? (?:einen )?lead|calificar (?:un )?(?:lead|cliente potencial)|qualifier (?:un )?prospect|qualificare (?:un )?lead|qualificar (?:um )?lead|kwalificeer (?:een )?lead)(?![\p{L}])/iu;

/** Unicode-aware word boundary wrapper for localized trigger lists. */
function bound(pattern: string): RegExp {
  return new RegExp(`(?<![\\p{L}])(?:${pattern})(?![\\p{L}])`, "iu");
}

/**
 * Localized skill triggers for Swahili, Kinyarwanda and Rundi (Kirundi).
 * Order matters: earlier entries win, so specific intents (support, HR,
 * legal, finance, analyst, B2B) come before broad ones (sales, product).
 * Kinyarwanda and Rundi share much vocabulary, so their patterns are grouped
 * where they route to the same skill.
 */
export const LOCALIZED_SKILL_TRIGGERS: Array<[SkillId, RegExp]> = [
  [
    "support",
    bound(
      "msaada kwa wateja|huduma kwa wateja|tikiti|kurejesha pesa|malalamiko|ubufasha|serivisi ku bakiriya|gusubiza amafaranga|ikirego",
    ),
  ],
  [
    "hr",
    bound(
      "kuajiri|usaili|mfanyakazi|mkataba wa kazi|sera ya kazi|guhakwa|ikiganiro c[y]?'akazi|umukozi|politiki y'akazi",
    ),
  ],
  [
    "legal",
    bound(
      "mkataba|sheria|sera ya faragha|amasezerano|itegeko|politiki y'ibanga",
    ),
  ],
  [
    "finance",
    bound(
      "bajeti|fedha|mzunguko wa fedha|ingengo y'imari|inyungu|ikiguzi",
    ),
  ],
  [
    "analyst",
    bound(
      "uchambuzi|takwimu|ripoti|isesengura|raporo|imibare",
    ),
  ],
  [
    "marketer",
    bound(
      "masoko|matangazo|kampeni|kwamamaza|ibyamamaza|ubukangurambaga",
    ),
  ],
  [
    "b2bsales",
    bound("mauzo kwa makampuni|kugurisha ku makampuni|kugurisha ku masosiyete"),
  ],
  [
    "sales",
    bound("mauzo|kuuza|barua baridi|kugurisha|gucuruza"),
  ],
  [
    "negotiation",
    bound("mazungumzo ya bei|punguzo|kuganira ku giciro|kugabanya igiciro"),
  ],
  [
    "leadgen",
    bound("wateja watarajiwa|kukamata wateja|abakiriya bazaza|gushaka abakiriya"),
  ],
  [
    "customersuccess",
    bound(
      "mafanikio ya mteja|kuhifadhi wateja|kubungabunga abakiriya|kuvugurura amasezerano",
    ),
  ],
  [
    "projectmanager",
    bound(
      "mpango wa mradi|hatua muhimu|ratiba ya mradi|umushinga|igenamigambi ry'umushinga",
    ),
  ],
  [
    "scheduler",
    bound("ratiba|kikumbusho|gahunda|ibutsa"),
  ],
  [
    "aiworkflow",
    bound("akili bandia|mtiririko wa ai"),
  ],
  [
    "automation",
    bound(
      "mtiririko wa kazi|otomatiki|kujiendesha|kichocheo|urukurikirane rw'akazi|guhuza sisitemu",
    ),
  ],
  [
    "ecommerce",
    bound(
      "duka la mtandaoni|kikapu|iduka kuri interineti|agatebo|kwishyura",
    ),
  ],
  [
    "seo",
    bound("seo|maneno muhimu|amagambo y'ibanze"),
  ],
  [
    "social",
    bound("mitandao ya kijamii|i?mbuga nkoranyambaga"),
  ],
  [
    "content",
    bound("maudhui|kalenda ya maudhui|ibikubiyemo|kalendari y'ibikubiyemo"),
  ],
  [
    "writer",
    bound("andika makala|blogu|nakala|kwandika ingingo|inzandiko"),
  ],
  [
    "designer",
    bound("muundo wa tovuti|rangi za chapa|fonti|igishushanyo|amabara"),
  ],
  [
    "engineer",
    bound(
      "msimbo|kurekebisha hitilafu|porogaramu|kode|gukemura ikibazo",
    ),
  ],
  [
    "researcher",
    bound(
      "utafiti wa soko|uchunguzi|ushindani|ubushakashatsi|abahanganyi",
    ),
  ],
  [
    "product",
    bound("mahitaji ya bidhaa|igicuruzwa|ibisabwa ku gicuruzwa"),
  ],
  [
    "operations",
    bound(
      "utendaji|mchakato|orodha ya ukaguzi|ibikorwa|urukurikirane|sop",
    ),
  ],
  [
    "agentbuilder",
    bound("tengeneza chatbot|wakala wa akili bandia"),
  ],
  [
    "skillbuilder",
    bound("unda ujuzi|ujuzi mpya"),
  ],
  [
    "pr",
    bound("vyombo vya habari|itangazamakuru"),
  ],
  [
    "crmsync",
    bound("sawazisha crm"),
  ],
];
