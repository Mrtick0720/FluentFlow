import {validateReadingSettings} from '@/shared/readingSettings';
import { DEFAULT_SETTINGS, migrateSettings, REDACTED_KEY, type UserSettings } from '@/shared/settings';
import { openSecret, sealSecret } from '@/utils/crypto';

const SETTINGS_KEY = 'lf-settings';

export { REDACTED_KEY };

async function mapSecrets(
  settings: UserSettings,
  fn: (value: string) => Promise<string> | string,
): Promise<UserSettings> {
  const out = structuredClone(settings);
  for (const provider of Object.values(out.providers)) {
    if (provider.apiKey) provider.apiKey = await fn(provider.apiKey);
  }
  for (const endpoint of out.customEndpoints ?? []) {
    if (endpoint.apiKey) endpoint.apiKey = await fn(endpoint.apiKey);
  }
  if (out.ai.apiKey) out.ai.apiKey = await fn(out.ai.apiKey);
  return out;
}

/** Full settings with decrypted secrets. Service-worker use only. */
export async function getSettings(): Promise<UserSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = migrateSettings(stored[SETTINGS_KEY]);
  return mapSecrets(settings, openSecret);
}

/** Settings safe to hand to UIs: secrets replaced by REDACTED_KEY. */
export async function getSettingsRedacted(): Promise<UserSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return mapSecrets(migrateSettings(stored[SETTINGS_KEY]), () => REDACTED_KEY);
}

let writes: Promise<unknown> = Promise.resolve();
export function updateSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  validateReadingSettings(patch);
  const result = writes.then(() => applySettings(patch));
  writes = result.catch(() => {});
  return result;
}
async function applySettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  // Allow explicitly replacing an unreadable secret without decrypting it;
  // unrelated unreadable secrets still block a write and remain untouched.
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = migrateSettings(stored[SETTINGS_KEY]);
  const replacement = (value: string | undefined) => value !== undefined && value !== REDACTED_KEY;
  for (const [id, provider] of Object.entries(patch.providers ?? {})) {
    if (replacement(provider.apiKey)) {
      const key = id as keyof typeof raw.providers;
      raw.providers[key] = {...raw.providers[key], apiKey:provider.apiKey};
    }
  }
  if (patch.customEndpoints) {
    raw.customEndpoints = raw.customEndpoints.filter(old => patch.customEndpoints!.some(next => next.id === old.id));
    for (const endpoint of patch.customEndpoints) {
      const old = raw.customEndpoints.find(item => item.id === endpoint.id);
      if (old && replacement(endpoint.apiKey)) old.apiKey = endpoint.apiKey;
    }
  }
  if (replacement(patch.ai?.apiKey)) raw.ai.apiKey = patch.ai!.apiKey;
  const current = await mapSecrets(raw, openSecret);
  const merged = migrateSettings(mergeDeep(current, patch));
  // A redacted or omitted credential may only follow the same endpoint origin.
  const origin = (url: string | undefined, fallback = '') => {
    try { return new URL(url || fallback).origin; } catch { return url || fallback; }
  };
  const inherit = (old: {apiKey?:string;baseUrl?:string}|undefined, next: {apiKey?:string;baseUrl?:string}, supplied: {apiKey?:string}|undefined, fallback = '', identityChanged = false) => {
    const explicit = supplied?.apiKey !== undefined && supplied.apiKey !== REDACTED_KEY;
    if (!explicit && (identityChanged || origin(old?.baseUrl, fallback) !== origin(next.baseUrl, fallback))) next.apiKey = undefined;
    else if (next.apiKey === REDACTED_KEY) next.apiKey = old?.apiKey;
  };
  for (const [id, provider] of Object.entries(merged.providers)) {
    const key = id as keyof typeof current.providers;
    inherit(current.providers[key], provider, patch.providers?.[key], id === 'openai' ? 'https://api.openai.com/v1' : id === 'anthropic' ? 'https://api.anthropic.com' : '');
  }
  for (const endpoint of merged.customEndpoints) {
    inherit(current.customEndpoints.find(e => e.id === endpoint.id), endpoint, patch.customEndpoints?.find(e => e.id === endpoint.id));
  }
  inherit(current.ai, merged.ai, patch.ai, current.ai.kind === 'openai' ? 'https://api.openai.com/v1' : current.ai.kind === 'anthropic' ? 'https://api.anthropic.com' : '', current.ai.kind !== merged.ai.kind);

  const sealed = await mapSecrets(merged, sealSecret);
  await chrome.storage.local.set({ [SETTINGS_KEY]: sealed });
  return merged;
}

export async function resetSettings(): Promise<UserSettings> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: structuredClone(DEFAULT_SETTINGS) });
  return structuredClone(DEFAULT_SETTINGS);
}

function mergeDeep(base: UserSettings, patch: Partial<UserSettings>): UserSettings {
  const out = structuredClone(base) as unknown as Record<string, unknown>;
  merge(out, patch as Record<string, unknown>);
  return out as unknown as UserSettings;

  function merge(target: Record<string, unknown>, source: Record<string, unknown>) {
    for (const [k, v] of Object.entries(source)) {
      if (
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        target[k] &&
        typeof target[k] === 'object' &&
        !Array.isArray(target[k])
      ) {
        merge(target[k] as Record<string, unknown>, v as Record<string, unknown>);
      } else if (v !== undefined) {
        target[k] = structuredClone(v);
      }
    }
  }
}
