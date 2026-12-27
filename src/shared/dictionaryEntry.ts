import type { DictionaryEntry } from '@/types/models';

/** Preserve the distinction between a word definition and a character breakdown when saving. */
export function dictionaryGloss(entry?: DictionaryEntry): string {
  if (!entry) return '';
  if (entry.characterBreakdown) {
    return '【逐字释义，非完整词义】\n' + entry.senses.map(sense => `${sense.partOfSpeech}：${sense.meaningTranslation ?? sense.meaning}`).join('\n');
  }
  const sense = entry.senses[0];
  return sense?.meaningTranslation ?? sense?.meaning ?? '';
}
