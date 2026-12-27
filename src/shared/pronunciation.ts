/**
 * What the quick-translate 读音 row should offer for the current input.
 * Phase 1 is English only: `word` → dictionary IPA (英 / 美) + recordings,
 * `text` → whole-text TTS. Anything else (other scripts, an explicit non-English
 * source language, very long text) gets no row.
 */
export type PronunciationTarget = { kind: 'word' | 'text'; text: string };

const WORD = /^[A-Za-z]+(?:['’-][A-Za-z]+)*$/;
// Plain English prose: Latin letters, digits, spaces and common punctuation.
const ENGLISH_TEXT = /^[A-Za-z0-9\s.,!?;:'’"“”()&%$\-–—/]+$/;
const MAX_TEXT = 500;

export function pronunciationTarget(input: string, from: string): PronunciationTarget | null {
  if (from !== 'auto' && from !== 'en') return null;
  const text = input.trim();
  if (!text || text.length > MAX_TEXT || !/[A-Za-z]/.test(text)) return null;
  if (WORD.test(text) && text.length <= 45) return { kind: 'word', text: text.replace(/’/g, "'") };
  return ENGLISH_TEXT.test(text) ? { kind: 'text', text } : null;
}
