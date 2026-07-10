import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractEntityCandidates } from '@/services/translation/entityExtractor';
import {
  applyEntityConsistency,
  EntityMemory,
} from '@/services/translation/entityMemory';
import {
  buildTranslationSystem,
  parseReportedEntities,
} from '@/services/translation/openaiCompatible';
import { createDefaultRegistry } from '@/services/translation/registry';
import { TranslationService } from '@/services/translation/service';
import { __resetDbForTests } from '@/services/storage/db';
import { updateSettings } from '@/services/storage/settingsStore';
import { __clearChromeStorage } from './setup';

const REGRESSION_TEXT_1 = 'Kawhi Leonard trade is a big risk for the Raptors.';
const REGRESSION_TEXT_2 =
  'Kawhi Leonard trade to Raptors put on hold until Clippers investigation ends.';

describe('extractEntityCandidates', () => {
  it('finds the proper nouns in the regression sentences', () => {
    const out = extractEntityCandidates([REGRESSION_TEXT_1, REGRESSION_TEXT_2]);
    expect(out).toContain('Kawhi Leonard');
    expect(out).toContain('Raptors');
    expect(out).toContain('Clippers');
  });

  it('strips grammatical capitals and skips sentence-initial one-offs', () => {
    const out = extractEntityCandidates(['The Raptors beat everyone. Trade rumors continue.']);
    expect(out).toContain('Raptors');
    expect(out).not.toContain('The Raptors');
    expect(out).not.toContain('The');
    // "Trade" is capitalized only because it starts a sentence, appears once.
    expect(out).not.toContain('Trade');
  });

  it('keeps a sentence-initial word when it repeats mid-sentence', () => {
    const out = extractEntityCandidates(['Raptors won again.', 'Fans love the Raptors.']);
    expect(out).toContain('Raptors');
  });

  it('breaks candidate chains at a possessive boundary (curly apostrophe)', () => {
    const out = extractEntityCandidates([
      'Trade on hold until Clippers’ Aspiration investigation ends.',
    ]);
    expect(out).toContain('Clippers');
    expect(out).toContain('Aspiration');
    expect(out).not.toContain('Clippers’ Aspiration');
  });

  it('breaks candidate chains at a possessive boundary (straight apostrophe)', () => {
    const out = extractEntityCandidates([
      "Trade on hold until Clippers' Aspiration investigation ends.",
    ]);
    expect(out).toContain('Clippers');
    expect(out).toContain('Aspiration');
    expect(out).not.toContain("Clippers' Aspiration");
  });

  it("breaks at 's possessives and strips the marker", () => {
    const out = extractEntityCandidates(["Kawhi Leonard's Raptors debut is near."]);
    expect(out).toContain('Kawhi Leonard');
    expect(out).toContain('Raptors');
    expect(out).not.toContain("Kawhi Leonard's Raptors");
  });
});

describe('EntityMemory', () => {
  it('first rendering wins; later conflicts are ignored', () => {
    const mem = new EntityMemory();
    mem.record('Kawhi Leonard', '科怀·伦纳德', { domain: 'sports.nba' });
    mem.record('Kawhi Leonard', '莱昂纳德');
    expect(mem.get('kawhi leonard')?.target).toBe('科怀·伦纳德');
    expect(mem.size).toBe(1);
  });

  it('recordAll ignores empty values and snapshot maps source to target', () => {
    const mem = new EntityMemory();
    mem.recordAll({ Raptors: '猛龙队', Empty: '  ' });
    expect(mem.snapshot()).toEqual({ Raptors: '猛龙队' });
  });

  it('snapshot caps entries by how often they were seen', () => {
    const mem = new EntityMemory();
    mem.record('A', '甲');
    mem.record('B', '乙');
    mem.record('B', '乙');
    expect(Object.keys(mem.snapshot(1))).toEqual(['B']);
  });

  it('bridges to the quality glossary shape', () => {
    const mem = new EntityMemory();
    mem.record('Raptors', '猛龙队', { domain: 'sports.nba' });
    expect(mem.toGlossary()).toEqual({
      Raptors: { translation: '猛龙队', domain: 'sports.nba' },
    });
  });
});

