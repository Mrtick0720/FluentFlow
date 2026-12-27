import {INLINE_INSTRUCTION} from './inlineProtocol';
import { translationFetch } from './http';
import type { ProviderSettings } from '@/shared/settings';
import { normalizeOpenAIBaseUrl } from '@/utils/url';
import { extractEntityCandidates } from './entityExtractor';
import type { EntityMap, TranslationContext } from './entityMemory';
import {
  expectOk,
  networkError,
  TranslationError,
  type EntityAwareTranslation,
  type TranslateParams,
} from './provider';

const SYSTEM_PROMPT = `You are a professional translator. Translate each string in the JSON array the user sends from {FROM} to {TO}.
Rules:
- Preserve meaning, tone, inline formatting and placeholders.
- When restructuring a sentence so the translation reads naturally, the meaning must survive EXACTLY: temporal, causal, conditional and other modifier clauses must stay attached to the same clause or entity they modify in the source. Never drop or re-scope a temporal anchor such as "days after", "after eight seasons", "before", "until".
- Proper names — podcasts, YouTube channels, products, programs, organizations, people, book/movie/song titles: if the name has a well-known established {TO} rendering, use it (e.g. "the UN" → 联合国, "Elon Musk" → 埃隆·马斯克, "Radio Davos" → 《达沃斯电台》). Otherwise copy the name verbatim in the original language. NEVER invent a new transliteration — if you are not certain an established rendering exists, keep the original.
  Sports figures follow the same rule and their established renderings are often NOT literal transliterations: "Kawhi Leonard" → 科怀·伦纳德, "Adam Silver" → 亚当·萧华 (never a literal rendering of "Silver").
  Keeping a name applies to the NAME ONLY — always translate the entire rest of the sentence into the target language; never return a sentence untranslated.
  Example: "Welcome to Radio Davos, the podcast from the World Economic Forum" → "欢迎收听世界经济论坛的播客《达沃斯电台》"; but an obscure show "Tiny Desk Tapes" stays "Tiny Desk Tapes".
- Do not add explanations.
- Respond with ONLY a JSON object: {"translations": ["...", ...]} with exactly one item per input, same order.`;

// Language codes → human names — models translate to "Malay" reliably but not
// to a bare code like "ms".
const LANGUAGE_NAMES: Record<string, string> = {
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  zh: 'Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  ms: 'Malay',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  ru: 'Russian',
  ar: 'Arabic',
  hi: 'Hindi',
  th: 'Thai',
  vi: 'Vietnamese',
  id: 'Indonesian',
};

export function languageName(code: string): string {
  return LANGUAGE_NAMES[code] ?? LANGUAGE_NAMES[code.split('-')[0]!] ?? code;
}

/**
 * Assemble the system prompt, appending page context when the caller provided
 * it: the page domain, the entity renderings already established on the page
 * (which the model must reuse exactly), and — when proper-noun candidates were
 * detected in this batch — a request to report the renderings it used so the
 * page memory can grow. Without context the prompt is byte-identical to before.
 */
export function buildTranslationSystem(
  fromName: string,
  toName: string,
  context?: TranslationContext,
  candidates?: string[],
): string {
  let system = SYSTEM_PROMPT.replace('{FROM}', fromName).replaceAll('{TO}', toName) + '\n' + INLINE_INSTRUCTION;
  if (!context) return system;
  if (context.domain && context.domain !== 'general') {
    system += `\nThe text comes from a "${context.domain}" page — use that domain's standard terminology.`;
  }
  const known = context.entities ?? {};
  if (Object.keys(known).length > 0) {
    system += `\nKNOWN ENTITY TRANSLATIONS already established on this page — reuse each one EXACTLY wherever the name appears; never switch to an alternative rendering:\n${JSON.stringify(known)}`;
    if (context.domain === 'sports.nba' || context.domain === 'sports') {
      system += `\nThis is NBA/sports content: for player and team names in the glossary above, the glossary rendering is MANDATORY. NEVER invent your own Chinese transliteration for an NBA player or team name.`;
    }
    system += `\nThe glossary above ONLY fixes how those names are rendered. You must still translate every sentence FULLY into ${toName} — never output the source sentence unchanged or with only the names swapped.`;
  }
  if (candidates && candidates.length > 0) {
    system += `\nDetected proper nouns in this batch: ${JSON.stringify(candidates)}. Add to your JSON response an "entities" object mapping each of these names (verbatim source) to the exact rendering you used in the translation: {"translations":[...], "entities":{"Name":"rendering"}}. Each rendering must be exactly the single form that appears in your translation — never multiple alternatives joined by "/" or given in parentheses, and never a form that does not appear in the translation.`;
  }
  return system;
}

/** Shared implementation for OpenAI and any OpenAI-compatible endpoint. */
export async function openAICompatibleTranslate(
  providerName: string,
  params: TranslateParams,
  config: ProviderSettings,
  defaults: { baseUrl: string; model: string },
): Promise<string[]> {
  const { translations } = await openAICompatibleTranslateWithEntities(
    providerName,
    params,
    config,
    defaults,
  );
  return translations;
}

