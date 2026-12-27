import type {
  AIConversation,
  AIMessage,
  AppError,
  DictionaryEntry,
  DisplayMode,
  LanguageCode,
  Sentence,
  StatsSnapshot,
  TranslationProviderId,
  Vocabulary,
} from '@/types/models';
import type { ProviderSelection, UserSettings } from '@/shared/settings';
import type { SmartSentence } from '@/services/subtitle/smart';
import type { EntityMap, TranslationContext } from '@/services/translation/entityMemory';
import type { Glossary, QualitySegment } from '@/services/translation/quality';

/**
 * Typed RPC between contexts. Every request type maps to its request/response
 * payloads; both sides get compile-time checking through `sendRequest` and the
 * background router's handler map.
 */
export interface RequestMap {
  /** Record an English lookup in the user's Koilingo account (no-op when off or signed out). */
  'koilingo.record': {req:import('@/shared/koilingo').KoilingoLookup;res:null};
  'koilingo.status': {req:null;res:import('@/shared/koilingo').KoilingoStatus};
  'koilingo.login': {req:{email:string;password:string};res:import('@/shared/koilingo').KoilingoStatus};
  'koilingo.logout': {req:null;res:import('@/shared/koilingo').KoilingoStatus};
  'koilingo.setEnabled': {req:{enabled:boolean};res:import('@/shared/koilingo').KoilingoStatus};
  'speech.play': {req:{text:string;lang:import('@/services/speech/service').SpeechLanguage};res:{engine:'microsoft'|'cancelled'}};
  'speech.stop': {req:null;res:null};
  'backup.preview': {req:{raw:string};res:import('@/services/storage/backup').BackupSummary & {token:string}};
  'backup.import': {req:{token:string};res:import('@/services/storage/backup').BackupSummary};
  'risk.validation': {req:{outcome:import('@/services/translation/repair').RepairOutcome};res:null};
  'translation.cancel': { req: {requestId: string}; res: null };
  'translation.translate': {
    req: {
      requestId?: string;
      texts: string[];
      from: LanguageCode;
      to: LanguageCode;
      provider?: ProviderSelection;
      /** skip cache read (still writes) */
      refresh?: boolean;
      /** page domain + known entity renderings for cross-batch consistency */
      context?: TranslationContext;
      /** diagnostics only: marks page-sentence units for local risk counters
       * (Phase 1 validation pipeline); absent for subtitles/popup */
      kind?: 'page';
    };
    res: {
      translations: string[];
      provider: TranslationProviderId;
      /** entity renderings newly learned in this call */
      entities?: EntityMap;
    };
  };
  /** High-quality AI page translation: LLM + surrounding context + shared glossary. */
  'translation.translateQuality': {
    req: {
      model?:string;
      repair?:{previous:string;failures:string[]};
      requestId?: string;
      segments: QualitySegment[];
      from: LanguageCode;
      to: LanguageCode;
      provider?: ProviderSelection;
      domain?: string;
      glossary?: Glossary;
    };
    res: { translations: string[]; glossary: Glossary; domain?: string };
  };
  'dictionary.lookup': {
    req: { word: string; context?: string };
    res: DictionaryEntry;
  };
  /** AI enrichment (CEFR + collocations) fetched after the base entry renders. */
  'dictionary.enrich': {
    req: { word: string };
    res: { cefr?: Vocabulary['cefr']; collocations?: string[] };
  };
  'vocabulary.add': { req: Omit<Vocabulary, 'id' | 'createdAt'>; res: Vocabulary };
  'vocabulary.list': {
    req: { query?: string; tag?: string; status?: Vocabulary['reviewStatus'] };
    res: Vocabulary[];
  };
  'vocabulary.update': { req: Vocabulary; res: Vocabulary };
  'vocabulary.remove': { req: { id: string }; res: null };
  'vocabulary.import': { req: { items: Vocabulary[] }; res: { imported: number } };
  /** Flashcard review: updates review status and logs history. */
  'vocabulary.review': { req: { id: string; outcome: 'again' | 'good' }; res: Vocabulary };
  'sentences.add': { req: Omit<Sentence, 'id' | 'createdAt'>; res: Sentence };
  'sentences.list': { req: { query?: string; tag?: string }; res: Sentence[] };
  'sentences.update': { req: Sentence; res: Sentence };
  'sentences.remove': { req: { id: string }; res: null };
  'settings.get': { req: null; res: UserSettings };
  'settings.set': { req: { patch: Partial<UserSettings> }; res: UserSettings };
  'stats.record': {
    req:
      | { kind: 'reading-time' | 'video-time'; ms: number; url: string; title?: string }
      | { kind: 'video-watched' | 'article-finished'; url: string; title?: string };
    res: null;
  };
  'stats.get': { req: null; res: StatsSnapshot };
  'ai.complete': {
    req: { messages: AIMessage[]; cacheKey?: string };
    res: { text: string };
  };
  'conversations.list': { req: null; res: AIConversation[] };
  'conversations.save': { req: AIConversation; res: AIConversation };
  'conversations.remove': { req: { id: string }; res: null };
  'cache.clear': { req: { scope: 'translation' | 'dictionary' | 'ai' | 'all' }; res: null };
  /** List model ids from an OpenAI-compatible endpoint's /models. */
  'models.list': {
    req: { target: 'translationCustom' | 'ai'; endpointId?: string };
    res: { models: string[] };
  };
  /** Group ASR caption fragments into sentences + translate them (LLM only). */
  'subtitle.smartTranslate': {
    req: { texts: string[]; to: LanguageCode; context?: TranslationContext };
    res: { sentences: SmartSentence[] | null };
  };
  'permissions.requestOrigin': { req: { origin: string }; res: { granted: boolean } };
  'sidepanel.open': { req: null; res: null };
  'options.open': { req: { hash?: string }; res: null };
  /** Show/hide the green "translating" badge on the toolbar icon (per tab). */
  'action.setBadge': { req: { active: boolean }; res: null };
}