describe('prompt injection', () => {
  it('includes domain, known entities, and the entity-report instruction', () => {
    const system = buildTranslationSystem(
      'English',
      'Simplified Chinese',
      { domain: 'sports.nba', entities: { 'Kawhi Leonard': '科怀·伦纳德' } },
      ['Kawhi Leonard', 'Raptors'],
    );
    expect(system).toContain('"sports.nba"');
    expect(system).toContain('KNOWN ENTITY TRANSLATIONS');
    expect(system).toContain('{"Kawhi Leonard":"科怀·伦纳德"}');
    expect(system).toContain('"entities"');
    expect(system).toContain('"Raptors"');
  });

  it('is byte-identical to the legacy prompt without context', () => {
    const system = buildTranslationSystem('English', 'Simplified Chinese');
    expect(system).not.toContain('KNOWN ENTITY TRANSLATIONS');
    expect(system).not.toContain('entities');
  });

  it('always carries the faithfulness constraint (with and without context)', () => {
    for (const system of [
      buildTranslationSystem('English', 'Simplified Chinese'),
      buildTranslationSystem('English', 'Simplified Chinese', {
        domain: 'sports.nba',
        entities: { Lakers: '湖人' },
      }),
    ]) {
      expect(system).toContain('must stay attached to the same clause or entity they modify');
      expect(system).toContain('Never drop or re-scope a temporal anchor');
      expect(system).toContain('"days after"');
      expect(system).toContain('"after eight seasons"');
    }
  });

  it('parses the reported entities object leniently', () => {
    expect(
      parseReportedEntities('{"translations":["x"],"entities":{"Raptors":"猛龙队","bad":1}}'),
    ).toEqual({ Raptors: '猛龙队' });
    expect(parseReportedEntities('{"translations":["x"]}')).toBeUndefined();
    expect(parseReportedEntities('not json')).toBeUndefined();
  });

  it('rejects hedged renderings with alternatives joined by "/"', () => {
    expect(
      parseReportedEntities(
        '{"translations":["x"],"entities":{"Aspiration":"野心/ Aspiration","Raptors":"猛龙"}}',
      ),
    ).toEqual({ Raptors: '猛龙' });
    expect(
      parseReportedEntities('{"translations":["x"],"entities":{"Aspiration":"野心/Aspiration"}}'),
    ).toBeUndefined();
  });

  it('instructs the model that renderings must match the translation and never use "/"', () => {
    const system = buildTranslationSystem(
      'English',
      'Simplified Chinese',
      { domain: 'sports.nba', entities: {} },
      ['Aspiration'],
    );
    expect(system).toContain('never multiple alternatives joined by "/"');
    expect(system).toContain('exactly the single form that appears in your translation');
  });
});

describe('applyEntityConsistency', () => {
  it('replaces a source kept verbatim in the output with the stored rendering', () => {
    const out = applyEntityConsistency(
      ['Kawhi Leonard is great'],
      ['Kawhi Leonard 很棒'],
      { 'Kawhi Leonard': '科怀·伦纳德' },
    );
    expect(out).toEqual(['科怀·伦纳德 很棒']);
  });

  it("replaces the model's own reported alternative rendering", () => {
    const out = applyEntityConsistency(
      ['Kawhi Leonard is great'],
      ['莱昂纳德很棒'],
      { 'Kawhi Leonard': '科怀·伦纳德' },
      { 'Kawhi Leonard': '莱昂纳德' },
    );
    expect(out).toEqual(['科怀·伦纳德很棒']);
  });

  it('never rewrites inside a longer name or Latin word', () => {
    // 莱昂纳德 is glued to 科怀· — replacing it would corrupt the full name.
    const glued = applyEntityConsistency(
      ['Kawhi Leonard is great'],
      ['科怀·莱昂纳德很棒'],
      { 'Kawhi Leonard': '科怀·伦纳德' },
      { 'Kawhi Leonard': '莱昂纳德' },
    );
    expect(glued).toEqual(['科怀·莱昂纳德很棒']);
    // "AI" inside "SAID" must not become 人工智能.
    const latin = applyEntityConsistency(['SAID AI'], ['SAID AI'], { AI: '人工智能' });
    expect(latin).toEqual(['SAID 人工智能']);
  });

  it('leaves outputs alone when already consistent or entity absent', () => {
    const out = applyEntityConsistency(
      ['Kawhi Leonard shot', 'No entities here'],
      ['科怀·伦纳德投篮', '这里没有'],
      { 'Kawhi Leonard': '科怀·伦纳德' },
    );
    expect(out).toEqual(['科怀·伦纳德投篮', '这里没有']);
  });
});

