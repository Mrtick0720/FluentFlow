import { describe, expect, it } from 'vitest';
import { parseDictionaryApiResponse } from '@/services/dictionary/service';
import { pronunciationTarget } from '@/shared/pronunciation';

describe('pronunciationTarget', () => {
  it('treats a single English word as a word lookup', () => {
    expect(pronunciationTarget('  hello ', 'auto')).toEqual({ kind: 'word', text: 'hello' });
    expect(pronunciationTarget('don’t', 'en')).toEqual({ kind: 'word', text: "don't" });
    expect(pronunciationTarget('well-known', 'auto')).toEqual({ kind: 'word', text: 'well-known' });
  });

  it('reads English phrases and sentences aloud as text', () => {
    expect(pronunciationTarget('How are you?', 'auto')).toEqual({ kind: 'text', text: 'How are you?' });
  });

  it('offers nothing for other languages, empty or explicit non-English input', () => {
    expect(pronunciationTarget('你好', 'auto')).toBeNull();
    expect(pronunciationTarget('hello 你好', 'auto')).toBeNull();
    expect(pronunciationTarget('', 'auto')).toBeNull();
    expect(pronunciationTarget('123', 'auto')).toBeNull();
    expect(pronunciationTarget('hello', 'fr')).toBeNull();
    expect(pronunciationTarget('a'.repeat(501), 'auto')).toBeNull();
  });
});

describe('parseDictionaryApiResponse pronunciations', () => {
  const audio = (name: string) => `https://api.dictionaryapi.dev/media/pronunciations/en/${name}`;

  it('groups IPA and recordings by accent (UK first)', () => {
    const entry = parseDictionaryApiResponse('water', [
      {
        phonetics: [
          { text: '/ˈwɔːtə/', audio: audio('water-uk.mp3') },
          { text: '/ˈwɔtɚ/', audio: audio('water-us.mp3') },
        ],
        meanings: [],
      },
    ]);
    expect(entry.pronunciations).toEqual([
      { accent: 'uk', ipa: '/ˈwɔːtə/', audioUrl: audio('water-uk.mp3') },
      { accent: 'us', ipa: '/ˈwɔtɚ/', audioUrl: audio('water-us.mp3') },
    ]);
  });

  it('gives a stray IPA to the missing half of the UK/US pair', () => {
    // Shape of the real "hello" response: AU + UK recordings, US IPA only.
    const entry = parseDictionaryApiResponse('hello', [
      {
        phonetics: [
          { audio: audio('hello-au.mp3') },
          { text: '/həˈləʊ/', audio: audio('hello-uk.mp3') },
          { text: '/həˈloʊ/', audio: '' },
        ],
        meanings: [],
      },
    ]);
    expect(entry.pronunciations).toEqual([
      { accent: 'uk', ipa: '/həˈləʊ/', audioUrl: audio('hello-uk.mp3') },
      { accent: 'us', ipa: '/həˈloʊ/' },
      { accent: 'au', ipa: undefined, audioUrl: audio('hello-au.mp3') },
    ]);
  });

  it('labels a recording that came without IPA, across entries', () => {
    const entry = parseDictionaryApiResponse('cat', [
      { phonetics: [{ audio: audio('cat-us.mp3') }], meanings: [] },
      { phonetics: [{ text: '/kæt/' }], meanings: [] },
    ]);
    expect(entry.pronunciations).toEqual([{ accent: 'us', ipa: '/kæt/', audioUrl: audio('cat-us.mp3') }]);
  });

  it('keeps an accent-less IPA when there is no UK/US data', () => {
    const entry = parseDictionaryApiResponse('foo', [{ phonetics: [{ text: '/fuː/' }], meanings: [] }]);
    expect(entry.pronunciations).toEqual([{ accent: 'other', ipa: '/fuː/' }]);
    expect(entry.ipa).toBe('/fuː/');
  });

  it('omits pronunciations when the response has none', () => {
    expect(parseDictionaryApiResponse('x', [{ meanings: [] }]).pronunciations).toBeUndefined();
  });
});
