import { dictionaryGloss } from '@/shared/dictionaryEntry';
import { describe, expect, it, vi } from 'vitest';
import { isChineseLookup, wordSpeechLanguage, wordSpeechText } from '@/shared/chinese';
import { localChineseEntry, parseChineseEntry } from '@/services/dictionary/chinese';
import { DictionaryService } from '@/services/dictionary/service';
import { DEFAULT_SETTINGS } from '@/shared/settings';
vi.mock('@/services/storage/settingsStore', () => ({ getSettings: async () => ({...DEFAULT_SETTINGS, cache: {...DEFAULT_SETTINGS.cache, enabled: false}}) }));

describe('Chinese learning lookup', () => {
  it('routes single Chinese characters and short words, not sentences or English', () => {
    for (const text of ['钼', ' 银行 ', '二硫化钼', '鉬', '𠮷']) expect(isChineseLookup(text)).toBe(true);
    for (const text of ['', 'hello', '这是一句中文。', '中文 English', '一'.repeat(13), '翻五倍啊']) expect(isChineseLookup(text)).toBe(false);
    expect(wordSpeechLanguage('钼')).toBe('zh-CN');
    expect(wordSpeechLanguage('hello')).toBe('en-US');
    expect(wordSpeechText('行', '这家银行开门了。')).toBe('这家银行开门了。');
    expect(wordSpeechText('钼')).toBe('钼');
    expect(wordSpeechText('hello', 'hello world')).toBe('hello');
    expect(wordSpeechText('行', '无关句子')).toBe('行');
  });
  it('provides a useful offline entry for the screenshot character and traditional variant', async () => {
    const entry = (await localChineseEntry('钼'))!;
    expect(entry.pinyin).toBe('mù');
    expect(entry.senses[0]!.meaning).toContain('金属');
    expect(entry.examples).toHaveLength(3);
    expect((await localChineseEntry('鉬'))?.pinyin).toBe('mù');
    expect((await localChineseEntry('龘'))?.pinyin).toBeTruthy();
    expect((await localChineseEntry('跟'))?.examples).toHaveLength(3);
  });
  it('validates structured answers and retains exactly three examples', () => {
    const raw = JSON.stringify({pinyin:'háng', meaning:'这里指银行等机构。', examples:['这家银行很近。', '我去银行取钱。', '银行今天营业。', '多余。']});
    expect(parseChineseEntry('行', '```json\n'+raw+'\n```').examples).toHaveLength(3);
    expect(() => parseChineseEntry('行', '{"pinyin":"háng","meaning":"意思","examples":[1]}')).toThrow();
    expect(() => parseChineseEntry('行', 'not json')).toThrow();
  });
  it('does not send Chinese to the English dictionary or translation engine without AI', async () => {
    const translate = vi.fn();
    const ai = {isConfigured: async () => false, complete: vi.fn()};
    const service = new DictionaryService({translate} as any, ai as any);
    expect((await service.lookup('钼')).pinyin).toBe('mù');
    expect(translate).not.toHaveBeenCalled();
    const unknown = await service.lookup('陌生词');
    expect(unknown.senses.length).toBeGreaterThan(0);
    expect(unknown.notice).not.toContain('AI');
    const saved = dictionaryGloss(unknown);
    expect(saved).toContain('非完整词义');
    expect(saved).toContain('陌：');
    expect(saved).toContain('生：');
    expect(saved).toContain('词：');
  });
  it('keeps basic Chinese lookup local even when an AI provider exists', async () => {
    const complete = vi.fn();
    const service = new DictionaryService({} as any, {isConfigured: async () => true, complete} as any);
    const entry = await service.lookup('啊', '翻五倍啊？');
    expect(entry.senses[0]!.meaning.length).toBeLessThan(180);
    expect(entry.examples).toHaveLength(3);
    expect(entry.notice).toBeUndefined();
    await service.lookup('行', '这家银行。');
    expect(complete).not.toHaveBeenCalled();
  });
});
