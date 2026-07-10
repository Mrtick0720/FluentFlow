import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseQualityJson, qualitySystemPrompt, qualityTranslate } from '@/services/translation/quality';

describe('qualitySystemPrompt faithfulness constraint', () => {
  it('requires modifier clauses to stay attached and temporal anchors kept', () => {
    const system = qualitySystemPrompt('en', 'zh-CN');
    expect(system).toContain('FAITHFUL RESTRUCTURING');
    expect(system).toContain('stay attached to the same clause or entity they modify');
    expect(system).toContain('never drop or re-scope a temporal anchor');
    expect(system).toContain('"days after"');
    expect(system).toContain('"after eight seasons"');
    // The restructuring license it constrains is still present.
    expect(system).toContain('You may split long sentences');
  });
});

describe('qualitySystemPrompt discourse coherence', () => {
  const system = qualitySystemPrompt('en', 'zh-CN');

  it('adds the DISCOURSE COHERENCE section with the context-only rule', () => {
    expect(system).toContain('DISCOURSE COHERENCE');
    expect(system).toContain('Translate ONLY the current "text"');
    expect(system).toContain('never output any words from the neighbouring sentences');
  });

  it('covers the Some/Others contrastive-pair regression', () => {
    expect(system).toContain('Contrastive pairs stay parallel');
    expect(system).toContain('一些球队');
    expect(system).toContain('其他球队');
    expect(system).toContain('NOT 其他人');
  });

  it('covers pronoun, demonstrative, and former/latter resolution', () => {
    expect(system).toContain('"He" / "She" / "They"');
    expect(system).toContain('explicit noun instead of an ambiguous pronoun');
    expect(system).toContain('"This decision"');
    expect(system).toContain('"The former" / "the latter"');
    expect(system).toContain('resolve using the neighbouring context');
  });

  it('never licenses invention', () => {
    expect(system).toContain('Never invent information');
    expect(system).toContain('only make an existing reference explicit');
  });

  it('does not weaken the existing rules', () => {
    expect(system).toContain('FAITHFUL RESTRUCTURING'); // temporal attachment
    expect(system).toContain('PROPER NAMES');           // entity glossary policy
    expect(system).toContain('GLOSSARY');               // terminology consistency
    expect(system).toContain('Translate every technical term the SAME way');
  });
});

describe('qualityTranslate neighbour handling', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends before/after as reference and emits only per-sentence translations', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  translations: ['一些球队保留了阵容灵活性。', '其他球队则继续运作。'],
                  domain: 'sports.nba',
                  glossary: {},
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const out = await qualityTranslate(
      'custom',
      {
        segments: [
          { text: 'Some teams have preserved roster flexibility.', after: 'Others keep making moves.' },
          { text: 'Others keep making moves.', before: 'Some teams have preserved roster flexibility.' },
        ],
        from: 'en',
        to: 'zh-CN',
      },
      { baseUrl: 'https://x/v1', model: 'm', apiKey: 'sk' },
    );

    // Neighbours were attached to the request for interpretation…
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body)) as {
      messages: Array<{ content: string }>;
    };
    const payload = JSON.parse(body.messages[1]!.content) as {
      segments: Array<{ text: string; before?: string; after?: string }>;
    };
    expect(payload.segments[0]!.after).toBe('Others keep making moves.');
    expect(payload.segments[1]!.before).toBe('Some teams have preserved roster flexibility.');

    // …and the output is exactly one translation per sentence, no neighbour text.
    expect(out.translations).toEqual(['一些球队保留了阵容灵活性。', '其他球队则继续运作。']);
    expect(out.translations[0]).not.toContain('其他');
    expect(out.translations[1]).not.toContain('一些球队');
  });
});

describe('parseQualityJson', () => {
  it('parses translations, domain, and a domain-tagged glossary', () => {
    const out = parseQualityJson(
      'custom',
      JSON.stringify({
        translations: ['对齐陷阱', '一段正文'],
        domain: 'AI',
        glossary: { alignment: { translation: '对齐', domain: 'AI' } },
      }),
      2,
    );
    expect(out.translations).toEqual(['对齐陷阱', '一段正文']);
    expect(out.domain).toBe('AI');
    expect(out.glossary).toEqual({ alignment: { translation: '对齐', domain: 'AI' } });
  });

  it('tags a bare "term": "translation" entry with the response domain', () => {
    const out = parseQualityJson(
      'custom',
      JSON.stringify({ translations: ['x'], domain: 'Finance', glossary: { position: '仓位' } }),
      1,
    );
    expect(out.glossary).toEqual({ position: { translation: '仓位', domain: 'Finance' } });
  });

  it('tolerates a missing glossary and domain', () => {
    const out = parseQualityJson('custom', JSON.stringify({ translations: ['你好'] }), 1);
    expect(out.translations).toEqual(['你好']);
    expect(out.glossary).toEqual({});
    expect(out.domain).toBeUndefined();
  });

  it('strips code fences before parsing', () => {
    const out = parseQualityJson('custom', '```json\n{"translations":["嗨"]}\n```', 1);
    expect(out.translations).toEqual(['嗨']);
  });

  it('throws when the translation count does not match', () => {
    expect(() =>
      parseQualityJson('custom', JSON.stringify({ translations: ['只有一个'] }), 2),
    ).toThrow(/expected 2 translations/);
  });

  it('throws on invalid JSON', () => {
    expect(() => parseQualityJson('custom', 'not json at all', 1)).toThrow(/valid JSON/);
  });

  it('ignores glossary entries without a string translation', () => {
    const out = parseQualityJson(
      'custom',
      JSON.stringify({
        translations: ['x'],
        glossary: { a: { translation: '甲', domain: 'Law' }, b: { note: 5 } },
      }),
      1,
    );
    expect(out.glossary).toEqual({ a: { translation: '甲', domain: 'Law' } });
  });
});
