import { describe, expect, it } from 'vitest';
import {
  assessTranslationRisk,
  RISK_CONFIG,
} from '@/services/translation/riskDetector';

const LAKERS =
  "Days after announcing he would leave the Los Angeles Lakers after eight seasons, the NBA's all-time leading scorer still hasn't revealed where he'll play in his 24th season.";

describe('assessTranslationRisk — temporal detection', () => {
  it('scores the exact Lakers double-after sentence as high risk with structured reasons', () => {
    const a = assessTranslationRisk({ text: LAKERS, sourceLanguage: 'en' });
    expect(a.level).toBe('high');
    expect(a.score).toBeGreaterThanOrEqual(RISK_CONFIG.validateThreshold);
    const temporal = a.signals.find((s) => s.type === 'temporal_marker');
    expect(temporal?.matches).toEqual(['after', 'after']);
    expect(temporal?.weight).toBe(2 * RISK_CONFIG.weights.temporalMarker);
    expect(a.signals.some((s) => s.type === 'temporal_nesting')).toBe(true);
  });

  it('keeps an ordinary single temporal marker below the validation threshold', () => {
    const a = assessTranslationRisk({
      text: 'After dinner, the family gathered around the television to watch the second half of the game.',
      sourceLanguage: 'en',
    });
    expect(a.score).toBeLessThan(RISK_CONFIG.validateThreshold);
    expect(a.level).toBe('low');
  });

  it('does not match markers inside unrelated words', () => {
    const a = assessTranslationRisk({
      text: 'The aftermath of the storm left the beforehand-prepared shelters completely untouched everywhere.',
      sourceLanguage: 'en',
    });
    expect(a.signals.find((s) => s.type === 'temporal_marker')).toBeUndefined();
  });
});

describe('assessTranslationRisk — overlap deduplication', () => {
  it('counts "not only" once as a phrase, never again as bare "not"/"only"', () => {
    const a = assessTranslationRisk({
      text: 'He wanted not only the championship title but also genuine respect from the veteran players.',
      sourceLanguage: 'en',
    });
    const scope = a.signals.find((s) => s.type === 'negation_scope');
    expect(scope?.matches).toEqual(['not only']);
    expect(scope?.weight).toBe(RISK_CONFIG.weights.scopePhrase);
  });

  it('is deterministic and emits signals in stable order', () => {
    const first = assessTranslationRisk({ text: LAKERS, sourceLanguage: 'en' });
    const second = assessTranslationRisk({ text: LAKERS, sourceLanguage: 'en' });
    expect(second).toEqual(first);
    expect(first.signals.map((s) => s.type)).toEqual([
      'temporal_marker',
      'temporal_nesting',
      'negation_scope',
      'pronoun_density',
    ]);
  });
});

describe('assessTranslationRisk — discourse detection', () => {
  const SOME = 'Some teams have preserved roster flexibility in hopes of landing the superstar this summer.';
  const OTHERS =
    'Others have continued making moves without hesitation, keeping an eye on the decision of the offseason.';

  it('flags sentence-initial Others as a paired discourse risk when before contains Some', () => {
    const a = assessTranslationRisk({ text: OTHERS, before: SOME, sourceLanguage: 'en' });
    const c = a.signals.find((s) => s.type === 'contrastive_discourse');
    expect(c?.matches).toContain('others');
    expect(c?.weight).toBe(RISK_CONFIG.weights.contrastivePaired);
  });

  it('scores unpaired Others lower without the Some anchor', () => {
    const a = assessTranslationRisk({ text: OTHERS, sourceLanguage: 'en' });
    const c = a.signals.find((s) => s.type === 'contrastive_discourse');
    expect(c?.weight).toBe(RISK_CONFIG.weights.contrastiveUnpaired);
  });

  it('flags the former / the latter', () => {
    const a = assessTranslationRisk({
      text: 'The former is a defensive anchor, while the latter thrives in transition offense every single night.',
      sourceLanguage: 'en',
    });
    const c = a.signals.find((s) => s.type === 'contrastive_discourse');
    expect(c?.matches).toEqual(['the former', 'the latter']);
  });

  it('flags sentence-initial This + noun but not "This is"', () => {
    const withNoun = assessTranslationRisk({
      text: 'This decision will shape the franchise for the next decade regardless of the eventual outcome.',
      before: 'The team traded its captain yesterday.',
      sourceLanguage: 'en',
    });
    expect(withNoun.signals.some((s) => s.type === 'contrastive_discourse')).toBe(true);
    const copula = assessTranslationRisk({
      text: 'This is a pleasant enough afternoon for baseball down at the old stadium by the bay.',
      sourceLanguage: 'en',
    });
    expect(copula.signals.some((s) => s.type === 'contrastive_discourse')).toBe(false);
  });
});

describe('assessTranslationRisk — caps and skips', () => {
  it('caps length and clause-depth contributions', () => {
    const clause = 'when the rain fell, the crowd waited, the vendors packed, the lights dimmed,';
    const text = `The evening began quietly ${clause} ${clause} and everyone finally went home to rest for the night.`;
    const a = assessTranslationRisk({ text, sourceLanguage: 'en' });
    const length = a.signals.find((s) => s.type === 'sentence_length');
    const depth = a.signals.find((s) => s.type === 'clause_depth');
    expect(length!.weight).toBeLessThanOrEqual(RISK_CONFIG.caps.length);
    expect(depth!.weight).toBeLessThanOrEqual(RISK_CONFIG.caps.clause);
  });

  it('applies all skip rules', () => {
    expect(assessTranslationRisk({ text: LAKERS, isTitle: true }).skipped?.reason).toBe('title');
    expect(assessTranslationRisk({ text: 'Share article' }).skipped?.reason).toBe('short_fragment');
    expect(assessTranslationRisk({ text: LAKERS, sourceLanguage: 'ja' }).skipped?.reason).toBe('non_english');
    expect(
      assessTranslationRisk({
        text: '这是一个足够长的中文句子，专门用来验证非英文来源的文本会被风险检测器直接跳过的逻辑分支。',
      }).skipped?.reason,
    ).toBe('non_english');
    expect(
      assessTranslationRisk({ text: 'const x = { a: 1 }; function foo() { return x.a; }' }).skipped?.reason,
    ).toBe('code');
    expect(
      assessTranslationRisk({
        text: 'Kawhi Leonard Toronto Raptors Los Angeles Clippers',
        entities: ['Kawhi Leonard', 'Toronto Raptors', 'Los Angeles Clippers'],
      }).skipped?.reason,
    ).toBe('glossary_dominated');
    expect(
      assessTranslationRisk({
        text: 'The weather stayed pleasant and calm throughout the whole afternoon in the park.',
        sourceLanguage: 'en',
      }).skipped?.reason,
    ).toBe('no_signal');
  });

  it('skipped assessments carry zero score and level none', () => {
    const a = assessTranslationRisk({ text: 'Share article' });
    expect(a).toEqual({ score: 0, level: 'none', signals: [], skipped: { reason: 'short_fragment' } });
  });
});
