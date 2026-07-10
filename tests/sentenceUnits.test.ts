import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  expandSegments,
  joinTranslations,
  recomposeBlocks,
  splitSentences,
} from '@/services/translation/sentenceUnits';
import { builtinEntityMap } from '@/services/translation/builtinGlossary';
import { createDefaultRegistry } from '@/services/translation/registry';
import { TranslationService, translationCacheKey } from '@/services/translation/service';
import { cacheSet } from '@/services/cache/ttlCache';
import { __resetDbForTests } from '@/services/storage/db';
import { updateSettings } from '@/services/storage/settingsStore';
import { __clearChromeStorage } from './setup';

// The exact failing sentence from the regression report, in a realistic
// four-sentence paragraph as one DOM block.
const S1 =
  "Days after announcing he would leave the Los Angeles Lakers after eight seasons, the NBA's all-time leading scorer still hasn't revealed where he'll play in his 24th season.";
const S2 =
  'Meanwhile, teams believed to be in the running are patiently weighing hope against the reality that the rest of the offseason will not wait.';
const S3 = 'Some teams have preserved roster flexibility in hopes of landing James.';
const S4 =
  'Others continue making moves while keeping an eye on what could become the defining decision of the summer.';
const PARAGRAPH = `${S1} ${S2} ${S3} ${S4}`;