/** Like openAICompatibleTranslate, but also returns the entity renderings the
 * model reported (only requested when params.context is present). */
export async function openAICompatibleTranslateWithEntities(
  providerName: string,
  { texts, from, to, context, signal }: TranslateParams,
  config: ProviderSettings,
  defaults: { baseUrl: string; model: string },
): Promise<EntityAwareTranslation> {
  if (!config.apiKey && !config.baseUrl) {
    throw new TranslationError('auth', `${providerName}: API key not configured`);
  }
  const baseUrl = normalizeOpenAIBaseUrl(config.baseUrl || defaults.baseUrl);
  const model = config.model || defaults.model;
  const candidates = context ? extractEntityCandidates(texts) : undefined;
  const system = buildTranslationSystem(
    from === 'auto' ? 'the detected source language' : languageName(from),
    languageName(to),
    context,
    candidates,
  );

  let res: Response;
  try {
    res = await translationFetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(texts) },
        ],
        temperature: 0.2,
        response_format: { type: 'json_object' },
      }),
    }, { key: `llm:${new URL(baseUrl).origin}`, limit: config.concurrency ?? 2, timeoutMs: 45000, signal: signal });
  } catch (e) {
    throw networkError(providerName, e);
  }
  await expectOk(res, providerName);
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new TranslationError('provider_error', `${providerName}: empty completion`);
  return {
    translations: parseTranslationsJson(providerName, content, texts.length),
    entities: context ? parseReportedEntities(content) : undefined,
  };
}

/** Lenient parse of the optional "entities" object; absent/malformed → undefined. */
export function parseReportedEntities(content: string): EntityMap | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(content));
  } catch {
    return undefined;
  }
  const raw = (parsed as { entities?: unknown })?.entities;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: EntityMap = {};
  for (const [source, target] of Object.entries(raw as Record<string, unknown>)) {
    if (!source || typeof target !== 'string') continue;
    const rendering = target.trim();
    // A hedged rendering ("野心/Aspiration") is not a rendering — dropping it
    // keeps junk out of the page entity memory.
    if (!rendering || rendering.includes('/')) continue;
    out[source] = rendering;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseTranslationsJson(
  providerName: string,
  content: string,
  expectedCount: number,
): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(content));
  } catch {
    parsed = undefined;
  }
  const raw = Array.isArray(parsed)
    ? parsed
    : (parsed as { translations?: unknown })?.translations;
  const translations = Array.isArray(raw) ? raw : raw != null ? [raw] : undefined;
  if (
    Array.isArray(translations) &&
    translations.length === expectedCount &&
    translations.every((t) => typeof t === 'string')
  ) {
    return translations as string[];
  }

  // Fallback: for a single input (subtitles, quick-translate) a model that
  // ignored the JSON instruction returns either plain text or a differently
  // shaped object — recover the translation from a known field (never a
  // metadata field like target_language), else the raw text.
  if (expectedCount === 1) {
    const fromJson = extractTranslation(parsed);
    if (fromJson) return [fromJson];
    const text = rawText(content);
    if (text && !/^[[{]/.test(text)) return [text];
  }

  throw new TranslationError(
    'provider_error',
    `${providerName}: expected ${expectedCount} translations in response`,
  );
}

/** First non-empty string anywhere in a parsed JSON value. */
// Keys that hold a translation — recurse only through these so we never pick
// up a metadata string (e.g. a "target_language": "Malaysia" field).
const TRANSLATION_KEYS = [
  'translation',
  'translations',
  'translated',
  'translated_text',
  'text',
  'output',
  'result',
  'zh',
  'content',
  'value',
];

function extractTranslation(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim() || undefined;
  if (Array.isArray(v)) return v.length ? extractTranslation(v[0]) : undefined;
  if (v && typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    for (const key of TRANSLATION_KEYS) {
      if (key in obj) {
        const s = extractTranslation(obj[key]);
        if (s) return s;
      }
    }
  }
  return undefined;
}

/** Extract a JSON object/array even when wrapped in fences or surrounding prose. */
function extractJson(content: string): string {
  const s = content.trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const obj = s.indexOf('{');
  const arr = s.indexOf('[');
  const start = obj === -1 ? arr : arr === -1 ? obj : Math.min(obj, arr);
  if (start >= 0) {
    const close = s[start] === '{' ? '}' : ']';
    const end = s.lastIndexOf(close);
    if (end > start) return s.slice(start, end + 1);
  }
  return s;
}

/** Strip fences/quotes to recover a plain-text translation. */
function rawText(content: string): string {
  let s = content.trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) s = fenced[1].trim();
  if (/^".*"$/s.test(s)) {
    try {
      return String(JSON.parse(s));
    } catch {
      /* fall through */
    }
  }
  return s;
}
