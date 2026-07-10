import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { builtinEntityMap } from '@/services/translation/builtinGlossary';
import { applyEntityConsistency, isUntranslatedEcho } from '@/services/translation/entityMemory';
import { createDefaultRegistry } from '@/services/translation/registry';
import { TranslationService, translationCacheKey } from '@/services/translation/service';
import { cacheSet } from '@/services/cache/ttlCache';
import { __resetDbForTests } from '@/services/storage/db';
import { updateSettings } from '@/services/storage/settingsStore';
import { __clearChromeStorage } from './setup';

const NBA = builtinEntityMap('sports.nba');
const TITLE =
  "Kawhi Leonard trade to Raptors put on hold until Clippers' Aspiration investigation ends";
// The exact corrupted output reported after v0.5.1.
const CORRUPTED =
  "科怀·伦纳德 trade to 猛龙 put on hold until 快船' Aspiration investigation ends";
const GOOD = '科怀·伦纳德转会猛龙的交易被搁置，直到快船的调查结束。';

describe('root cause fingerprint', () => {
  it('stamping entities into an UNTRANSLATED echo produces exactly the reported corruption', () => {
    const out = applyEntityConsistency([TITLE], [TITLE], NBA);
    expect(out[0]).toBe(CORRUPTED);
  });
});

describe('isUntranslatedEcho', () => {
  it('detects a verbatim source echo', () => {
    expect(isUntranslatedEcho(TITLE, TITLE, NBA)).toBe(true);
  });

  it('detects an echo that was already entity-stamped (poisoned cache entry)', () => {
    expect(isUntranslatedEcho(TITLE, CORRUPTED, NBA)).toBe(true);
  });

  it('accepts a genuine translation', () => {
    expect(isUntranslatedEcho(TITLE, GOOD, NBA)).toBe(false);
  });

  it('accepts an entity-only line surviving as its rendering or source', () => {
    // A line that IS just the name has no sentence content to translate.
    expect(isUntranslatedEcho('Kawhi Leonard', '科怀·伦纳德', NBA)).toBe(false);
    expect(isUntranslatedEcho('Kawhi Leonard', 'Kawhi Leonard', NBA)).toBe(false);
  });

  it('stays out of texts without known entities (MT echo is not its business)', () => {
    expect(isUntranslatedEcho('plain sentence here', 'plain sentence here', NBA)).toBe(false);
    expect(isUntranslatedEcho(TITLE, TITLE, undefined)).toBe(false);
  });
});

describe('TranslationService echo handling', () => {
  const fetchMock = vi.fn();

  beforeEach(async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    __clearChromeStorage();
    await __resetDbForTests();
    await updateSettings({
      translationProvider: 'custom:a',
      customEndpoints: [{ id: 'a', name: 'X', baseUrl: 'https://x/v1', model: 'm', apiKey: 'sk' }],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function llmResponse(body: unknown): Response {
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(body) } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const CONTEXT = { domain: 'sports.nba', entities: {} };

  it('retries an echoed line with the plain prompt and returns the full translation', async () => {
    const service = new TranslationService(createDefaultRegistry());
    fetchMock.mockImplementation(async (_url: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
      const withGlossary = body.messages[0]!.content.includes('KNOWN ENTITY TRANSLATIONS');
      // The glossary-bearing request echoes; the plain retry translates.
      return llmResponse({ translations: [withGlossary ? TITLE : GOOD] });
    });

    const out = await service.translate({ texts: [TITLE], from: 'en', to: 'zh-CN', context: CONTEXT });
    expect(out.translations[0]).toBe(GOOD);
    expect(out.translations[0]).not.toContain('trade');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The good value (not the echo) was cached.
    fetchMock.mockClear();
    const again = await service.translate({ texts: [TITLE], from: 'en', to: 'zh-CN', context: CONTEXT });
    expect(again.translations[0]).toBe(GOOD);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops the line (never emits a half-translation) when the retry echoes too', async () => {
    const service = new TranslationService(createDefaultRegistry());
    fetchMock.mockImplementation(async () => llmResponse({ translations: [TITLE] }));

    const out = await service.translate({ texts: [TITLE], from: 'en', to: 'zh-CN', context: CONTEXT });
    expect(out.translations[0]).toBe(''); // untranslated beats corrupted
    expect(fetchMock).toHaveBeenCalledTimes(2); // batch + one retry

    // Nothing was cached — the next attempt goes back to the provider.
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => llmResponse({ translations: [GOOD] }));
    const again = await service.translate({ texts: [TITLE], from: 'en', to: 'zh-CN', context: CONTEXT });
    expect(again.translations[0]).toBe(GOOD);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores a cache entry poisoned by the pre-0.5.2 bug and retranslates', async () => {
    // Seed the cache exactly where the 0.5.1 code would have written the
    // corrupted value for this request.
    const known = { ...builtinEntityMap('sports.nba') };
    const key = translationCacheKey('custom:a', 'en', 'zh-CN', TITLE, known);
    await cacheSet('translation', key, CORRUPTED, 3600_000);

    fetchMock.mockImplementation(async () => llmResponse({ translations: [GOOD] }));
    const service = new TranslationService(createDefaultRegistry());
    const out = await service.translate({ texts: [TITLE], from: 'en', to: 'zh-CN', context: CONTEXT });

    expect(out.translations[0]).toBe(GOOD);
    expect(fetchMock).toHaveBeenCalledTimes(1); // poisoned hit was rejected
  });
});
