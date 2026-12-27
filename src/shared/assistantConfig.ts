import type {AISettings, ProviderSelection, UserSettings} from './settings';

function usable(ai: AISettings): boolean {
  return ai.kind === 'custom' ? !!ai.baseUrl?.trim()
    : (ai.kind === 'openai' || ai.kind === 'anthropic') && !!ai.apiKey?.trim();
}

/** A separately selected assistant overrides the currently selected translation models. */
export function resolveAssistantSettings(settings: UserSettings): AISettings {
  if (settings.ai.kind !== 'none') return settings.ai;
  const fromProvider = (selected: ProviderSelection): AISettings => {
    if (selected === 'anthropic' || selected === 'openai') {
      return {kind:selected, ...settings.providers[selected]};
    }
    if (selected.startsWith('custom:')) {
      const endpoint = settings.customEndpoints.find(endpoint => `custom:${endpoint.id}` === selected);
      if (endpoint) return {kind:'custom',apiKey:endpoint.apiKey,baseUrl:endpoint.baseUrl,model:endpoint.model};
    }
    return {kind:'none'};
  };
  for (const selected of [settings.translationProvider, settings.pageTranslationProvider]) {
    const ai = fromProvider(selected);
    if (usable(ai)) return ai;
  }
  return {kind:'none'};
}

/** Works for both decrypted worker settings and redacted settings sent to the UI. */
export function isAssistantConfigured(settings?: UserSettings | null): boolean {
  return !!settings && usable(resolveAssistantSettings(settings));
}
