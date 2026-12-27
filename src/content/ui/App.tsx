import { isChineseLookup } from '@/shared/chinese';
import {detectQuickLanguage, defaultQuickTarget} from '@/shared/quickLanguage';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { copyText } from '../copyText';
import {
  PanelRightOpen,
  SkipBack,
  Repeat,
  SkipForward,
  Repeat2,
  GraduationCap,
  Bookmark,
  Sparkles,
  X,
  ChevronDown,
  Check,
} from 'lucide-react';
import { COMMON_LANGUAGES } from '@/shared/constants';
import { pronunciationTarget } from '@/shared/pronunciation';
import type { Pronunciation, PronunciationAccent } from '@/types/models';
import type { KoilingoLookup } from '@/shared/koilingo';
import { uiStore, type AnchorRect, type UIState } from './store';
import { ANCHOR_GAP, computePopupPlacement } from './popupLayout';
import { getSubtitleOverlayGeometry } from './subtitleLayout';

export interface UIActions {
  togglePage(): void;
  toolbarTranslate(): void;
  toolbarExplain(): void;
  toolbarSave(): void;
  toolbarLookup(): void;
  toolbarSpeak(): void;
  toolbarCopy(): void;
  toolbarClose(): void;
  closeWordCard(): void;
  saveWord(): void;
  playWord(): void;
  wordAI(kind: 'explain' | 'examples'): void;
  closeSentenceCard(): void;
  sentenceAI(kind: 'grammar' | 'difficult' | 'easier' | 'advanced'): void;
  saveSentence(): void;
  exportSentence(): void;
  toggleSubtitlePanel(): void;
  subtitlePrev(): void;
  subtitleToggleLoop(): void;
  subtitleNext(): void;
  subtitleAB(): void;
  subtitleSpeed(rate: number): void;
  subtitleSelectTrack(id: string): void;
  subtitleBookmark(): void;
  subtitleExplain(): void;
  subtitleToggleAutoPause(): void;
  subtitleToggleTranscript(): void;
  subtitleSeekTo(index: number): void;
  openSidePanel(): void;
  openSubtitleStyle(): void;
  closePlayerMenu(): void;
  togglePlayerMenu(anchor: { left: number; top: number }): void;
  openSettings(): void;
  quickTranslate(): void;
  immersiveTranslate(): void;
  aiQualityTranslate(): void;
  translateReplace(): void;
  closeQuickTranslate(): void;
  recordLookup(lookup: KoilingoLookup): void;
  translateText(text: string, from: string, to: string): Promise<string>;
  lookupPronunciation(word: string): Promise<Pronunciation[]>;
  playPronunciation(text: string, accent: PronunciationAccent, audioUrl?: string): void;
  saveFabPos(pos: { left: number; top: number }): void;
}

const GearIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8L6 18M18 6l1.8-1.8" />
  </svg>
);

const BoltIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
    <path d="M13 2 4 14h6l-1 8 9-12h-6z" />
  </svg>
);

const ImmersiveIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M4 6h16M4 10h10" />
    <path d="M4 15h16M4 19h10" opacity="0.5" />
  </svg>
);

function useUI(): UIState {
  return useSyncExternalStore(uiStore.subscribe, uiStore.get);
}

/** A point-anchor fallback for popups opened without a selection rect. */
function pointAnchor(x: number, y: number): AnchorRect {
  return { top: y, bottom: y, left: x };
}

/**
 * Place a popup relative to its selection so the whole thing stays on screen:
 * prefer one side (below for cards, above for the toolbar), flip to the other
 * side when there isn't room, then clamp within the viewport. Re-runs when the
 * popup resizes (e.g. enrichment loads) or the window resizes. Measures the real
 * element via a ref, so it never relies on a guessed height. Dragging any
 * non-interactive part repositions it and pins that manual position.
 */
function usePopupPlacement(
  anchor: AnchorRect,
  opts: { prefer: 'above' | 'below'; draggable?: boolean; width?: number } = { prefer: 'below' },
) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const draggedRef = useRef(false);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    draggedRef.current = false; // a new anchor is a fresh popup
    const place = () => {
      if (draggedRef.current) return;
      setPos(
        computePopupPlacement(
          anchor,
          { width: el.offsetWidth || opts.width || 380, height: el.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          opts.prefer,
        ),
      );
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor.top, anchor.bottom, anchor.left, opts.prefer, opts.width]);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (!opts.draggable) return;
    const el = e.target as HTMLElement;
    if (el.closest('button, a, input, textarea, select, [contenteditable], .lf-ai-answer')) return;
    const start = pos ?? { left: anchor.left, top: anchor.bottom + ANCHOR_GAP };
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: start.left, oy: start.top };
    draggedRef.current = true;
    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      setPos({
        left: Math.max(4, Math.min(d.ox + (ev.clientX - d.sx), window.innerWidth - 60)),
        top: Math.max(4, Math.min(d.oy + (ev.clientY - d.sy), window.innerHeight - 40)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Before the first measurement, render off-screen to avoid a flash at a
  // wrong spot (useLayoutEffect sets the real position before paint).
  const style: CSSProperties = pos
    ? { left: pos.left, top: pos.top, ...(opts.draggable ? { cursor: 'move' } : {}) }
    : { left: anchor.left, top: -9999 };
  return { ref, style, onPointerDown };
}

export function App({ actions }: { actions: UIActions }) {
  const ui = useUI();
  return (
    <div className="lf-layer" aria-live="polite">
      {ui.toolbar && <SelectionToolbar key={`${ui.toolbar.text}|${ui.toolbar.x}|${ui.toolbar.y}`} ui={ui} actions={actions} />}
      {ui.wordCard && <WordCard key={`${ui.wordCard.x},${ui.wordCard.y}`} ui={ui} actions={actions} />}
      {ui.sentenceCard && (
        <SentenceCard key={`${ui.sentenceCard.x},${ui.sentenceCard.y}`} ui={ui} actions={actions} />
      )}
      {ui.subtitleVisible && ui.subtitleState && <SubtitlePanel ui={ui} actions={actions} />}
      {ui.subtitleVisible && ui.subtitleDebug && <SubtitleDebugPanel info={ui.subtitleDebug} />}
      {ui.subtitleVisible && ui.transcriptVisible && <TranscriptPanel ui={ui} actions={actions} />}
      {ui.playerMenu && <PlayerMenu ui={ui} actions={actions} />}
      {ui.quickTranslateOpen && <QuickTranslate actions={actions} label={ui.translationLabel} />}
      <FloatingWidget ui={ui} actions={actions} />
      {ui.toast && (
        <div className="lf-toast" role="status">
          {ui.toast}
        </div>
      )}
    </div>
  );
}

/** Dev-only overlay (rendered only when the controller pushes debug info, i.e.
 * lf-subtitle-debug=1). Never shown in normal use. */
function SubtitleDebugPanel({ info }: { info: NonNullable<UIState['subtitleDebug']> }) {
  const fmt = (n: number | null) => (n == null ? '—' : n.toFixed(2));
  const row = (k: string, v: string | number) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span style={{ opacity: 0.6 }}>{k}</span>
      <span>{v}</span>
    </div>
  );
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'fixed',
        left: 8,
        bottom: 8,
        zIndex: 2147483647,
        width: 236,
        padding: '8px 10px',
        borderRadius: 8,
        background: 'rgba(17,24,39,0.92)',
        color: '#e5e7eb',
        border: '1px solid rgba(255,255,255,0.12)',
        font: '11px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace',
        pointerEvents: 'none',
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 4 }}>FluentFlow · subtitle debug</div>
      {row('track', info.trackLabel || '—')}
      {row('lang · kind', `${info.trackLanguage || '—'} · ${info.trackKind || '—'}`)}
      {row('index', info.index)}
      {row('time', fmt(info.currentTime))}
      {row('segment', `${fmt(info.segStart)}‥${fmt(info.segEnd)}`)}
      {row('inRange', info.inRange ? '✓ true' : '✗ false')}
      {row('translated', `${info.translated}/${info.total}${info.failed ? ` (fail ${info.failed})` : ''}`)}
      {row('inFlight', info.inFlight)}
      {row('workers', info.workers)}
      {row('retries', info.retries)}
      {row('prebuffer', info.prebuffer)}
    </div>
  );
}