describe('splitSentences', () => {
  it('splits the exact regression paragraph into four ordered units', () => {
    expect(splitSentences(PARAGRAPH)).toEqual([S1, S2, S3, S4]);
  });

  it('isolates the failing first sentence as one unit', () => {
    expect(splitSentences(PARAGRAPH)[0]).toBe(S1);
  });

  it('does not split abbreviations like U.S. and Dr.', () => {
    const text =
      'Dr. Smith met U.S. officials in Washington to discuss the trade framework in detail. They agreed to continue talks next week in Toronto.';
    const out = splitSentences(text);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('Dr. Smith');
    expect(out[0]).toContain('U.S. officials');
  });

  it('does not split decimals, versions, or domains', () => {
    const text =
      'GPT-5.5 scored 92.5 points on the benchmark that was published at example.com yesterday. The previous model version 4.1 scored far lower on the same suite.';
    const out = splitSentences(text);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('GPT-5.5');
    expect(out[0]).toContain('92.5');
    expect(out[0]).toContain('example.com');
  });

  it('leaves headings and short fragments unsplit', () => {
    expect(splitSentences('Overview')).toEqual(['Overview']);
    expect(splitSentences('Share article')).toEqual(['Share article']);
    expect(splitSentences('Mr. Smith goes to Washington. A review.')).toEqual([
      'Mr. Smith goes to Washington. A review.',
    ]); // under the split threshold — stays one unit
  });

  it('uses the regex fallback safely when Intl.Segmenter is unavailable', () => {
    const original = globalThis.Intl;
    vi.stubGlobal('Intl', { ...original, Segmenter: undefined });
    try {
      const out = splitSentences(PARAGRAPH);
      expect(out).toEqual([S1, S2, S3, S4]);
      const abbrev = splitSentences(
        'Dr. Smith met U.S. officials in Washington to discuss the trade framework in detail. They agreed to continue talks next week.',
      );
      expect(abbrev[0]).toContain('U.S. officials');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caps units for pathological blocks without losing text', () => {
    const many = Array.from({ length: 40 }, (_, i) => `This is sentence number ${i} in a very long block.`);
    const out = splitSentences(many.join(' '));
    expect(out.length).toBeLessThanOrEqual(24);
    expect(out.join(' ')).toBe(many.join(' '));
  });
});

describe('expandSegments / recomposeBlocks', () => {
  it('expands one block into four ordered fast-mode items and recomposes one paragraph', () => {
    const { units, counts } = expandSegments([{ text: PARAGRAPH }], false);
    expect(counts).toEqual([4]);
    expect(units.map((u) => u.text)).toEqual([S1, S2, S3, S4]);
    const blocks = recomposeBlocks(['句一。', '句二。', '句三。', '句四。'], counts);
    expect(blocks).toEqual(['句一。句二。句三。句四。']);
  });

  it('preserves block boundaries across multiple blocks', () => {
    const { units, counts } = expandSegments([{ text: PARAGRAPH }, { text: 'Overview' }], false);
    expect(counts).toEqual([4, 1]);
    expect(units).toHaveLength(5);
    const blocks = recomposeBlocks(['一。', '二。', '三。', '四。', '概览'], counts);
    expect(blocks).toEqual(['一。二。三。四。', '概览']);
  });

  it('gives each quality-mode sentence only its neighbours as context', () => {
    const { units } = expandSegments(
      [{ text: PARAGRAPH, before: 'PrevPara', after: 'NextPara' }],
      true,
    );
    expect(units[0]).toMatchObject({ text: S1, before: 'PrevPara', after: S2 });
    expect(units[1]).toMatchObject({ text: S2, before: S1, after: S3 });
    expect(units[3]).toMatchObject({ text: S4, before: S3, after: 'NextPara' });
  });

  it('never splits titles', () => {
    const title = `${S1} ${S2}`; // long enough to split if it were body text
    const { units, counts } = expandSegments([{ text: title, isTitle: true }], true);
    expect(counts).toEqual([1]);
    expect(units[0]!.text).toBe(title);
    expect(units[0]!.isTitle).toBe(true);
  });

  it('adjacent context never leaks into recomposed output', () => {
    // Recomposition only consumes the per-unit translations, in order.
    const { counts } = expandSegments([{ text: PARAGRAPH, before: 'PrevPara' }], true);
    const blocks = recomposeBlocks(['一。', '二。', '三。', '四。'], counts);
    expect(blocks[0]).toBe('一。二。三。四。');
    expect(blocks[0]).not.toContain('PrevPara');
  });

  it('fails the whole block rather than rendering a paragraph with a gap', () => {
    const blocks = recomposeBlocks(['一。', '', '三。', '四。'], [4]);
    expect(blocks).toEqual(['']);
  });
});

describe('joinTranslations', () => {
  it('adds no separator between Chinese sentences', () => {
    expect(joinTranslations(['你好。', '再见。'])).toBe('你好。再见。');
  });

  it('keeps a space at Latin boundaries (untranslated passthrough)', () => {
    expect(joinTranslations(['Kept English.', 'Also kept.'])).toBe('Kept English. Also kept.');
    expect(joinTranslations(['你好。', 'Kept English.', '再见。'])).toBe('你好。Kept English.再见。');
  });
});

describe('TranslationService with sentence units', () => {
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

  it('never reuses a stale paragraph-level cache entry and caches per sentence', async () => {
    // A pre-0.6.0 paragraph-level entry sits in the cache.
    const key = translationCacheKey('custom:a', 'en', 'zh-CN', PARAGRAPH, undefined);
    await cacheSet('translation', key, '旧的整段翻译。', 3600_000);

    const sentences = splitSentences(PARAGRAPH);
    fetchMock.mockImplementation(async (_url: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
      const inputs = JSON.parse(body.messages[1]!.content) as string[];
      return llmResponse({ translations: inputs.map((_, i) => `第${i + 1}句。`) });
    });

    const service = new TranslationService(createDefaultRegistry());
    const first = await service.translate({ texts: sentences, from: 'en', to: 'zh-CN' });
    expect(first.translations).toHaveLength(4);
    expect(first.translations[0]).toBe('第1句。');
    expect(first.translations).not.toContain('旧的整段翻译。'); // stale paragraph key ignored
    expect(fetchMock).toHaveBeenCalledTimes(1); // one batch, not one request per sentence

    fetchMock.mockClear();
    const second = await service.translate({ texts: sentences, from: 'en', to: 'zh-CN' });
    expect(second.translations).toEqual(first.translations);
    expect(fetchMock).not.toHaveBeenCalled(); // sentence-level cache hits
  });

  it('keeps entity glossary consistency across all sentences of a block', async () => {
    const para =
      'Kawhi Leonard spoke to reporters after practice on Monday about the future. Coaches praised the leadership Kawhi Leonard showed during a difficult week for the team.';
    const sentences = splitSentences(para);
    expect(sentences).toHaveLength(2);

    fetchMock.mockResolvedValueOnce(
      llmResponse({
        // The model deviates in sentence 2 — service must pin the builtin.
        translations: ['科怀·伦纳德在周一训练后向记者谈到了未来。', '教练称赞了卡怀·伦纳德在球队艰难一周中的领导力。'],
        entities: { 'Kawhi Leonard': '科怀·伦纳德' },
      }),
    );
    const service = new TranslationService(createDefaultRegistry());
    const out = await service.translate({
      texts: sentences,
      from: 'en',
      to: 'zh-CN',
      context: { domain: 'sports.nba', entities: builtinEntityMap('sports.nba') },
    });
    expect(out.translations[0]).toContain('科怀·伦纳德');
    expect(out.translations[1]).toContain('科怀·伦纳德');
    expect(out.translations[1]).not.toContain('卡怀');
  });
});
