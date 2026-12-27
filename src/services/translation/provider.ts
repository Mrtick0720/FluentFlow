import type { LanguageCode, TranslationErrorCode, TranslationProviderId } from '@/types/models';
import type { ProviderSettings } from '@/shared/settings';
import type { EntityMap, TranslationContext } from './entityMemory';

export type { EntityMap, TranslationContext } from './entityMemory';

export interface TranslateParams {
  signal?: AbortSignal;
  texts: string[];
  from: LanguageCode; // 'auto' allowed
  to: LanguageCode;
  /** Page domain + known entity renderings; MT providers ignore it. */
  context?: TranslationContext;
}

export interface EntityAwareTranslation {
  translations: string[];
  /** Renderings the model reported using for detected proper nouns. */
  entities?: EntityMap;
}

export interface TranslationProvider {
  readonly id: TranslationProviderId;
  readonly displayName: string;
  readonly requiresKey: boolean;
  /** Translate texts in order; must return one translation per input text. */
  translate(params: TranslateParams, config: ProviderSettings): Promise<string[]>;
  /** LLM providers that honour entity context and report the renderings used. */
  translateWithEntities?(
    params: TranslateParams,
    config: ProviderSettings,
  ): Promise<EntityAwareTranslation>;
}

export class TranslationError extends Error {
  constructor(
    public readonly code: TranslationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TranslationError';
  }
}

export function classifyStatus(status: number): TranslationErrorCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_error';
  return 'provider_error';
}

export async function expectOk(res: Response, provider: string): Promise<Response> {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new TranslationError(
      classifyStatus(res.status),
      `${provider}: HTTP ${res.status}${body ? ` — ${body.slice(0, 200)}` : ''}`,
    );
  }
  return res;
}

export function networkError(provider: string, cause: unknown): TranslationError {
  if (cause instanceof Error && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) throw cause;
  return new TranslationError(
    'network',
    `${provider}: network request failed (${cause instanceof Error ? cause.message : String(cause)})`,
  );
}
