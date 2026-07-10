import { cacheGet, cacheSet } from '@/services/cache/ttlCache';
import { getSettings } from '@/services/storage/settingsStore';
import { MAX_BATCH_CHARS, MAX_BATCH_SEGMENTS } from '@/shared/constants';
import type { ProviderSelection, ProviderSettings, UserSettings } from '@/shared/settings';
import type { LanguageCode, TranslationProviderId } from '@/types/models';
import { batchBy } from '@/utils/async';
import { fnv1a64 } from '@/utils/hash';
import { builtinEntityMap, builtinVariants } from './builtinGlossary';
import {
  applyEntityConsistency,
  isUntranslatedEcho,
  type EntityMap,
  type TranslationContext,
} from './entityMemory';
import { TranslationError } from './provider';
import { qualityTranslate, type Glossary, type QualitySegment } from './quality';
import type { ProviderRegistry } from './registry';

export interface QualityTranslateRequest {
  segments: QualitySegment[];
  from: LanguageCode;
  to: LanguageCode;
  provider?: ProviderSelection;
  domain?: string;
  glossary?: Glossary;
  refresh?: boolean;
}

export interface TranslateRequest {
  texts: string[];
  from: LanguageCode;
  to: LanguageCode;
  provider?: ProviderSelection;
  refresh?: boolean;
  /** Page domain + known entity renderings for consistency across batches. */
  context?: TranslationContext;
}

/** Cache-key component for the entity renderings that apply to this text, so a
 * translation made under different established renderings isn't reused. Texts
 * without known entities keep their original key (cache stays warm). */
function entityKeyPart(text: string, entities: EntityMap | undefined): string {
  if (!entities) return '';
  const relevant = Object.entries(entities)
    .filter(([src]) => text.includes(src))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([src, tgt]) => `${src}=${tgt}`);
  return relevant.length > 0 ? `|ent:${relevant.join(',')}` : '';
}

/** Cache key for one text under the given entity renderings (exported for tests). */
export function translationCacheKey(
  selection: string,
  from: string,
  to: string,
  text: string,
  entities?: EntityMap,
): string {
  return fnv1a64(`${selection}|${from}|${to}${entityKeyPart(text, entities)}|${text}`);
}

/** Resolve a selection to the registry provider id and its endpoint config. */
export function resolveProvider(
  selection: ProviderSelection,
  settings: UserSettings,
): { implId: TranslationProviderId; config: ProviderSettings } {
  if (selection.startsWith('custom:')) {
    const id = selection.slice('custom:'.length);
    const ep = settings.customEndpoints.find((e) => e.id === id);
    return {
      implId: 'custom',
      config: ep ? { baseUrl: ep.baseUrl, model: ep.model, apiKey: ep.apiKey } : {},
    };
  }
  const implId = selection as TranslationProviderId;
  return { implId, config: settings.providers[implId] ?? {} };
}

/**
 * Orchestrates providers: per-text TTL cache, request batching within provider
 * limits, order-preserving assembly.
 */
export class TranslationService {
  constructor(private registry: ProviderRegistry) {}

