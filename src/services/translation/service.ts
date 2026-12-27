import {termsFor} from '@/shared/readingSettings';
import {protectTerms,plainInline,PROTECTED_PLACEHOLDER_FAILURE} from './inlineProtocol';
import { throwIfAborted } from './scheduler';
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
import { checkInvariants } from './invariants';
import { assessTranslationRisk, type TranslationRiskAssessment } from './riskDetector';
import { riskStats } from './riskStats';
import { TranslationError } from './provider';
import { qualityTranslate, type Glossary, type QualitySegment, type QualityResult } from './quality';
import type { ProviderRegistry } from './registry';

export interface QualityTranslateRequest {
  signal?: AbortSignal;
  model?:string;
  repair?:{previous:string;failures:string[]};
  segments: QualitySegment[];
  from: LanguageCode;
  to: LanguageCode;
  provider?: ProviderSelection;
  domain?: string;
  glossary?: Glossary;
  refresh?: boolean;
}

export interface TranslateRequest {
  signal?: AbortSignal;
  texts: string[];
  from: LanguageCode;
  to: LanguageCode;
  provider?: ProviderSelection;
  refresh?: boolean;
  /** Page domain + known entity renderings for consistency across batches. */
  context?: TranslationContext;
  /** Diagnostics only (Phase 1): page-sentence units get local risk counters. */
  kind?: 'page';
}

/** Phase-1 observation: score before translation, check invariants after.
 * Pure local counters — never alters the translation, never adds requests. */
function observeSentence(
  assessment: TranslationRiskAssessment,
  source: string,
  translation: string,
  known: EntityMap | undefined,
): void {
  if (!translation) {
    riskStats.recordWouldValidate(assessment);
    return;
  }
  const invariants = checkInvariants(plainInline(source), plainInline(translation), known);
  riskStats.recordInvariants(invariants);
  riskStats.recordWouldValidate(assessment, invariants);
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
  fingerprint = '',
  domain = '',
): string {
  return fnv1a64(JSON.stringify(['v2', selection, fingerprint, PROMPT_VERSION, from, to, domain, entityKeyPart(text, entities), text]));
}

