/**
 * What goes from a FluentFlow lookup into Koilingo (the user's English app).
 * Document ids and shapes must match Koilingo's index.html: `wid`/`addWord`
 * for the word book, `sents/<id>` for the sentence book.
 */
import { detectQuickLanguage } from './quickLanguage';

export interface KoilingoLookup {
  text: string;
  translation: string;
  /** Language the user chose or that was detected; omitted = detect. */
  from?: string;
  /** Omitted for dictionary cards, whose gloss may be missing or in English. */
  to?: string;
  /** The sentence a selected word came from; used only to recognise its language. */
  context?: string;
}

export interface KoilingoEntry {
  kind: 'word' | 'sentence';
  id: string;
  en: string;
  zh: string;
}

export interface KoilingoStatus {
  signedIn: boolean;
  email?: string;
  enabled: boolean;
  /** Lookups waiting for the network. */
  pending: number;
  error?: string;
}

const MAX_SENTENCE = 600;
const SOURCE = '翻译插件';

const slug = (en: string, max: number) =>
  en.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, max) || 'w';

/** Same id as Koilingo's `wid`. */
export const wordId = (en: string) => slug(en, 60);

/** Long sentences can share a beginning, so the id also carries a hash of all of it. */
export function sentenceId(en: string): string {
  const key = en.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return `${slug(en, 40).replace(/-$/, '')}-${h.toString(36)}`;
}

const HAN = /\p{Script=Han}/u;
const isChinese = (lang: string) => lang === 'zh' || lang.startsWith('zh-');
const SUBJECT = /^(i|you|he|she|it|we|they|this|that|these|those|there|who|what|where|when|why|how|let's|don't|can|could|do|does|did|is|are|am|was|were|will|would)('(m|s|re|ve|ll|d))?$/;
const WORD = /^[A-Za-z]+(['’.-][A-Za-z]+)*$/;

/** null = nothing to record (not an English–Chinese pair, or not language at all). */
export function toKoilingoEntry(lookup: KoilingoLookup): KoilingoEntry | null {
  const text = lookup.text.trim();
  let translation = lookup.translation.trim();
  if (!text || (!translation && lookup.to)) return null;
  const from = lookup.from && lookup.from !== 'auto' ? lookup.from : detectQuickLanguage(text);
  // Koilingo looks the meaning up itself when the dictionary had no Chinese one.
  if (!lookup.to && from === 'en' && !HAN.test(translation)) translation = '';
  const target = lookup.to ?? (translation ? detectQuickLanguage(translation) : 'zh-CN');
  let en: string;
  let zh: string;
  if (from === 'en' && isChinese(target)) [en, zh] = [text, translation];
  else if (isChinese(from) && target === 'en') [en, zh] = [translation, text];
  else return null;
  // Selected from a Malay page: a lone word looks like English, its sentence does not.
  if (lookup.context && from === 'en' && detectQuickLanguage(lookup.context) === 'ms') return null;
  if ((zh && !HAN.test(zh)) || HAN.test(en) || !/[a-z]/i.test(en)) return null;
  if (/^\S*(:\/\/|@|www\.)\S*$/.test(en)) return null;

  en = en.replace(/[^\S\n]+/g, ' ');
  const bare = en.replace(/^[\s"'“”‘’([]+|[\s"'“”‘’)\],;:]+$/g, '');
  const tokens = bare.split(/\s+/);
  const punctuated = /[.!?…]$/.test(bare) && tokens.length > 1;
  if (tokens.length <= 3 && !punctuated) {
    const phrase = bare.replace(/[.!?…]+$/, '');
    const parts = phrase.split(/\s+/);
    // Codes, passwords, numbers and the like are not vocabulary.
    if (!parts.every((p) => WORD.test(p) && p.length <= 30)) return null;
    const first = parts[0]!.toLowerCase().replace('’', "'");
    if (parts.length === 1 || !SUBJECT.test(first)) return { kind: 'word', id: wordId(phrase), en: phrase, zh };
  }
  if (en.length > MAX_SENTENCE) return null;
  return { kind: 'sentence', id: sentenceId(en), en, zh };
}

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function koilingoDoc(entry: KoilingoEntry, now: Date): Record<string, unknown> {
  const added = day(now);
  if (entry.kind === 'sentence') {
    return { id: entry.id, en: entry.en, zh: entry.zh, lang: 'en', added, at: now.toISOString(), src: SOURCE };
  }
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { id: entry.id, en: entry.en, zh: entry.zh, ex: '', lang: 'en', due: day(due), reps: 0, added, src: SOURCE };
}

export const koilingoPath = (entry: KoilingoEntry) =>
  `${entry.kind === 'word' ? 'words' : 'sents'}/${entry.id}`;