  async translate(req: TranslateRequest): Promise<{
    translations: string[];
    provider: TranslationProviderId;
    /** Entity renderings learned in this call (LLM providers with context only). */
    entities?: EntityMap;
  }> {
    const settings = await getSettings();
    const selection = req.provider ?? settings.translationProvider;
    const { implId: providerId, config } = resolveProvider(selection, settings);
    const provider = this.registry.get(providerId);
    const cacheEnabled = settings.cache.enabled;
    const ttlMs = settings.cache.ttlHours * 3600_000;
    // Built-in canonical renderings outrank whatever the page has learned, so
    // a wrong first rendering can never lock in for a glossary entity.
    const context = req.context
      ? { ...req.context, entities: { ...req.context.entities, ...builtinEntityMap(req.context.domain) } }
      : undefined;
    const known = context?.entities;
    const variants = builtinVariants(context?.domain);

    const results = new Array<string>(req.texts.length);
    const missing: Array<{ index: number; text: string; key: string }> = [];

    for (let i = 0; i < req.texts.length; i++) {
      const text = req.texts[i]!;
      const key = translationCacheKey(selection, req.from, req.to, text, known);
      if (cacheEnabled && !req.refresh) {
        const hit = await cacheGet<string>('translation', key);
        // Ignore entries poisoned by a pre-0.5.2 echo (the source sentence
        // with only the entity renderings swapped in) — retranslate instead.
        if (hit !== undefined && !isUntranslatedEcho(text, hit, known)) {
          results[i] = hit;
          continue;
        }
      }
      missing.push({ index: i, text, key });
    }

    const learned: EntityMap = {};
    const batches = batchBy(missing, MAX_BATCH_SEGMENTS, MAX_BATCH_CHARS, (m) => m.text.length);
    // Sub-batches of one request run concurrently — LLM latency dominates, so
    // overlapping requests translates the page far faster.
    await Promise.all(
      batches.map(async (batch) => {
        const texts = batch.map((m) => m.text);
        let translated: string[];
        let reported: EntityMap | undefined;
        try {
          if (context && provider.translateWithEntities) {
            const out = await provider.translateWithEntities(
              { texts, from: req.from, to: req.to, context },
              config,
            );
            translated = out.translations;
            reported = out.entities;
          } else {
            translated = await provider.translate(
              { texts, from: req.from, to: req.to, context },
              config,
            );
          }
        } catch (err) {
          // A model that can't return a clean JSON array fails the whole batch.
          // Degrade to one request per line, each recovered by the single-line
          // fallback; only rethrow if every line also fails (real config error).
          translated = await Promise.all(
            texts.map(async (t) => {
              try {
                return (await provider.translate({ texts: [t], from: req.from, to: req.to }, config))[0] ?? '';
              } catch {
                return '';
              }
            }),
          );
          if (translated.every((v) => !v)) throw err;
        }
        // A model that echoed the source untranslated must be caught BEFORE
        // entity stamping — stamping renderings into an untranslated sentence
        // corrupts it (and the corruption would be cached). Retry echoed lines
        // once with the plain prompt (no entity block); still echoed → drop
        // the line rather than emit a half-translation.
        await Promise.all(
          texts.map(async (t, i) => {
            if (!isUntranslatedEcho(t, translated[i] ?? '', known)) return;
            try {
              const [redo] = await provider.translate({ texts: [t], from: req.from, to: req.to }, config);
              translated[i] = redo && !isUntranslatedEcho(t, redo, known) ? redo : '';
            } catch {
              translated[i] = '';
            }
          }),
        );
        // Pin known renderings before caching so the cache only ever holds
        // consistent text; collect new renderings for the caller's page memory.
        translated = applyEntityConsistency(texts, translated, known, reported, variants);
        if (reported) {
          for (const [src, tgt] of Object.entries(reported)) {
            if (!known?.[src]) learned[src] ??= tgt;
          }
        }
        for (let i = 0; i < batch.length; i++) {
          const { index, key } = batch[i]!;
          const value = translated[i] ?? '';
          results[index] = value;
          if (cacheEnabled && value) await cacheSet('translation', key, value, ttlMs);
        }
      }),
    );

    return {
      translations: results,
      provider: providerId,
      entities: Object.keys(learned).length > 0 ? learned : undefined,
    };
  }

  /**
   * High-quality "AI 精译" translation: an LLM translates each paragraph with its
   * surrounding context and a shared glossary, so terminology stays consistent
   * and titles read naturally. Batches run sequentially so the glossary grows in
   * order. Requires an OpenAI-compatible provider.
   */
  async translateQuality(
    req: QualityTranslateRequest,
  ): Promise<{ translations: string[]; glossary: Glossary; domain?: string }> {
    const settings = await getSettings();
    const selection = req.provider ?? settings.translationProvider;
    const { implId, config } = resolveProvider(selection, settings);
    if (implId !== 'openai' && implId !== 'custom') {
      throw new TranslationError(
        'provider_error',
        'AI 精译需要 OpenAI 兼容的大模型端点，请在设置中配置后重试',
      );
    }
    const cacheEnabled = settings.cache.enabled;
    const ttlMs = settings.cache.ttlHours * 3600_000;

    const results = new Array<string>(req.segments.length);
    const missing: Array<{ index: number; seg: QualitySegment; key: string }> = [];
    for (let i = 0; i < req.segments.length; i++) {
      const seg = req.segments[i]!;
      const key = fnv1a64(`q|${selection}|${req.from}|${req.to}|${seg.isTitle ? 'T' : ''}|${seg.text}`);
      if (cacheEnabled && !req.refresh) {
        const hit = await cacheGet<string>('translation', key);
        if (hit !== undefined) {
          results[i] = hit;
          continue;
        }
      }
      missing.push({ index: i, seg, key });
    }

    let glossary = req.glossary ?? {};
    let domain = req.domain;
    // Context inflates each request, so cap batches; run them in order so the
    // glossary accumulates and later paragraphs inherit earlier choices.
    // Segments are sentence-level since 0.6.0 (smaller, more numerous), so the
    // caps are sized to keep the request count on par with paragraph units.
    const batches = batchBy(
      missing,
      24,
      4000,
      (m) => m.seg.text.length + (m.seg.before?.length ?? 0) + (m.seg.after?.length ?? 0),
    );
    for (const batch of batches) {
      const out = await qualityTranslate(
        implId,
        { segments: batch.map((m) => m.seg), from: req.from, to: req.to, domain, glossary },
        config,
      );
      glossary = { ...glossary, ...out.glossary };
      domain = domain ?? out.domain; // lock the domain in after the first inference
      for (let i = 0; i < batch.length; i++) {
        const { index, key } = batch[i]!;
        const value = out.translations[i] ?? '';
        results[index] = value;
        if (cacheEnabled && value) await cacheSet('translation', key, value, ttlMs);
      }
    }
    return { translations: results, glossary, domain };
  }
}
