import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  builtinEntities,
  builtinEntityMap,
  builtinVariants,
} from '@/services/translation/builtinGlossary';
import { applyEntityConsistency, EntityMemory } from '@/services/translation/entityMemory';
import { buildTranslationSystem } from '@/services/translation/openaiCompatible';
import { createDefaultRegistry } from '@/services/translation/registry';
import { TranslationService } from '@/services/translation/service';
import { __resetDbForTests } from '@/services/storage/db';
import { updateSettings } from '@/services/storage/settingsStore';
import { __clearChromeStorage } from './setup';

const NBA = builtinEntityMap('sports.nba');
const NBA_VARIANTS = builtinVariants('sports.nba');

const TITLE_1 = "The Kawhi Leonard trade is a big risk for the Raptors. It's worth it";
const TITLE_2 =
  "Kawhi Leonard trade to Raptors put on hold until Clippers’ Aspiration investigation ends";

describe('builtin glossary scoping', () => {
  it('applies to NBA/sports domains only', () => {
    expect(NBA['Kawhi Leonard']).toBe('科怀·伦纳德');
    expect(builtinEntityMap('sports')['Raptors']).toBe('猛龙');
    expect(builtinEntityMap('technology')).toEqual({});
    expect(builtinEntityMap('general')).toEqual({});
    expect(builtinEntityMap(undefined)).toEqual({});
    expect(builtinEntities('medicine')).toEqual({});
  });
});

describe('variant normalization', () => {
  it.each(['卡怀·伦纳德', '卡瓦伊·伦纳德', '考瓦伊·伦纳德', '科怀-伦纳德'])(
    'normalizes %s to 科怀·伦纳德',
    (variant) => {
      const out = applyEntityConsistency(
        ['Kawhi Leonard scored 30 points'],
        [`${variant}得了30分`],
        NBA,
        undefined,
        NBA_VARIANTS,
      );
      expect(out).toEqual(['科怀·伦纳德得了30分']);
    },
  );

  it('does not touch a bare Leonard when the source lacks the full name', () => {
    const out = applyEntityConsistency(
      ['Leonard scored 30 points'],
      ['卡怀·伦纳德得了30分'],
      NBA,
      undefined,
      NBA_VARIANTS,
    );
    expect(out).toEqual(['卡怀·伦纳德得了30分']); // no "Kawhi Leonard" in source → untouched
  });

  it('does not apply NBA renderings on non-NBA pages', () => {
    const out = applyEntityConsistency(
      ['Kawhi Leonard scored 30 points'],
      ['卡怀·伦纳德得了30分'],
      builtinEntityMap('technology'), // empty
      undefined,
      builtinVariants('technology'),
    );
    expect(out).toEqual(['卡怀·伦纳德得了30分']);
  });
});

describe('prompt injection for NBA content', () => {
  it('marks the glossary as mandatory on sports.nba', () => {
    const system = buildTranslationSystem('English', 'Simplified Chinese', {
      domain: 'sports.nba',
      entities: NBA,
    });
    expect(system).toContain('MANDATORY');
    expect(system).toContain('NEVER invent');
    expect(system).toContain('科怀·伦纳德');
  });

  it('adds no NBA mandate on other domains', () => {
    const system = buildTranslationSystem('English', 'Simplified Chinese', {
      domain: 'finance',
      entities: { SEC: '美国证监会' },
    });
    expect(system).not.toContain('MANDATORY');
  });
});

describe('TranslationService with builtin glossary (two-title regression)', () => {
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

  it('normalizes both titles to one canonical rendering set', async () => {
    const service = new TranslationService(createDefaultRegistry());
    const memory = new EntityMemory();

    // Title 1: the model deviates to 卡怀·伦纳德 and reports it.
    fetchMock.mockResolvedValueOnce(
      llmResponse({
        translations: ['卡怀·伦纳德的交易对猛龙来说风险很大，但值得。'],
        entities: { 'Kawhi Leonard': '卡怀·伦纳德', Raptors: '猛龙' },
      }),
    );
    const first = await service.translate({
      texts: [TITLE_1],
      from: 'en',
      to: 'zh-CN',
      context: { domain: 'sports.nba', entities: memory.snapshot() },
    });
    memory.recordAll(first.entities);
    expect(first.translations[0]).toContain('科怀·伦纳德');
    expect(first.translations[0]).not.toContain('卡怀·伦纳德');
    // The builtin entity is never "learned" — it can't be overwritten by the
    // model's first output.
    expect(first.entities?.['Kawhi Leonard']).toBeUndefined();
    expect(memory.get('Kawhi Leonard')).toBeUndefined();

    // Title 2: a different wrong variant appears unreported in the output.
    fetchMock.mockResolvedValueOnce(
      llmResponse({
        translations: ['卡瓦伊·伦纳德转会猛龙的交易被搁置，直到快船的调查结束。'],
        entities: { Clippers: '快船' },
      }),
    );
    const second = await service.translate({
      texts: [TITLE_2],
      from: 'en',
      to: 'zh-CN',
      context: { domain: 'sports.nba', entities: memory.snapshot() },
    });

    // Kawhi Leonard: exactly one rendering across both titles.
    expect(second.translations[0]).toContain('科怀·伦纳德');
    expect(second.translations[0]).not.toContain('卡瓦伊');
    expect(second.translations[0]).not.toContain('卡怀');
    // Raptors and Clippers consistent with the builtin canonical forms.
    expect(first.translations[0]).toContain('猛龙');
    expect(second.translations[0]).toContain('猛龙');
    expect(second.translations[0]).toContain('快船');

    // Both requests carried the builtin glossary + mandate in the system prompt.
    for (const call of fetchMock.mock.calls) {
      const body = JSON.parse(String((call[1] as RequestInit).body)) as {
        messages: Array<{ content: string }>;
      };
      expect(body.messages[0]!.content).toContain('科怀·伦纳德');
      expect(body.messages[0]!.content).toContain('MANDATORY');
    }
  });

  it('builtin rendering beats a conflicting rendering learned first', async () => {
    const service = new TranslationService(createDefaultRegistry());
    // Page memory learned the wrong rendering earlier (e.g. pre-0.5.1 cache).
    const context = {
      domain: 'sports.nba',
      entities: { 'Kawhi Leonard': '卡怀·伦纳德' },
    };
    fetchMock.mockResolvedValueOnce(
      llmResponse({ translations: ['卡怀·伦纳德投篮'] }),
    );
    const out = await service.translate({
      texts: ['Kawhi Leonard shoots'],
      from: 'en',
      to: 'zh-CN',
      context,
    });
    expect(out.translations[0]).toBe('科怀·伦纳德投篮');
  });
});
