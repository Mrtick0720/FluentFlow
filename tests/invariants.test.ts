import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@/services/translation/invariants';

describe('negation parity', () => {
  it('passes when source negation appears as a Chinese negative', () => {
    const r = checkInvariants('The star has not revealed his decision.', '这位球星尚未透露他的决定。');
    expect(r.passed).toBe(true);
  });

  it('fails with evidence when target negation is missing', () => {
    const r = checkInvariants('The star has not revealed his decision.', '这位球星透露了他的决定。');
    expect(r.passed).toBe(false);
    expect(r.failures).toEqual([
      { type: 'missing_negation', sourceEvidence: ['not'], targetEvidence: [] },
    ]);
  });

  it("recognizes n't contractions and never/without", () => {
    expect(checkInvariants("He hasn't decided.", '他还没决定。').passed).toBe(true);
    expect(checkInvariants('He left without a word, never to return.', '他一言不发地离开了。').passed).toBe(true);
  });

  it('does not treat "No. 24" as negation', () => {
    const r = checkInvariants('He wears No. 24 for the team.', '他为球队身穿24号球衣。');
    expect(r.passed).toBe(true);
  });
});

describe('numeral parity', () => {
  it('accepts Chinese numerals for small values: eight ↔ 八', () => {
    expect(checkInvariants('He played eight seasons there.', '他在那里效力了八个赛季。').passed).toBe(true);
    expect(checkInvariants('He played eight seasons there.', '他在那里效力了8个赛季。').passed).toBe(true);
  });

  it('accepts 24th ↔ 第24个 and 第二十四个', () => {
    expect(checkInvariants('his 24th season', '他的第24个赛季').passed).toBe(true);
    expect(checkInvariants('his 24th season', '他的第二十四个赛季').passed).toBe(true);
  });

  it('fails with evidence when numbers vanish', () => {
    const r = checkInvariants('eight seasons before his 24th season', '他的赛季');
    expect(r.passed).toBe(false);
    const failure = r.failures.find((f) => f.type === 'missing_number')!;
    expect(failure.sourceEvidence).toContain('eight');
    expect(failure.sourceEvidence).toContain('24th');
  });

  it('normalizes thousands separators and accepts unit characters', () => {
    expect(checkInvariants('Over 1,000 fans waited.', '超过1000名球迷在等待。').passed).toBe(true);
    expect(checkInvariants('a hundred reasons', '有一百个理由').passed).toBe(true);
    expect(checkInvariants('two options', '两个选择').passed).toBe(true);
  });

  it('skips the idiomatic word "one"', () => {
    expect(checkInvariants('No one knew the answer.', '没有人知道答案。').passed).toBe(true);
  });
});

describe('entity presence', () => {
  const known = Object.freeze({ 'Kawhi Leonard': '科怀·伦纳德' });

  it('passes on the canonical rendering or the kept source form', () => {
    expect(checkInvariants('Kawhi Leonard scored.', '科怀·伦纳德得分。', known).passed).toBe(true);
    expect(checkInvariants('Kawhi Leonard scored.', 'Kawhi Leonard 得分。', known).passed).toBe(true);
  });

  it('fails when the entity disappears, reusing the existing map untouched', () => {
    const r = checkInvariants('Kawhi Leonard scored.', '那名球员得分。', known);
    expect(r.passed).toBe(false);
    expect(r.failures[0]).toMatchObject({ type: 'missing_entity', sourceEvidence: ['Kawhi Leonard'] });
  });
});

describe('purity', () => {
  it('never modifies inputs and tolerates empty translations', () => {
    const source = 'The star has not revealed his 24th season plans.';
    const translation = '这位球星透露了计划。';
    const r = checkInvariants(source, translation, Object.freeze({}));
    expect(r.passed).toBe(false);
    // Inputs are returned exactly as given elsewhere in the pipeline —
    // the check produces a report, never a rewrite.
    expect(translation).toBe('这位球星透露了计划。');
    expect(checkInvariants(source, '', undefined)).toEqual({ passed: true, failures: [] });
  });
});