describe('TranslationService entity pipeline (regression)', () => {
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

  it('keeps Kawhi Leonard / Raptors / Clippers consistent across batches', async () => {
    const service = new TranslationService(createDefaultRegistry());
    const memory = new EntityMemory(); // plays the content script's role

    // Batch 1: the model picks renderings and reports them.
    fetchMock.mockResolvedValueOnce(
      llmResponse({
        translations: ['科怀·伦纳德的交易对猛龙队来说风险很大。'],
        entities: { 'Kawhi Leonard': '科怀·伦纳德', Raptors: '猛龙队' },
      }),
    );
    // domain 'general' → no built-in glossary; this exercises the pure
    // learned-memory path (built-in priority is covered in its own suite).
    const first = await service.translate({
      texts: [REGRESSION_TEXT_1],
      from: 'en',
      to: 'zh-CN',
      context: { domain: 'general', entities: memory.snapshot() },
    });
    expect(first.translations[0]).toContain('科怀·伦纳德');
    expect(first.entities).toMatchObject({ 'Kawhi Leonard': '科怀·伦纳德', Raptors: '猛龙队' });
    memory.recordAll(first.entities);

    // Batch 2: the model deviates (莱昂纳德) despite the injected map — the
    // service must pin the stored rendering.
    fetchMock.mockResolvedValueOnce(
      llmResponse({
        translations: ['莱昂纳德转会猛龙队的交易被搁置，直到快船队调查结束。'],
        entities: { 'Kawhi Leonard': '莱昂纳德', Raptors: '猛龙队', Clippers: '快船队' },
      }),
    );
    const second = await service.translate({
      texts: [REGRESSION_TEXT_2],
      from: 'en',
      to: 'zh-CN',
      context: { domain: 'general', entities: memory.snapshot() },
    });
    memory.recordAll(second.entities);

    // Kawhi Leonard: one rendering everywhere.
    expect(second.translations[0]).toContain('科怀·伦纳德');
    expect(second.translations[0]).not.toContain('莱昂纳德');
    // Raptors and Clippers consistent and remembered for the rest of the page.
    expect(second.translations[0]).toContain('猛龙队');
    expect(memory.get('Raptors')?.target).toBe('猛龙队');
    expect(memory.get('Clippers')?.target).toBe('快船队');
    expect(memory.get('Kawhi Leonard')?.target).toBe('科怀·伦纳德');

    // The second request's system prompt carried the established map.
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(secondBody.messages[0]!.content).toContain('科怀·伦纳德');
    expect(secondBody.messages[0]!.content).toContain('KNOWN ENTITY TRANSLATIONS');
  });

  it('keys the cache on the entity renderings that apply to the text', async () => {
    const service = new TranslationService(createDefaultRegistry());
    fetchMock.mockImplementation(async () => llmResponse({ translations: ['科怀·伦纳德投篮'] }));
    const ctx = { entities: { 'Kawhi Leonard': '科怀·伦纳德' } };
    await service.translate({ texts: ['Kawhi Leonard shoots'], from: 'en', to: 'zh-CN', context: ctx });
    await service.translate({ texts: ['Kawhi Leonard shoots'], from: 'en', to: 'zh-CN', context: ctx });
    expect(fetchMock).toHaveBeenCalledTimes(1); // same renderings → cache hit

    await service.translate({
      texts: ['Kawhi Leonard shoots'],
      from: 'en',
      to: 'zh-CN',
      context: { entities: { 'Kawhi Leonard': '莱昂纳德' } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // different rendering → new key
  });
});
