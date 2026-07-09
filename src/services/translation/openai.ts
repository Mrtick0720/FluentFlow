import type { ProviderSettings } from '@/shared/settings';
import { openAICompatibleTranslate, openAICompatibleTranslateWithEntities } from './openaiCompatible';
import {
  TranslationError,
  type EntityAwareTranslation,
  type TranslateParams,
  type TranslationProvider,
} from './provider';

const OPENAI_DEFAULTS = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' };

export class OpenAIProvider implements TranslationProvider {
  readonly id = 'openai' as const;
  readonly displayName = 'OpenAI';
  readonly requiresKey = true;

  translate(params: TranslateParams, config: ProviderSettings): Promise<string[]> {
    if (!config.apiKey) throw new TranslationError('auth', 'openai: API key not configured');
    return openAICompatibleTranslate('openai', params, config, OPENAI_DEFAULTS);
  }

  translateWithEntities(
    params: TranslateParams,
    config: ProviderSettings,
  ): Promise<EntityAwareTranslation> {
    if (!config.apiKey) throw new TranslationError('auth', 'openai: API key not configured');
    return openAICompatibleTranslateWithEntities('openai', params, config, OPENAI_DEFAULTS);
  }
}

/** Any OpenAI-compatible endpoint (e.g. a local Ollama or a proxy). */
export class CustomProvider implements TranslationProvider {
  readonly id = 'custom' as const;
  readonly displayName = 'Custom endpoint';
  readonly requiresKey = false;

  private defaults(config: ProviderSettings) {
    return { baseUrl: config.baseUrl ?? '', model: config.model || 'gpt-4o-mini' };
  }

  translate(params: TranslateParams, config: ProviderSettings): Promise<string[]> {
    if (!config.baseUrl) {
      throw new TranslationError('not_configured', 'custom: base URL not configured');
    }
    return openAICompatibleTranslate('custom', params, config, this.defaults(config));
  }

  translateWithEntities(
    params: TranslateParams,
    config: ProviderSettings,
  ): Promise<EntityAwareTranslation> {
    if (!config.baseUrl) {
      throw new TranslationError('not_configured', 'custom: base URL not configured');
    }
    return openAICompatibleTranslateWithEntities('custom', params, config, this.defaults(config));
  }
}