/** Messages the background sends to a tab's content script. */
export interface TabRequestMap {
  'content.toggleTranslation': { req: null; res: { active: boolean } };
  'content.setDisplayMode': { req: { mode: DisplayMode }; res: null };
  'content.translateSelection': { req: null; res: null };
  'content.getPageContext': {
    req: null;
    res: { url: string; title: string; text: string; selection?: string };
  };
  'content.openQuickTranslate': { req: null; res: null };
  'content.toggleSubtitle': { req: null; res: null };
}

export type RequestType = keyof RequestMap;
export type TabRequestType = keyof TabRequestMap;

export interface Envelope<T extends RequestType = RequestType> {
  kind: 'lf-request';
  type: T;
  payload: RequestMap[T]['req'];
}

export interface TabEnvelope<T extends TabRequestType = TabRequestType> {
  kind: 'lf-tab-request';
  type: T;
  payload: TabRequestMap[T]['req'];
}

export type Response<T> = { ok: true; data: T } | { ok: false; error: AppError };

export async function sendRequest<T extends RequestType>(
  type: T,
  payload: RequestMap[T]['req'],
): Promise<RequestMap[T]['res']> {
  const envelope: Envelope<T> = { kind: 'lf-request', type, payload };
  const res = (await chrome.runtime.sendMessage(envelope)) as Response<RequestMap[T]['res']>;
  if (!res) throw Object.assign(new Error('No response from background'), { code: 'internal' });
  if (!res.ok) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data;
}

/** AbortSignal stays local; only a correlation ID crosses the runtime channel. */
export async function sendTranslation<T extends 'translation.translate' | 'translation.translateQuality'>(
  type: T, payload: RequestMap[T]['req'], signal?: AbortSignal,
): Promise<RequestMap[T]['res']> {
  signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => { void sendRequest('translation.cancel', {requestId}).catch(() => {}); };
  signal?.addEventListener('abort', cancel, {once:true});
  try {
    const result = await sendRequest(type, {...payload, requestId});
    signal?.throwIfAborted();
    return result;
  } finally { signal?.removeEventListener('abort', cancel); }
}

export async function sendToTab<T extends TabRequestType>(
  tabId: number,
  type: T,
  payload: TabRequestMap[T]['req'],
): Promise<TabRequestMap[T]['res']> {
  const envelope: TabEnvelope<T> = { kind: 'lf-tab-request', type, payload };
  const res = (await chrome.tabs.sendMessage(tabId, envelope)) as Response<
    TabRequestMap[T]['res']
  >;
  if (!res) throw Object.assign(new Error('No response from tab'), { code: 'internal' });
  if (!res.ok) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data;
}

/** Streaming AI over a long-lived port. */
export const AI_STREAM_PORT = 'lf-ai-stream';

export interface AIStreamRequest {
  messages: AIMessage[];
}

export type AIStreamEvent =
  | { type: 'chunk'; text: string }
  | { type: 'done' }
  | { type: 'error'; error: AppError };
