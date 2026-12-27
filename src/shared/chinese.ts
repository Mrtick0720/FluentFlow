/** Short Han-only selections are dictionary lookups, independent of translation settings. */
export function isChineseLookup(text: string): boolean {
  const value = text.trim();
  return /^[\p{Script=Han}]+$/u.test(value) && Array.from(value).length <= 12
    && (Array.from(value).length === 1 || !/[啊呀吗呢吧哇]$/.test(value));
}

export function wordSpeechLanguage(text: string): 'zh-CN' | 'en-US' {
  return /\p{Script=Han}/u.test(text) ? 'zh-CN' : 'en-US';
}

/** Reading the original sentence gives Mandarin TTS context for polyphonic characters. */
export function wordSpeechText(word: string, context?: string): string {
  return isChineseLookup(word) && context?.includes(word) ? context.slice(0, 300) : word;
}