function SelectionToolbar({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const t = ui.toolbar!;
  const [expanded, setExpanded] = useState(false);
  const isWord = isChineseLookup(t.text) || /^[A-Za-z][A-Za-z'-]*$/.test(t.text.trim());
  const place = usePopupPlacement(t.anchor ?? pointAnchor(t.x, t.y), {
    prefer: 'below', width: expanded ? 156 : 34,
  });
  return (
    <div ref={place.ref} className={expanded ? 'lf-toolbar lf-selection-menu' : 'lf-selection-trigger'}
      style={place.style} onMouseDown={event => event.preventDefault()}
      role={expanded ? 'toolbar' : undefined} aria-label={expanded ? 'FluentFlow selection actions' : undefined}>
      {!expanded ? <button className="lf-selection-icon" aria-label="打开划词菜单" title="查词与翻译"
        aria-expanded={false} onClick={() => setExpanded(true)}>译</button> : <>
        {isWord && <button className="lf-btn" onClick={actions.toolbarLookup}>查字词</button>}
        <button className="lf-btn" onClick={actions.toolbarTranslate}>翻译选中文本</button>
        <button className="lf-btn" onClick={actions.toolbarSpeak}>朗读</button>
        <button className="lf-btn" onClick={actions.toolbarCopy}>复制</button>
        <button className="lf-btn" onClick={actions.toolbarSave}>收藏</button>
        {ui.aiAvailable && <button className="lf-btn" onClick={actions.toolbarExplain}>AI 讲解</button>}
        <button className="lf-btn lf-muted" onClick={actions.toolbarClose}>关闭</button>
      </>}
    </div>
  );
}

function WordCard({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const card = ui.wordCard!;
  const place = usePopupPlacement(card.anchor ?? pointAnchor(card.x, card.y), {
    prefer: 'below',
    draggable: true,
  });
  return (
    <div
      ref={place.ref}
      className="lf-card lf-word-card"
      style={place.style}
      onPointerDown={place.onPointerDown}
      role="dialog"
      aria-label={`Dictionary: ${card.word}`}
    >
      <button className="lf-close" onClick={actions.closeWordCard} aria-label="关闭">
        ✕
      </button>
      <div>
        <span className="lf-word">{card.word}</span>
        {card.entry?.pinyin && <span className="lf-ipa" aria-label="拼音">{card.entry.pinyin}</span>}
        {card.entry?.ipa && <span className="lf-ipa">{card.entry.ipa}</span>}
        {card.entry?.cefr && <span className="lf-cefr">{card.entry.cefr}</span>}
      </div>
      {card.loading && (
        <div className="lf-row" style={{ marginTop: 8 }}>
          <span className="lf-spinner" /> <span className="lf-muted">查询中…</span>
        </div>
      )}
      {card.error && <div className="lf-muted" style={{ marginTop: 8 }}>{card.error}</div>}
      {card.entry?.senses.map((sense, i) => (
        <div className="lf-sense" key={i}>
          {sense.partOfSpeech && <span className="lf-pos">{sense.partOfSpeech}</span>}
          <span style={{ whiteSpace: 'pre-line' }}>{sense.meaningTranslation ?? sense.meaning}</span>
          {sense.meaningTranslation && sense.meaning !== card.word && (
            <div className="lf-muted">{sense.meaning}</div>
          )}
          {sense.example && <div className="lf-sense-example">“{sense.example}”</div>}
          {sense.synonyms.length > 0 && (
            <div className="lf-muted">近义词：{sense.synonyms.join(', ')}</div>
          )}
        </div>
      ))}
      {card.entry?.details && card.entry.details !== card.entry.senses[0]?.meaning && (
        <details className="lf-dictionary-details"><summary>展开详细释义</summary>
          <div style={{ whiteSpace: 'pre-line', marginTop: 8 }}>{card.entry.details}</div>
        </details>
      )}
      {card.entry?.examples && card.entry.examples.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="lf-muted">例句</div>
          <ol style={{ margin: '4px 0', paddingLeft: 22 }}>
            {card.entry.examples.map((example, i) => <li key={i} className="lf-sense-example">{example}</li>)}
          </ol>
        </div>
      )}
      {card.entry?.source && <div className="lf-muted" style={{ marginTop: 8 }}>{card.entry.source}</div>}
      {card.entry?.notice && <div className="lf-muted" style={{ marginTop: 8 }}>{card.entry.notice}</div>}
      {card.entry?.collocations && card.entry.collocations.length > 0 && (
        <div className="lf-muted" style={{ marginTop: 6 }}>
          常见搭配：{card.entry.collocations.join(' · ')}
        </div>
      )}
      {card.entry && card.enrichLoading && (
        <div className="lf-row" style={{ marginTop: 6 }}>
          <span className="lf-spinner" /> <span className="lf-muted">补充词汇信息…</span>
        </div>
      )}
      {card.context && (
        <div className="lf-muted" style={{ marginTop: 6 }}>
          语境：{card.context}
        </div>
      )}
      <div className="lf-row" style={{ marginTop: 10 }}>
        <button className="lf-btn" onClick={actions.playWord} aria-label="播放发音">
          {card.context && card.entry?.language === 'zh' ? '🔊 读原句' : '🔊 发音'}
        </button>
        <button className="lf-btn-primary lf-btn" onClick={actions.saveWord} disabled={card.saved}>
          {card.saved ? '已保存' : '＋ 生词本'}
        </button>
        {!card.entry?.language && <button
          className="lf-btn"
          onClick={() => actions.wordAI('explain')}
          disabled={!ui.aiAvailable || card.aiLoading}
          title={ui.aiAvailable ? undefined : '需要在设置中配置 AI'}
        >
          ✨ AI 讲解
        </button>}
        {!card.entry?.language && <button
          className="lf-btn"
          onClick={() => actions.wordAI('examples')}
          disabled={!ui.aiAvailable || card.aiLoading}
          title={ui.aiAvailable ? undefined : '需要在设置中配置 AI'}
        >
          例句
        </button>}
      </div>
      {card.aiLoading && (
        <div className="lf-row" style={{ marginTop: 8 }}>
          <span className="lf-spinner" /> <span className="lf-muted">AI 思考中…</span>
        </div>
      )}
      {card.aiText && <div className="lf-ai-answer">{card.aiText}</div>}
    </div>
  );
}

function SentenceCard({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const card = ui.sentenceCard!;
  const place = usePopupPlacement(card.anchor ?? pointAnchor(card.x, card.y), {
    prefer: 'below',
    draggable: true,
  });
  return (
    <div
      ref={place.ref}
      className="lf-card"
      style={place.style}
      onPointerDown={place.onPointerDown}
      role="dialog"
      aria-label="Sentence learning"
    >
      <button className="lf-close" onClick={actions.closeSentenceCard} aria-label="关闭">
        ✕
      </button>
      <div style={{ paddingRight: 18 }}>{card.text}</div>
      {card.loading && (
        <div className="lf-row" style={{ marginTop: 8 }}>
          <span className="lf-spinner" /> <span className="lf-muted">翻译中…</span>
        </div>
      )}
      {card.translation && (
        <div style={{ marginTop: 8, fontWeight: 500 }}>{card.translation}</div>
      )}
      {card.error && <div className="lf-muted" style={{ marginTop: 8 }}>{card.error}</div>}
      <div className="lf-row" style={{ marginTop: 10 }}>
        {(
          [
            ['grammar', '语法'],
            ['difficult', '难词'],
            ['easier', '简化'],
            ['advanced', '进阶'],
          ] as const
        ).map(([kind, label]) => (
          <button
            key={kind}
            className="lf-btn"
            onClick={() => actions.sentenceAI(kind)}
            disabled={!ui.aiAvailable || card.aiLoading}
            title={ui.aiAvailable ? undefined : '需要在设置中配置 AI'}
          >
            {label}
          </button>
        ))}
        <button className="lf-btn lf-btn-primary" onClick={actions.saveSentence} disabled={card.saved}>
          {card.saved ? '已收藏' : '＋ 句子本'}
        </button>
        <button className="lf-btn" onClick={actions.exportSentence}>
          复制
        </button>
      </div>
      {card.aiLoading && (
        <div className="lf-row" style={{ marginTop: 8 }}>
          <span className="lf-spinner" /> <span className="lf-muted">AI（{card.aiLabel}）思考中…</span>
        </div>
      )}
      {card.aiText && <div className="lf-ai-answer">{card.aiText}</div>}
    </div>
  );
}

const QT_SOURCE = [{ code: 'auto', label: '自动检测' }, ...COMMON_LANGUAGES];

/** Quick-translate scratchpad: type on the left, see the translation on the right. */
function QuickTranslate({ actions, label }: { actions: UIActions; label: string }) {
  const [from, setFrom] = useState('auto');
  const [targetOverride, setTo] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const detected = detectQuickLanguage(input);
  const source = from === 'auto' ? detected : from;
  const to = targetOverride ?? defaultQuickTarget(source);
  const [output, setOutput] = useState('');
  const [loading, setLoading] = useState(false);
  const reqId = useRef(0);
  // The finished translation on screen; recorded when the user copies it or
  // closes the window, so half-typed text is never kept.
  const finished = useRef<KoilingoLookup | null>(null);
  const recordFinished = useCallback(() => {
    if (finished.current) actions.recordLookup(finished.current);
    finished.current = null;
  }, [actions]);
  useEffect(() => recordFinished, [recordFinished]);

  useEffect(() => {
    const id = ++reqId.current;
    const text = input.trim();
    finished.current = null;
    if (!text) {
      setLoading(false);
      setOutput('');
      return;
    }
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await actions.translateText(text, source, to);
        if (id === reqId.current) {
          setOutput(result);
          finished.current = { text, translation: result, from: source, to };
        }
      } catch (e) {
        if (id === reqId.current) setOutput(`翻译失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 400);
    return () => { clearTimeout(timer); if (reqId.current === id) ++reqId.current; };
  }, [input, source, to, actions]);

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const rootRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); actions.closeQuickTranslate(); return;
      }
      if (event.key !== 'Tab') return;
      const controls = [...root.querySelectorAll<HTMLElement>('button:not(:disabled),select,textarea,input,[tabindex="0"]')].filter(el => el.getClientRects().length > 0);
      if (!controls.length) return;
      const active = (root.getRootNode() as ShadowRoot).activeElement;
      const first = controls[0]!; const last = controls[controls.length - 1]!;
      if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    root.addEventListener('keydown', keydown);
    return () => { root.removeEventListener('keydown', keydown); if (returnFocus.current?.isConnected) returnFocus.current.focus(); };
  }, [actions]);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const swap = () => {
    setFrom(to);
    setTo(source === 'auto' ? defaultQuickTarget(to) : source);
    setInput(output);
    setOutput(input);
  };

  const copy = async () => {
    if (!output) return;
    try {
      await copyText(output);
      setCopyState('copied');
      recordFinished();
    } catch {
      setCopyState('failed');
    }
    setTimeout(() => setCopyState('idle'), 1200);
  };

  // Drag from any non-interactive chrome (not the inputs/selects/buttons).
  const onPointerDown = (e: ReactPointerEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest('select, textarea, input, button, .lf-qt-output')) return;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: rect.left, oy: rect.top };
    const w = rect.width;
    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      setPos({
        left: Math.max(4, Math.min(d.ox + (ev.clientX - d.sx), window.innerWidth - w - 4)),
        top: Math.max(4, Math.min(d.oy + (ev.clientY - d.sy), window.innerHeight - 40)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const style: CSSProperties | undefined = pos
    ? { left: pos.left, top: pos.top, transform: 'none' }
    : undefined;

  return (
    <>
      <div className="lf-qt-backdrop" onClick={actions.closeQuickTranslate} />
      <div
        className="lf-qt"
        ref={rootRef}
        style={style}
        onPointerDown={onPointerDown}
        role="dialog"
        aria-label="快捷翻译"
        aria-modal="true"
      >
        <div className="lf-qt-main">
          <div className="lf-qt-cols">
            <div className="lf-qt-col lf-qt-col-in">
              <select
                className="lf-qt-lang"
                value={from}
                onChange={(e) => { setFrom(e.target.value); setTo(null); }}
                aria-label="输入语言"
              >
                {QT_SOURCE.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.code === 'auto' && detected !== 'auto' && input.trim() ? `自动检测（${COMMON_LANGUAGES.find(lang => lang.code === detected)?.label ?? detected}）` : l.label}
                  </option>
                ))}
              </select>
              <div className="lf-qt-body">
                <textarea
                  className="lf-qt-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="输入或粘贴要翻译的文本…"
                  autoFocus
                />
              </div>
              <PronunciationBar text={input} from={source} actions={actions} />
              <div className="lf-qt-actionrow">
                <span className="lf-qt-count">{input.length} 字</span>
                {input ? (
                  <button
                    type="button"
                    className="lf-qt-corner-action"
                    onClick={() => setInput('')}
                    title="清空"
                    aria-label="清空"
                  >
                    <ClearIcon />
                  </button>
                ) : (
                  <span className="lf-qt-corner-spacer" />
                )}
              </div>
            </div>

            <div className="lf-qt-col lf-qt-col-out">
              <select
                className="lf-qt-lang"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                aria-label="输出语言"
              >
                {COMMON_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
              <div className="lf-qt-body">
                <div className="lf-qt-output">
                  {loading ? <span className="lf-muted">翻译中…</span> : output}
                </div>
              </div>
              <div className="lf-qt-actionrow">
                <span className="lf-qt-corner-spacer" />
                <button
                  type="button"
                  className="lf-qt-corner-action"
                  onClick={copy}
                  disabled={!output}
                  title="复制译文"
                  aria-label="复制译文"
                >
                  {copyState === 'copied' ? '✓' : copyState === 'failed' ? '失败' : <CopyIcon />}
                </button>
              </div>
            </div>
          </div>

          <button className="lf-qt-swap" onClick={swap} title="交换语言" aria-label="交换语言">
            <SwapIcon />
          </button>
        </div>
        <div className="lf-qt-footer">
          <span className="lf-muted lf-qt-model">{label || 'FluentFlow'} · 快捷翻译</span>
          <button
            type="button"
            className="lf-qt-close-icon"
            onClick={actions.closeQuickTranslate}
            title="关闭"
            aria-label="关闭"
          >
            <ClearIcon />
          </button>
        </div>
      </div>
    </>
  );
}

const ACCENT_LABEL: Record<'uk' | 'us', string> = { uk: '英', us: '美' };

/**
 * 读音 row under the quick-translate input (English only for now). A single
 * word gets 英 / 美 chips with dictionary IPA + real recordings; a phrase or
 * sentence gets one 朗读 button. Chips render before the lookup returns —
 * playback falls back to the accent's TTS voice, so they work offline too.
 */
function PronunciationBar({ text, from, actions }: { text: string; from: string; actions: UIActions }) {
  const target = pronunciationTarget(text, from);
  const word = target?.kind === 'word' ? target.text : '';
  const [found, setFound] = useState<{ word: string; list: Pronunciation[] } | null>(null);

  useEffect(() => {
    if (!word) return;
    let live = true;
    const timer = setTimeout(() => {
      actions
        .lookupPronunciation(word)
        .then((list) => live && setFound({ word, list }))
        .catch(() => live && setFound({ word, list: [] }));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [word, actions]);

  if (!target) return null;

  if (target.kind === 'text') {
    return (
      <div className="lf-qt-pron">
        <button
          type="button"
          className="lf-qt-pron-chip"
          onClick={() => actions.playPronunciation(target.text, 'us')}
          title="朗读（美式）"
          aria-label="朗读原文"
        >
          <SpeakerIcon />
          <span>朗读</span>
        </button>
      </div>
    );
  }

  const list = found?.word === word ? found.list : [];
  const loading = found?.word !== word;
  const of = (accent: PronunciationAccent) => list.find((p) => p.accent === accent);
  // An accent-less IPA (no UK/US data) is shown once, ahead of the chips.
  const neutral = !of('uk') && !of('us') ? of('other') ?? of('au') : undefined;

  return (
    <div className="lf-qt-pron" aria-busy={loading}>
      {neutral?.ipa && <span className="lf-qt-pron-ipa">{neutral.ipa}</span>}
      {(['uk', 'us'] as const).map((accent) => {
        const p = of(accent);
        return (
          <button
            key={accent}
            type="button"
            className="lf-qt-pron-chip"
            onClick={() => actions.playPronunciation(word, accent, p?.audioUrl ?? (accent === 'us' ? neutral?.audioUrl : undefined))}
            title={`${accent === 'uk' ? '英式' : '美式'}发音${p?.audioUrl ? '（真人录音）' : ''}`}
            aria-label={`${accent === 'uk' ? '英式' : '美式'}发音 ${p?.ipa ?? ''}`.trim()}
          >
            <span className="lf-qt-pron-accent">{ACCENT_LABEL[accent]}</span>
            {p?.ipa && <span className="lf-qt-pron-ipa">{p.ipa}</span>}
            <SpeakerIcon />
          </button>
        );
      })}
    </div>
  );
}

const SpeakerIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 5 6 9H3v6h3l5 4V5z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
  </svg>
);

const CopyIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </svg>
);

const SwapIcon = () => (
  <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 8h13l-3.5-3.5M17 16H4l3.5 3.5" />
  </svg>
);

const ClearIcon = () => (
  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

/** Quick-action menu opened from the YouTube control-bar button. */
function PlayerMenu({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const { x, y } = ui.playerMenu!;
  const items: Array<{ label: string; onClick: () => void; disabled?: boolean }> = [
    // Subtitle actions only make sense on a video page.
    ...(ui.videoDetected
      ? [
          {
            label: ui.subtitleVisible ? '关闭双语字幕' : '双语字幕学习',
            onClick: actions.toggleSubtitlePanel,
          },
          { label: '字幕样式设置', onClick: actions.openSubtitleStyle },
        ]
      : []),
    ...(ui.pageActive
      ? [{ label: '还原整页', onClick: actions.immersiveTranslate }]
      : [
          { label: '双语翻译（原文 + 译文）', onClick: actions.immersiveTranslate },
          { label: 'AI 精译（高质量双语）', onClick: actions.aiQualityTranslate },
          { label: '翻译成中文（替换原文）', onClick: actions.translateReplace },
        ]),
    { label: '快捷翻译', onClick: actions.quickTranslate },
    { label: '学习面板（生词 · 句子 · AI）', onClick: actions.openSidePanel },
  ];
  // Anchor above the button, right-aligned to it.
  const width = 220;
  const style = {
    left: Math.max(8, Math.min(x - width + 24, window.innerWidth - width - 8)),
    top: Math.max(8, y - 8 - items.length * 40 - 16),
    width,
  };
  return (
    <>
      <div className="lf-menu-backdrop" onClick={actions.closePlayerMenu} />
      <div className="lf-menu" style={style} role="menu" aria-label="FluentFlow 快捷菜单">
        <div className="lf-menu-title">FluentFlow</div>
        {items.map((item) => (
          <button
            key={item.label}
            className="lf-menu-item"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              actions.closePlayerMenu();
              item.onClick();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * Floating widget shown on every page: brand button (opens the menu) with
 * 设置/快捷翻译 sliding out on hover, and a 沉浸翻译 button. Defaults to the
 * right edge, vertically centered; draggable, with the position persisted.
 */
const FAB_RIGHT_GAP = 10;

function FloatingWidget({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const draggingRef = useRef(false);
  const liveTop = useRef<number | null>(null);
  const [, forceTick] = useState(0);

  // Re-clamp to the viewport when the window is resized/zoomed so the widget
  // never drifts off-screen.
  useEffect(() => {
    const onResize = () => forceTick((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Hide during fullscreen video playback.
  if (ui.videoDetected && ui.isFullscreen) return null;

  // Always dock to the right edge; only the vertical position is adjustable and
  // it's clamped to the current viewport (stale/off-screen positions snap back).
  const savedTop = draggingRef.current ? liveTop.current : (ui.fabPos?.top ?? null);
  const h = rootRef.current?.offsetHeight ?? 140;
  const style: CSSProperties | undefined =
    savedTop != null
      ? {
          right: FAB_RIGHT_GAP,
          left: 'auto',
          bottom: 'auto',
          top: Math.max(4, Math.min(savedTop, window.innerHeight - h - 4)),
          transform: 'none',
        }
      : undefined; // CSS default: right edge, vertically centered

  // Press-and-drag moves the widget vertically along the right edge; a tap
  // passes through to the button.
  const onPointerDown = (e: ReactPointerEvent) => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const start = { sx: e.clientX, sy: e.clientY, oy: rect.top, moved: false };
    const height = el.offsetHeight;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - start.sx;
      const dy = ev.clientY - start.sy;
      if (!start.moved && Math.abs(dx) + Math.abs(dy) < 5) return; // tap threshold
      start.moved = true;
      draggingRef.current = true;
      const top = Math.max(4, Math.min(start.oy + dy, window.innerHeight - height - 4));
      liveTop.current = top;
      // Move the element directly (right edge fixed) for a smooth drag.
      el.style.top = `${top}px`;
      el.style.right = `${FAB_RIGHT_GAP}px`;
      el.style.left = 'auto';
      el.style.bottom = 'auto';
      el.style.transform = 'none';
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (start.moved && liveTop.current != null) {
        suppressClick.current = true; // swallow the click that ends the drag
        actions.saveFabPos({ left: 0, top: liveTop.current });
        draggingRef.current = false;
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Ignore the click that ends a drag.
  const guard =
    (fn: () => void) =>
    () => {
      if (suppressClick.current) {
        suppressClick.current = false;
        return;
      }
      fn();
    };

  return (
    <div className="lf-fab-widget" ref={rootRef} style={style} onPointerDown={onPointerDown}>
      {ui.pageActive && ui.progress.total > 0 && ui.progress.done < ui.progress.total && (
        <span className="lf-fab-progress">
          {ui.progress.done}/{ui.progress.total}
        </span>
      )}
      <div className="lf-fab-shortcuts">
        <button
          className="lf-fab lf-fab-mini"
          onClick={guard(actions.openSettings)}
          title="设置"
          aria-label="设置"
        >
          <GearIcon />
        </button>
        <button
          className="lf-fab lf-fab-mini"
          onClick={guard(actions.quickTranslate)}
          title="快捷翻译"
          aria-label="快捷翻译"
        >
          <BoltIcon />
        </button>
      </div>
      <button
        className={`lf-fab lf-fab-brand ${ui.playerMenu ? 'lf-active' : ''}`}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          guard(() => actions.togglePlayerMenu(rect))();
        }}
        title="FluentFlow 菜单"
        aria-label="FluentFlow 菜单"
      >
        <img src={chrome.runtime.getURL('icons/icon128.png')} alt="" />
      </button>
      <button
        className={`lf-fab lf-fab-mini lf-fab-immersive ${ui.pageActive ? 'lf-active' : ''}`}
        onClick={guard(actions.immersiveTranslate)}
        title="沉浸翻译（原文在上，译文在下）"
        aria-label="沉浸翻译"
      >
        <ImmersiveIcon />
      </button>
    </div>
  );
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Toolbar icon size (px). Matches the previous glyph line-box so button height,
 * spacing and padding are unchanged by the icon-first redesign. */
const TOOLBAR_ICON_SIZE = 15;

/** Leaving the subtitle: brief grace period to reach the toolbar before it hides. */
const TOOLBAR_HIDE_AFTER_SUBTITLE_MS = 500;
/** Leaving the toolbar itself: same brief grace period. */
const TOOLBAR_HIDE_AFTER_TOOLBAR_MS = 500;
/** Touch tap reveals the toolbar, then it auto-hides (no hover on touch). */
const TOOLBAR_HIDE_AFTER_TOUCH_MS = 4000;

interface DropdownOption {
  /** Stable React key + option identity. */
  key: string;
  /** Text shown in the menu row. */
  label: string;
  /** Whether this is the currently-active option (highlighted + checked). */
  selected: boolean;
}

/**
 * Toolbar dropdown used by both the Subtitle-Track and Playback-Speed controls.
 * Replaces native `<select>`s, whose popups don't render reliably inside the
 * closed shadow-root overlay. The menu is portaled to `.lf-layer` (the
 * un-transformed, non-clipping fixed layer that also holds the design tokens)
 * so the toolbar's `overflow-x: auto` clipping and the panel's `transform`
 * containing block don't hide it. Selection flows back through `onSelect(index)`
 * to the caller's existing action path; no playback/track/sync logic lives here.
 */
function ToolbarDropdown({
  triggerLabel,
  label,
  menuLabel,
  options,
  onSelect,
  onOpenChange,
}: {
  /** Text shown on the trigger button (e.g. the active track label or "1×"). */
  triggerLabel: string;
  /** title + aria-label for the trigger button. */
  label: string;
  /** aria-label for the listbox. */
  menuLabel: string;
  options: DropdownOption[];
  onSelect: (index: number) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);

  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.selected),
  );

  const setOpenState = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const openMenu = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) setRect(r);
    setFocusIndex(activeIndex);
    setOpenState(true);
  };
  const closeMenu = (refocus = true) => {
    setOpenState(false);
    if (refocus) buttonRef.current?.focus();
  };
  const choose = (index: number) => {
    onSelect(index);
    closeMenu();
  };

  // While open: keep the menu anchored to the trigger and close on outside
  // pointer / ESC. Listeners live on the shadow root (in-app clicks, where the
  // real target is visible) and on document (page clicks outside the host).
  useEffect(() => {
    if (!open) return;
    const root = wrapperRef.current?.getRootNode() as ShadowRoot | Document | null;
    const host = root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
    const reposition = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (r) setRect(r);
    };
    const onPointerDownInApp = (e: Event) => {
      const t = e.target as Node;
      if (!wrapperRef.current?.contains(t) && !menuRef.current?.contains(t)) closeMenu(false);
    };
    const onPointerDownPage = (e: Event) => {
      if (host && !host.contains(e.target as Node)) closeMenu(false);
    };
    const onKeyDownRoot = (e: Event) => {
      if ((e as KeyboardEvent).key === 'Escape') {
        e.stopPropagation();
        closeMenu();
      }
    };
    root?.addEventListener('pointerdown', onPointerDownInApp, true);
    document.addEventListener('pointerdown', onPointerDownPage, true);
    root?.addEventListener('keydown', onKeyDownRoot, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      root?.removeEventListener('pointerdown', onPointerDownInApp, true);
      document.removeEventListener('pointerdown', onPointerDownPage, true);
      root?.removeEventListener('keydown', onKeyDownRoot, true);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Roving focus: move DOM focus to the active option whenever it changes.
  useEffect(() => {
    if (open) optionRefs.current[focusIndex]?.focus();
  }, [open, focusIndex]);

  const onListKeyDown = (e: ReactKeyboardEvent) => {
    const last = options.length - 1;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusIndex((i) => (i >= last ? 0 : i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusIndex((i) => (i <= 0 ? last : i - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setFocusIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setFocusIndex(last);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      choose(focusIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
    }
  };

  const layer = wrapperRef.current?.closest('.lf-layer') ?? null;

  return (
    <div className="lf-dropdown" ref={wrapperRef}>
      <button
        ref={buttonRef}
        type="button"
        className="lf-btn lf-dropdown-trigger"
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            openMenu();
          }
        }}
        title={label}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="lf-dropdown-trigger-label">{triggerLabel}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open &&
        rect &&
        layer &&
        createPortal(
          <ul
            ref={menuRef}
            className="lf-dropdown-menu"
            role="listbox"
            aria-label={menuLabel}
            style={{
              bottom: window.innerHeight - rect.top + 6,
              right: window.innerWidth - rect.right,
            }}
            onKeyDown={onListKeyDown}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {options.map((o, i) => (
              <li
                key={o.key}
                ref={(el) => {
                  optionRefs.current[i] = el;
                }}
                role="option"
                aria-selected={o.selected}
                tabIndex={focusIndex === i ? 0 : -1}
                className={`lf-dropdown-option ${o.selected ? 'lf-dropdown-option--active' : ''}`}
                onClick={() => choose(i)}
              >
                <span className="lf-dropdown-check">
                  {o.selected && <Check size={14} aria-hidden="true" />}
                </span>
                <span className="lf-dropdown-label">{o.label}</span>
              </li>
            ))}
          </ul>,
          layer,
        )}
    </div>
  );
}

function SubtitlePanel({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const s = ui.subtitleState!;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Hover-intent toolbar visibility: show on hover, and hide only after a grace
  // period so the cursor can travel from the subtitle to the toolbar (and back)
  // without it vanishing — like Figma/Notion floating toolbars. No click to pin.
  const [controlsVisible, setControlsVisible] = useState(false);
  // Kept true while any toolbar dropdown (track / speed) is open so hover-out
  // doesn't hide the toolbar out from under the menu. A ref (not state) so
  // `scheduleHide` reads the live value synchronously when the menu closes.
  const menuOpenRef = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerType = useRef<string>('mouse');
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const showControls = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setControlsVisible(true);
  };
  const scheduleHide = (ms: number) => {
    if (menuOpenRef.current) return; // don't hide the toolbar while a dropdown is open
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null;
      setControlsVisible(false);
    }, ms);
  };
  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  const onDragStart = (e: ReactPointerEvent) => {
    pointerType.current = e.pointerType;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Track the pointer's offset from the bar's horizontal CENTER, so the bar
    // stays centered on that point as its width changes with sentence length.
    dragRef.current = { dx: e.clientX - (rect.left + rect.width / 2), dy: e.clientY - rect.top };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: ReactPointerEvent) => {
    if (!dragRef.current) return;
    setPos({
      left: Math.max(60, Math.min(e.clientX - dragRef.current.dx, window.innerWidth - 60)),
      top: Math.max(0, e.clientY - dragRef.current.dy),
    });
  };
  const onDragEnd = () => {
    dragRef.current = null;
  };

  const geometry = getSubtitleOverlayGeometry(ui.videoRect, {
    width: window.innerWidth,
    height: window.innerHeight,
  });
  // Content-sized bar: anchored at the video's center line, grows with the
  // sentence up to maxWidth, then wraps. Dragging pins an explicit corner.
  // Both default and dragged states anchor by center x with translateX(-50%),
  // so the bar stays centered on its point regardless of sentence length.
  const style: CSSProperties = {
    left: pos ? pos.left : geometry.centerX,
    top: pos ? pos.top : geometry.top,
    maxWidth: geometry.maxWidth,
    transform: 'translateX(-50%)',
  };

  const stopToolbarPointer = (event: ReactPointerEvent) => event.stopPropagation();
  // Shared by the track + speed dropdowns: keep the toolbar pinned while open,
  // and resume the normal hide grace period once closed.
  const onDropdownOpenChange = (nextOpen: boolean) => {
    menuOpenRef.current = nextOpen;
    if (nextOpen) showControls();
    else scheduleHide(TOOLBAR_HIDE_AFTER_TOOLBAR_MS);
  };
  // Track-mode gap (no active line): render nothing — collapse the surface box
  // so there's no empty bar and no "…".
  const surfaceEmpty = s.status === 'ready' && s.mode === 'track' && !s.original;

  return (
    <div
      className={`lf-subtitle-panel ${controlsVisible ? 'lf-controls-visible' : ''}`}
      style={style}
      ref={panelRef}
      role="region"
      aria-label="Bilingual subtitles"
    >
      <div
        className="lf-subtitle-toolbar"
        role="toolbar"
        aria-label="Subtitle study tools"
        onPointerDown={stopToolbarPointer}
        onMouseEnter={showControls}
        onMouseLeave={() => scheduleHide(TOOLBAR_HIDE_AFTER_TOOLBAR_MS)}
      >
        <button
          className={`lf-btn ${ui.transcriptVisible ? 'lf-btn-primary' : ''}`}
          onClick={actions.subtitleToggleTranscript}
          title="Transcript"
          aria-label="Transcript"
          aria-pressed={ui.transcriptVisible}
        >
          <PanelRightOpen size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className="lf-btn"
          onClick={actions.subtitlePrev}
          title="Previous Sentence"
          aria-label="Previous Sentence"
        >
          <SkipBack size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className={`lf-btn ${s.loopMode !== 'off' ? 'lf-btn-primary' : ''}`}
          onClick={actions.subtitleToggleLoop}
          title="Loop Current Sentence"
          aria-label="Loop Current Sentence"
          aria-pressed={s.loopMode !== 'off'}
        >
          <Repeat size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className="lf-btn"
          onClick={actions.subtitleNext}
          title="Next Sentence"
          aria-label="Next Sentence"
        >
          <SkipForward size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className={`lf-btn ${s.abLoop ? 'lf-btn-primary' : ''}`}
          onClick={actions.subtitleAB}
          title="A-B Loop"
          aria-label="A-B Loop"
          aria-pressed={!!s.abLoop}
        >
          <Repeat2 size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className={`lf-btn ${s.autoPause ? 'lf-btn-primary' : ''}`}
          onClick={actions.subtitleToggleAutoPause}
          title="Study Mode"
          aria-label="Study Mode"
          aria-pressed={s.autoPause}
        >
          <GraduationCap size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <ToolbarDropdown
          label="Playback Speed"
          menuLabel="Playback speeds"
          triggerLabel={`${s.playbackRate}×`}
          options={SPEEDS.map((rate) => ({
            key: String(rate),
            label: `${rate}×`,
            selected: rate === s.playbackRate,
          }))}
          onSelect={(i) => actions.subtitleSpeed(SPEEDS[i]!)}
          onOpenChange={onDropdownOpenChange}
        />
        {s.tracks.length > 0 && (
          <ToolbarDropdown
            label="Subtitle Track"
            menuLabel="Subtitle tracks"
            triggerLabel={
              s.tracks.find((t) => t.id === s.activeTrackId)?.label ?? s.tracks[0]?.label ?? 'CC'
            }
            options={s.tracks.map((t) => ({
              key: t.id,
              label: t.label,
              selected: t.id === s.activeTrackId,
            }))}
            onSelect={(i) => actions.subtitleSelectTrack(s.tracks[i]!.id)}
            onOpenChange={onDropdownOpenChange}
          />
        )}
        <button
          className="lf-btn"
          onClick={actions.subtitleBookmark}
          title="Bookmark"
          aria-label="Bookmark"
        >
          <Bookmark size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className="lf-btn"
          onClick={actions.subtitleExplain}
          disabled={!ui.aiAvailable}
          title={ui.aiAvailable ? 'AI Enhance Translation' : 'Configure AI in settings'}
          aria-label="AI Enhance Translation"
        >
          <Sparkles size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
        <button
          className="lf-btn"
          onClick={actions.toggleSubtitlePanel}
          title="Close"
          aria-label="Close"
        >
          <X size={TOOLBAR_ICON_SIZE} aria-hidden="true" />
        </button>
      </div>
      <div
        className={`lf-subtitle-surface${surfaceEmpty ? ' lf-subtitle-surface--empty' : ''}`}
        style={
          ui.subtitleStyle
            ? ({ '--lf-sub-size': `${ui.subtitleStyle.fontSize}px` } as CSSProperties)
            : undefined
        }
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onMouseEnter={showControls}
        onMouseLeave={() => scheduleHide(TOOLBAR_HIDE_AFTER_SUBTITLE_MS)}
        onClick={() => {
          // Touch has no hover: a tap reveals the toolbar, then it auto-hides.
          showControls();
          if (pointerType.current === 'touch') scheduleHide(TOOLBAR_HIDE_AFTER_TOUCH_MS);
        }}
      >
        {s.status === 'no-video' && <div className="lf-muted">未检测到视频。</div>}
        {s.status === 'no-subtitles' && (
          <div className="lf-muted">
            此视频没有可用的字幕轨道。若播放器支持，请在播放器中开启字幕（CC）后重试。
          </div>
        )}
        {s.status === 'ready' && s.mode === 'live' && !s.original && (
          <div className="lf-muted">等待字幕…（如无反应，请在播放器中开启字幕/CC）</div>
        )}
        {s.status === 'ready' && s.original && (
          <>
            {(ui.subtitleStyle?.showTranslation ?? true) && (
              <div className={`lf-subtitle-translation ${s.translating ? 'lf-pending' : ''}`}>
                {s.translating ? '翻译中…' : s.translation}
              </div>
            )}
            {(ui.subtitleStyle?.showOriginal ?? true) && (
              <div className="lf-subtitle-original">{s.original}</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Lyrics-style transcript docked on the right; current line follows playback. */
function TranscriptPanel({ ui, actions }: { ui: UIState; actions: UIActions }) {
  const s = ui.subtitleState!;
  const activeIndex = s.mode === 'track' ? s.index : ui.transcript.length - 1;
  const activeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    const active = activeRef.current;
    if (!list || !active) return;
    // Keep the current line at the ~3rd position: scroll so the item two rows
    // above it sits at the top (first/second lines naturally stay higher).
    const prev1 = active.previousElementSibling as HTMLElement | null;
    const prev2 = prev1?.previousElementSibling as HTMLElement | null;
    const anchor = prev2 ?? prev1 ?? active;
    const delta = anchor.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollBy({ top: delta, behavior: 'smooth' });
  }, [activeIndex, ui.transcript.length]);

  // Panel layout, anchored to real YouTube geometry — no hard-coded offsets.
  //  • Docked (ui.dockRect set): fill YouTube's recommendation column (#secondary)
  //    exactly — left/width from that column, top at its top (clamped below the
  //    masthead), extending to the viewport bottom. The recs are hidden behind
  //    it; the video sits in #primary to the left and is never covered.
  //  • Overlay (fallback — #secondary wrapped/absent, narrow, non-YouTube): dock
  //    to the player's right edge via CSS vars.
  const vr = ui.videoRect;
  const dr = ui.dockRect;
  let dockStyle: CSSProperties | undefined;
  if (dr) {
    dockStyle = {
      left: dr.left,
      top: dr.top,
      width: dr.width,
      right: 'auto',
      bottom: 0,
      height: 'auto',
    };
  } else if (vr) {
    // CSS custom properties aren't in the CSSProperties type, so cast.
    dockStyle = {
      '--lf-tr-top': `${Math.round(vr.top)}px`,
      '--lf-tr-height': `${Math.round(vr.height)}px`,
      '--lf-tr-left': `${Math.round(vr.left + vr.width)}px`,
      '--lf-tr-width': 'auto',
    } as CSSProperties;
  }

  return (
    <div className="lf-transcript" style={dockStyle} role="region" aria-label="字幕列表">
      <div className="lf-transcript-header">
        <span className="lf-muted">
          字幕列表{s.mode === 'live' ? '（随播放累积）' : ` · ${ui.transcript.length} 句`}
        </span>
        <button
          className="lf-close"
          style={{ position: 'static' }}
          onClick={actions.subtitleToggleTranscript}
          aria-label="关闭字幕列表"
        >
          ✕
        </button>
      </div>
      <div className="lf-transcript-list" ref={listRef}>
        {ui.transcript.length === 0 && (
          <div className="lf-muted" style={{ padding: 12 }}>
            {s.mode === 'live'
              ? '此站点无法预取完整字幕，播放过的句子会陆续出现在这里。'
              : '暂无字幕。'}
          </div>
        )}
        {ui.transcript.map((seg, i) => (
          <button
            key={i}
            ref={i === activeIndex ? activeRef : undefined}
            className={`lf-transcript-item ${i === activeIndex ? 'lf-current' : ''}`}
            onClick={() => actions.subtitleSeekTo(i)}
            aria-current={i === activeIndex}
          >
            <span className="lf-transcript-time">{formatClock(seg.start)}</span>
            <span className="lf-transcript-text">
              {seg.text}
              {seg.translation && <span className="lf-transcript-trans">{seg.translation}</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
