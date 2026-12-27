/** Core data models for FluentFlow. Single source of truth. */

export type LanguageCode = string; // BCP-47-ish, e.g. 'en', 'zh-CN', 'auto'

export type DisplayMode = 'bilingual' | 'translation-only' | 'original' | 'side-by-side';

export type TranslationProviderId = 'google' | 'deepl' | 'openai' | 'azure' | 'custom' | 'anthropic';

export type ReviewStatus = 'new' | 'learning' | 'reviewing' | 'mastered';

export interface TranslationRecord {
  id: string;
  sourceText: string;
  translatedText: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  provider: TranslationProviderId;
  createdAt: number;
}

export interface Vocabulary {
  updatedAt?: number;
  id: string;
  word: string;
  translation: string;
  ipa?: string;
  partOfSpeech?: string;
  example?: string;
  exampleTranslation?: string;
  cefr?: 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
  sourceUrl?: string;
  sourceTitle?: string;
  createdAt: number;
  reviewStatus: ReviewStatus;
  tags: string[];
}

export interface Sentence {
  updatedAt?: number;
  id: string;
  text: string;
  translation: string;
  notes?: string;
  grammar?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  createdAt: number;
  tags: string[];
}

export interface SubtitleSegment {
  index: number;
  start: number; // seconds
  end: number; // seconds
  text: string;
  translation?: string;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  language: LanguageCode;
  kind: 'captions' | 'subtitles' | 'transcript';
  segments: SubtitleSegment[];
}

export interface Article {
  id: string;
  url: string;
  title: string;
  wordCount: number;
  finishedAt?: number;
  createdAt: number;
}

export interface ReadingSession {
  id: string;
  url: string;
  title?: string;
  startedAt: number;
  durationMs: number;
  kind: 'reading' | 'video';
}

export interface ReviewHistory {
  id: string;
  vocabularyId: string;
  reviewedAt: number;
  outcome: 'again' | 'hard' | 'good' | 'easy';
}

export interface AIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIConversation {
  id: string;
  title: string;
  pageUrl?: string;
  pageTitle?: string;
  messages: AIMessage[];
  createdAt: number;
  updatedAt: number;
}

export type PronunciationAccent = 'uk' | 'us' | 'au' | 'other';

export interface Pronunciation {
  accent: PronunciationAccent;
  ipa?: string;
  audioUrl?: string;
}

export interface DictionaryEntry {
  language?: 'zh';
  pinyin?: string;
  details?: string;
  characterBreakdown?: boolean;
  examples?: string[];
  notice?: string;
  source?: string;
  word: string;
  ipa?: string;
  audioUrl?: string;
  /** Per-accent IPA + recordings (UK / US first); absent on older cached entries. */
  pronunciations?: Pronunciation[];
  senses: Array<{
    partOfSpeech: string;
    meaning: string;
    meaningTranslation?: string;
    example?: string;
    synonyms: string[];
  }>;
  /** AI-enriched fields; present only when an AI provider is configured. */
  cefr?: Vocabulary['cefr'];
  collocations?: string[];
}

export interface StatsSnapshot {
  wordsLearned: number;
  sentencesCollected: number;
  readingTimeMs: number;
  videosWatched: number;
  articlesFinished: number;
}

export type TranslationErrorCode =
  | 'rate_limited'
  | 'auth'
  | 'network'
  | 'unsupported'
  | 'not_configured'
  | 'provider_error';

export interface AppError {
  code: TranslationErrorCode | 'internal' | 'permission_denied';
  message: string;
}
