import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRegistry } from '@/services/translation/registry';
import { TranslationService } from '@/services/translation/service';
import { riskStats } from '@/services/translation/riskStats';
import { __resetDbForTests } from '@/services/storage/db';
import { updateSettings } from '@/services/storage/settingsStore';
import { __clearChromeStorage } from './setup';

const LAKERS =
  "Days after announcing he would leave the Los Angeles Lakers after eight seasons, the NBA's all-time leading scorer still hasn't revealed where he'll play in his 24th season.";

describe('Phase-1 integration (observe-only)', () => {
  const fetchMock = vi.fn();

  beforeEach(async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    riskStats.reset();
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

  function llmResponse(translations: string[]): Response {
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations }) } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  it('adds no requests and returns byte-identical output with detection enabled', async () => {
    // Negation deliberately dropped in the mock — an invariant failure must be
    // COUNTED but never corrected in Phase 1.
    const MOCK = '在宣布离开湖人后，得分王透露了他的计划。';
    fetchMock.mockImplementation(async () => llmResponse([MOCK]));

    const service = new TranslationService(createDefaultRegistry());
    const withKind = await service.translate({
      texts: [LAKERS],
      from: 'en',
      to: 'zh-CN',
      kind: 'page',
    });
    expect(withKind.translations[0]).toBe(MOCK); // untouched despite failures
    const callsWithKind = fetchMock.mock.calls.length;

    __clearChromeStorage();
    await __resetDbForTests();
    await updateSettings({
      translationProvider: 'custom:a',
      customEndpoints: [{ id: 'a', name: 'X', baseUrl: 'https://x/v1', model: 'm', apiKey: 'sk' }],
    });
    fetchMock.mockClear();
    const without = await service.translate({ texts: [LAKERS], from: 'en', to: 'zh-CN' });
    expect(without.translations).toEqual(withKind.translations);
    expect(fetchMock.mock.calls.length).toBe(callsWithKind); // identical request count
  });

  it('populates counters for page sentences and records invariant failures', async () => {
    fetchMock.mockImplementation(async () => llmResponse(['在宣布离开湖人后，得分王透露了他的计划。']));
    const service = new TranslationService(createDefaultRegistry());
    await service.translate({ texts: [LAKERS], from: 'en', to: 'zh-CN', kind: 'page' });

    const summary = riskStats.summary();
    expect(summary.assessed).toBe(1);
    expect(summary.byLevel.high).toBe(1);
    expect(summary.signals.temporal_marker).toBe(1);
    expect(summary.signals.temporal_nesting).toBe(1);
    expect(summary.invariantFailures.missing_negation).toBe(1); // 尚未/没 absent
    expect(summary.invariantFailures.missing_number).toBe(1); // 八/24 absent
    expect(summary.wouldValidate).toBe(1);
  });

  it('excludes subtitle/popup requests (no kind) from counters', async () => {
    fetchMock.mockImplementation(async () => llmResponse(['字幕翻译。']));
    const service = new TranslationService(createDefaultRegistry());
    await service.translate({ texts: [LAKERS], from: 'en', to: 'zh-CN' }); // popup/subtitle shape
    expect(riskStats.summary().assessed).toBe(0);
  });

  it('does not assess cache hits and leaves cache behavior unchanged', async () => {
    fetchMock.mockImplementation(async () => llmResponse(['第一次翻译，尚未确定他的第24个赛季。八个赛季。']));
    const service = new TranslationService(createDefaultRegistry());
    await service.translate({ texts: [LAKERS], from: 'en', to: 'zh-CN', kind: 'page' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(riskStats.summary().assessed).toBe(1);

    const again = await service.translate({ texts: [LAKERS], from: 'en', to: 'zh-CN', kind: 'page' });
    expect(again.translations[0]).toContain('第24个赛季'); // served from cache
    expect(fetchMock).toHaveBeenCalledTimes(1); // no new request
    expect(riskStats.summary().assessed).toBe(1); // cache hit not re-assessed
  });

  it('keeps raw source text and translations out of the counters', async () => {
    fetchMock.mockImplementation(async () => llmResponse(['在宣布离开湖人后。']));
    const service = new TranslationService(createDefaultRegistry());
    await service.translate({ texts: [LAKERS], from: 'en', to: 'zh-CN', kind: 'page' });

    const serialized = JSON.stringify(riskStats.summary());
    expect(serialized).not.toContain('Lakers');
    expect(serialized).not.toContain('announcing');
    expect(serialized).not.toContain('湖人');
  });
});