export const PROMPT_VERSION = '2026-10-24.3';
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => [k,stable(v)]));
  return value;
}
export function providerFingerprint(selection: string, config: ProviderSettings): string {
  return fnv1a64(JSON.stringify([selection, config.baseUrl?.replace(/\/+$/, '') ?? '', config.model ?? '', config.region ?? '', PROMPT_VERSION]));
}
function formatFailure(err: unknown): boolean {
  return err instanceof TranslationError && err.code === 'provider_error' && (err.message === PROTECTED_PLACEHOLDER_FAILURE || /response shape|translations in response|valid JSON/.test(err.message));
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
      config: ep ? { baseUrl: ep.baseUrl, model: ep.model, apiKey: ep.apiKey, concurrency: settings.rateLimits.llm } : {},
    };
  }
  const implId = selection as TranslationProviderId;
  return { implId, config: { ...settings.providers[implId], concurrency: settings.rateLimits[implId === 'openai' || implId === 'custom' || implId === 'anthropic' ? 'llm' : implId] } };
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
    throwIfAborted(req.signal);
    const settings = await getSettings();
    throwIfAborted(req.signal);
    const selection = req.provider ?? settings.translationProvider;
    const { implId: providerId, config } = resolveProvider(selection, settings);
    const provider = this.registry.get(providerId);
    const cacheEnabled = settings.cache.enabled;
    const ttlMs = settings.cache.ttlHours * 3600_000;
    // Built-in canonical renderings outrank whatever the page has learned, so
    // a wrong first rendering can never lock in for a glossary entity.
    const userTerms=termsFor(settings,req.context?.domain??'general',req.to);
    const context = req.context || Object.keys(userTerms).length
      ? { ...req.context, entities: { ...req.context?.entities, ...builtinEntityMap(req.context?.domain), ...userTerms } }
      : undefined;
    const known = context?.entities;
    const variants = builtinVariants(context?.domain);

    const results = new Array<string>(req.texts.length);
    const missing: Array<{
      index: number;
      text: string;
      key: string;
      risk?: TranslationRiskAssessment;
    }> = [];

    for (let i = 0; i < req.texts.length; i++) {
      const text = req.texts[i]!;
      const key = translationCacheKey(selection, req.from, req.to, text, known, providerFingerprint(selection, config), context?.domain);
      if (cacheEnabled && !req.refresh) {
        const hit = await cacheGet<string>('translation', key);
        // Ignore entries poisoned by a pre-0.5.2 echo (the source sentence
        // with only the entity renderings swapped in) — retranslate instead.
        if (hit !== undefined && !isUntranslatedEcho(text, hit, known)) {
          results[i] = hit;
          continue;
        }
      }
      // Phase 1: risk-score page sentences BEFORE translation (free, local).
      const risk =
        req.kind === 'page'
          ? assessTranslationRisk({
              text:plainInline(text),
              sourceLanguage: req.from,
              entities: known ? Object.keys(known).filter((src) => text.includes(src)) : undefined,
            })
          : undefined;
      if (risk) riskStats.recordAssessment(risk);
      missing.push({ index: i, text, key, risk });
    }

    const invoke = async (texts:string[],aware:boolean) => {
      const shields=texts.map(text=>protectTerms(text,userTerms));
      const params={texts:shields.map(shield=>shield.text),from:req.from,to:req.to,signal:req.signal,context:aware?context:undefined};
      const output=aware&&provider.translateWithEntities ? await provider.translateWithEntities(params,config) : {translations:await provider.translate(params,config),entities:undefined};
      return {...output,translations:output.translations.map((value,i)=>{
        const shield=shields[i]!;if(!shield.valid(value))throw new TranslationError('provider_error','术语占位符校验失败，请重试或更换引擎');return shield.restore(value);
      })};
    };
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
          const out=await invoke(texts,!!context);translated=out.translations;reported=out.entities;
        } catch (err) {
          throwIfAborted(req.signal);
          if (!formatFailure(err)) throw err;
          // A model that can't return a clean JSON array fails the whole batch.
          // Degrade to one request per line, each recovered by the single-line
          // fallback; only rethrow if every line also fails (real config error).
          translated = await Promise.all(
            texts.map(async (t) => {
              try {
                return (await invoke([t],false)).translations[0] ?? '';
              } catch (fallbackError) {
                throwIfAborted(req.signal);
                if (!formatFailure(fallbackError)) throw fallbackError;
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
              const [redo] = (await invoke([t],false)).translations;
              translated[i] = redo && !isUntranslatedEcho(t, redo, known) ? redo : '';
            } catch (retryError) {
              throwIfAborted(req.signal);
              if (!formatFailure(retryError)) throw retryError;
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
          const { index, key, text, risk } = batch[i]!;
          const value = translated[i] ?? '';
          results[index] = value;
          // Phase 1: bilingual invariants AFTER entity consistency — observe
          // only; the returned translation is untouched.
          if (risk) observeSentence(risk, text, value, known);
          throwIfAborted(req.signal);
          if (cacheEnabled && value) await cacheSet('translation', key, value, ttlMs, req.signal);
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
    throwIfAborted(req.signal);
    const settings = await getSettings();
    throwIfAborted(req.signal);
    const selection = req.provider ?? settings.translationProvider;
    const { implId, config } = resolveProvider(selection, settings);
    if(req.model)config.model=req.model;
    if (implId !== 'openai' && implId !== 'custom' && implId !== 'anthropic') {
      throw new TranslationError(
        'provider_error',
        'AI 精译需要 Claude 或 OpenAI 兼容的大模型端点，请在设置中配置后重试',
      );
    }
    const cacheEnabled = settings.cache.enabled;
    const ttlMs = settings.cache.ttlHours * 3600_000;

    const results: string[] = [];
    const explicit=termsFor(settings,req.domain??'general',req.to);
    let glossary = {...req.glossary,...Object.fromEntries(Object.entries(explicit).map(([term,translation])=>[term,{translation,domain:req.domain}]))};
    let domain = req.domain;
    // Cache whole sequential batches, including learned glossary/domain. A
    // later batch is keyed only after earlier context has been established.
    const batches = batchBy(req.segments, 24, 4000,
      seg => seg.text.length + (seg.before?.length ?? 0) + (seg.after?.length ?? 0));
    for (const segments of batches) {
      throwIfAborted(req.signal);
      const key = fnv1a64(JSON.stringify(stable(['v3q', providerFingerprint(selection, config), req.from, req.to, segments, domain, glossary,req.repair])));
      let out = cacheEnabled && !req.refresh ? await cacheGet<QualityResult>('translation', key) : undefined;
      throwIfAborted(req.signal);
      if (!out) {
        const glossaryKeys = Object.keys(glossary);
        const assessments = segments.map(seg => assessTranslationRisk({
          text:plainInline(seg.text), before:seg.before, after:seg.after, isTitle:seg.isTitle,
          sourceLanguage:req.from, entities:glossaryKeys.filter(term => seg.text.includes(term)),
        }));
        assessments.forEach(risk => riskStats.recordAssessment(risk));
        const shields=segments.map(seg=>protectTerms(seg.text,termsFor(settings,domain??'general',req.to)));
        out = await qualityTranslate(implId,
          {segments:segments.map((seg,i)=>({...seg,text:shields[i]!.text})),from:req.from,to:req.to,domain,glossary,signal:req.signal,repair:req.repair},config);
        out.translations=out.translations.map((value,i)=>{if(!shields[i]!.valid(value))throw new TranslationError('provider_error','术语占位符校验失败');return shields[i]!.restore(value);});
        throwIfAborted(req.signal);
        const entities: EntityMap = {};
        for (const [term,entry] of Object.entries({...glossary,...out.glossary})) entities[term] = entry.translation;
        segments.forEach((seg,i) => observeSentence(assessments[i]!,seg.text,out!.translations[i] ?? '',entities));
        // Empty results stay retryable instead of becoming sticky cache hits.
        if (cacheEnabled && out.translations.every(value => !!value)) await cacheSet('translation',key,out,ttlMs,req.signal);
      }
      glossary = {...glossary,...out.glossary,...Object.fromEntries(Object.entries(termsFor(settings,domain??out.domain??'general',req.to)).map(([term,translation])=>[term,{translation,domain:domain??out.domain}]))};
      domain = domain ?? out.domain;
      results.push(...out.translations);
    }
    return { translations: results, glossary, domain };
  }
}
