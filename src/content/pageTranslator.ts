import {plainInline} from '@/services/translation/inlineProtocol';
import {captureInline,renderInline,type InlineSnapshot} from './inlineDom';
import type {BlockRules} from '@/shared/readingSettings';
import type { QualitySegment } from '@/services/translation/quality';
import { ATTR_TRANSLATED } from '@/shared/constants';
import type { DisplayMode } from '@/types/models';
import { debounce } from '@/utils/async';
import {
  collectTranslatableBlocks,
  introducesUnsafeLayout,
  isOccluded,
  layoutGuardTargets,
  looksLikeTargetLanguage,
  shouldReplaceInPlace,
  snapshotWithTargets,
  type LayoutSnapshot,
} from '@/utils/dom';

/**
 * Snapshot an element's layout before a translation and expose a fresh
 * after-snapshot, reusing the exact clipping ancestors and siblings selected
 * before mutation so array positions stay comparable.
 */
function createLayoutGuard(el: HTMLElement): { before: LayoutSnapshot; after: () => LayoutSnapshot } {
  const { clips, siblings } = layoutGuardTargets(el);
  return {
    before: snapshotWithTargets(el, clips, siblings),
    after: () => snapshotWithTargets(el, clips, siblings),
  };
}

export interface PageTranslatorOptions {
  translate: (segments: QualitySegment[], signal: AbortSignal) => Promise<string[]>;
  rules?:BlockRules;
  targetLanguage: string;
  mode: DisplayMode;
  style: 'plain' | 'underline' | 'tinted' | 'blur';
  fontScale: number;
  /** AI 精译: attach paragraph context + title flags, and translate carefully
   * (smaller, serialized batches) for consistency. */
  quality?: boolean;
  onProgress?: (done: number, total: number) => void;
  onError?: (message: string) => void;
}

const MODE_ATTR = 'data-lf-mode';
const BATCH_DEBOUNCE_MS = 120;
const MAX_PER_FLUSH = 16;
/** AI 精译 sends context per paragraph, so keep its batches small. */
const MAX_PER_FLUSH_AI = 6;
/** Overlapping provider requests — the main lever for whole-page speed. */
const MAX_CONCURRENT_FLUSHES = 3;

/** Original text of a neighbouring block, for AI context (skips our injected translation). */
function neighborText(sibling: Element | null,rules?:BlockRules,snapshot?:InlineSnapshot): string | undefined {
  if (!(sibling instanceof HTMLElement)) return undefined;
  if(sibling.closest('pre,code,kbd,samp,[translate="no"],.notranslate,[contenteditable]:not([contenteditable="false"])'))return undefined;
  if([...(rules?.exclude??[]),...(rules?.stayOriginal??[])].some(selector=>{try{return !!sibling.closest(selector);}catch{return false;}}))return undefined;
  const text = plainInline(snapshot?.text??captureInline(sibling,rules).text).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 200) : undefined;
}

/**
 * Translates page blocks lazily (viewport-first) and inserts translations
 * next to the originals. Fully reversible: stop() restores the page.
 *
 * DOM shape per translated block:
 *   <p data-lf-translated>
 *     <span class="lf-original">…original child nodes…</span>
 *     <span class="lf-trans lf-tinted">…translation…</span>
 *   </p>
 * Display modes toggle via a single attribute on <html>.
 */
export class PageTranslator {
  private io: IntersectionObserver | null = null;
  private mo: MutationObserver | null = null;
  private queue = new Set<HTMLElement>();
  private inflight = new Set<HTMLElement>();
  private activeFlushes = 0;
  private spinners = new WeakMap<HTMLElement, HTMLElement>();
  private doneCount = 0;
  private totalCount = 0;
  private generation = 0;
  private controller = new AbortController();
  private counted = new WeakSet<HTMLElement>();
  private auto = true;
  private snapshots = new WeakMap<HTMLElement,InlineSnapshot>();
  private sources = new Map<HTMLElement, string>();
  private errors = new Map<HTMLElement, HTMLElement>();
  private errorSources = new WeakMap<HTMLElement,string>();
  private settleTimers: ReturnType<typeof setTimeout>[] = [];
  // AI 精译: the first batch runs alone to establish the domain + glossary; once
  // it lands, later batches overlap (seeded with that shared context) for speed.
  private qualityPrimed = false;
  public active = false;

  constructor(private opts: PageTranslatorOptions) {}

  start(auto = true): void {
    if (this.active) return;
    this.auto = auto;
    this.generation++;
    this.controller = new AbortController();
    this.queue = new Set();
    this.inflight = new Set();
    this.spinners = new WeakMap();
    this.counted = new WeakSet();
    this.sources.clear();
    this.activeFlushes = 0;
    this.doneCount = this.totalCount = 0;
    this.active = true;
    this.qualityPrimed = false;
    if (this.auto) document.documentElement.setAttribute(MODE_ATTR, this.opts.mode);

    const generation = this.generation;
    this.io = new IntersectionObserver(
      (entries) => {
        if (generation !== this.generation || !this.active) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            this.queue.add(entry.target as HTMLElement);
            this.io?.unobserve(entry.target);
          }
        }
        this.pumpSoon();
      },
      { rootMargin: '200px 0px' },
    );

    if (this.auto) this.observeBlocks(this.collect());

    this.mo = new MutationObserver((records) => this.onMutations(records));
    this.mo.observe(document.body, { childList: true, characterData: true, attributes:true,attributeFilter:['href','target','translate','contenteditable','class'], subtree: true });

    // A block that's momentarily occluded when it's flushed (header load
    // animations, cookie/subscribe overlays that mount as translation starts)
    // is dropped and — because the observer already unobserved it — never
    // retried. The top-of-page title is the usual victim. Re-sweep a few times
    // so any still-untranslated, now-unoccluded block near the viewport lands.
    this.settleTimers = (this.auto ? [800, 2500, 5000, 9000] : []).map((ms) =>
      setTimeout(() => this.requeueVisibleUntranslated(), ms),
    );
  }

  /**
   * Re-queue collected blocks that are near the viewport, untranslated, and no
   * longer occluded — recovering ones dropped by a transient occlusion at flush
   * time. Stays viewport-scoped so it preserves the lazy, viewport-first design.
   */
  private requeueVisibleUntranslated(): void {
    if (!this.active) return;
    let added = false;
    for (const el of this.collect()) {
      if (el.hasAttribute(ATTR_TRANSLATED) || this.inflight.has(el) || this.queue.has(el) || this.errors.has(el)) continue;
      if (looksLikeTargetLanguage(el.textContent?.trim() ?? '', this.opts.targetLanguage)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < -200 || r.top > window.innerHeight + 200) continue; // keep it viewport-first
      if (isOccluded(el)) continue;
      this.queue.add(el);
      added = true;
    }
    if (added) this.pumpSoon();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.generation++;
    this.controller.abort();
    this.io?.disconnect();
    this.mo?.disconnect();
    this.io = null;
    this.mo = null;
    this.queue.clear();
    this.inflight.clear();
    for (const error of this.errors.values()) error.remove();
    this.errors.clear();
    this.sources.clear();
    this.activeFlushes = 0;
    this.pumpSoon.cancel();
    this.rescanSoon.cancel();
    this.settleTimers.forEach(clearTimeout);
    this.settleTimers = [];
    if (this.auto) document.documentElement.removeAttribute(MODE_ATTR);

    this.withSelfMutation(() => {
      for (const el of document.querySelectorAll<HTMLElement>('.lf-loading')) el.remove();
      for (const el of document.querySelectorAll<HTMLElement>(`[${ATTR_TRANSLATED}]`)) {
        const original = el.querySelector(':scope > .lf-original');
        el.querySelector(':scope > .lf-trans')?.remove();
        if (original) {
          while (original.firstChild) el.insertBefore(original.firstChild, original);
          original.remove();
        }
        el.removeAttribute(ATTR_TRANSLATED);
        el.classList.remove('lf-replaced', 'lf-stacked');
      }
    });
    this.doneCount = 0;
    this.totalCount = 0;
  }

  setMode(mode: DisplayMode): void {
    this.opts.mode = mode;
    if (!this.active || !this.auto) return;
    const guards = [...this.sources.keys()].filter(el => el.isConnected).map(el => ({el, guard:createLayoutGuard(el)}));
    this.withSelfMutation(() => {
      for (const {el} of guards) el.classList.remove('lf-stacked');
      document.documentElement.setAttribute(MODE_ATTR, mode);
      if (mode === 'side-by-side') for (const {el,guard} of guards) {
        if (introducesUnsafeLayout(guard.before, guard.after())) el.classList.add('lf-stacked');
      }
    });
  }

  configure(options: Partial<Pick<PageTranslatorOptions, 'targetLanguage' | 'quality' | 'mode' | 'style' | 'fontScale' | 'rules'>>): void {
    Object.assign(this.opts, options);
  }

  /** Toggle AI 精译 (context + glossary + title handling). Set before start(). */
  setQuality(quality: boolean): void {
    this.opts.quality = quality;
  }

  private blocked(el:HTMLElement):boolean {
    if(el.closest('pre,code,kbd,samp,[translate="no"],.notranslate,[contenteditable]:not([contenteditable="false"]),#lf-host'))return true;
    return [...(this.opts.rules?.exclude??[]),...(this.opts.rules?.stayOriginal??[])].some(selector=>{try{return !!el.closest(selector);}catch{return false;}});
  }
  private forgetCount(el:HTMLElement):void {
    if(this.counted.has(el)){this.counted.delete(el);this.totalCount=Math.max(0,this.totalCount-1);}
  }
  private neighbor(sibling:Element|null):string|undefined {
    const snapshot=sibling instanceof HTMLElement&&this.sources.get(sibling)===this.sourceSignature(sibling)?this.snapshots.get(sibling):undefined;
    return neighborText(sibling,this.opts.rules,snapshot);
  }

  private collect():HTMLElement[] {return collectTranslatableBlocks(document.body,this.opts.rules).filter(el=>/[a-zA-Z]{2}/.test(plainInline(captureInline(el,this.opts.rules).text)));}
  translateElement(el:HTMLElement):void {
    if(!this.active||el.hasAttribute(ATTR_TRANSLATED)||this.inflight.has(el)||!this.collect().includes(el))return;
    if(!this.counted.has(el)){this.counted.add(el);this.totalCount++;}
    this.io?.unobserve(el);this.queue.add(el);this.pumpSoon();
  }

  private observeBlocks(blocks: HTMLElement[]): void {
    for (const block of blocks) {
      const text = block.textContent?.trim() ?? '';
      if (looksLikeTargetLanguage(text, this.opts.targetLanguage)) continue;
      if (this.counted.has(block) || this.inflight.has(block) || this.queue.has(block) || this.errors.has(block)) continue;
      this.counted.add(block);
      this.totalCount++;
      this.io?.observe(block);
    }
    this.opts.onProgress?.(this.doneCount, this.totalCount);
  }

  private rescanSoon = debounce(() => {
    if (!this.active) return;
    if (this.auto) this.observeBlocks(this.collect());
  }, 400);

  private pumpSoon = debounce(() => this.pump(), BATCH_DEBOUNCE_MS);

  /** Keep up to MAX_CONCURRENT_FLUSHES provider requests in flight at once. */
  private pump(): void {
    if (!this.active) return;
    // AI 精译: the first (priming) batch runs alone to establish the domain +
    // glossary; afterwards batches overlap like fast MT. Fast mode always overlaps.
    const maxConcurrent =
      this.opts.quality && !this.qualityPrimed ? 1 : MAX_CONCURRENT_FLUSHES;
    while (this.activeFlushes < maxConcurrent && this.queue.size > 0) {
      this.activeFlushes++;
      // flush() runs synchronously through batch selection before its first
      // await, so concurrent calls pick disjoint batches.
      const generation = this.generation;
      void this.flush(generation).finally(() => {
        if (generation !== this.generation) return;
        this.activeFlushes--;
        this.pump();
      });
    }
  }

  private async flush(generation: number): Promise<void> {
    if (!this.active || this.queue.size === 0) return;
    const eligible=new Set(this.collect());
    const perFlush = this.opts.quality ? MAX_PER_FLUSH_AI : MAX_PER_FLUSH;
    const batch = [...this.queue].slice(0, perFlush).filter((el) => {
      this.queue.delete(el);
      if (!el.isConnected || this.inflight.has(el) || el.hasAttribute(ATTR_TRANSLATED)) return false;
      if(!eligible.has(el)){this.forgetCount(el);return false;}
      // Skip content covered by an overlay (carousel slides / mega-menus stacked
      // behind the page via z-index) — translating them causes overlapping mess.
      if (isOccluded(el)) return false;
      return true;
    });
    if (batch.length === 0) return;
    batch.forEach((el) => this.inflight.add(el));
    // Tiny spinner after each paragraph so the user sees it loading.
    this.withSelfMutation(() => batch.forEach((el) => this.showSpinner(el)));

    try {
      const signatures = batch.map(el=>this.sourceSignature(el));
      const segments = batch.map((el) => this.toSegment(el));
      const translations = await this.opts.translate(segments, this.controller.signal);
      if (!this.active || generation !== this.generation) return;
      // First AI batch succeeded → domain + glossary are established; allow the
      // remaining batches to overlap.
      this.qualityPrimed = true;
      let applied = 0;
      this.withSelfMutation(() => {
        batch.forEach((el, i) => {
          this.hideSpinner(el); // remove before applyTranslation moves children
          const translation = translations[i];
          if (!el.isConnected) return;
          if(this.blocked(el)){this.forgetCount(el);return;}
          if (this.sourceSignature(el) !== signatures[i]) {
            this.queue.add(el);
            return;
          }
          if (!translation) { this.showError(el, '没有收到有效译文'); return; }
          // Layout guard: if the rendered translation newly overflows the
          // element or a clipping ancestor, or newly overlaps a neighbour,
          // revert — better untranslated than breaking the layout.
          const layout = createLayoutGuard(el);
          if (!this.applyTranslation(el, translation)) {this.showError(el,'译文格式校验失败，已保留原文和代码');return;}
          if (introducesUnsafeLayout(layout.before, layout.after())) {
            this.revertTranslation(el);
            this.sources.delete(el);
            this.showError(el, '译文可能破坏页面排版，已保留原文');
          } else {
            applied++;
          }
        });
      });
      this.doneCount += applied;
      this.opts.onProgress?.(this.doneCount, this.totalCount);
    } catch (err) {
      if (!this.active || generation !== this.generation || this.controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      this.withSelfMutation(() => batch.forEach((el) => {
        this.hideSpinner(el);
        if (el.isConnected) this.showError(el, message);
      }));
      this.opts.onError?.(message);
    } finally {
      if (generation === this.generation) {
        this.withSelfMutation(() => batch.forEach((el) => this.hideSpinner(el)));
        batch.forEach((el) => this.inflight.delete(el));
      }
    }
  }

  private sourceText(el: HTMLElement): string {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('.lf-trans,.lf-loading,.lf-error').forEach((node) => node.remove());
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  private sourceSignature(el:HTMLElement):string {
    const copy=el.cloneNode(true) as HTMLElement;copy.querySelectorAll('.lf-trans,.lf-loading,.lf-error').forEach(node=>node.remove());
    const original=copy.querySelector(':scope > .lf-original');
    if(original){while(original.firstChild)copy.insertBefore(original.firstChild,original);original.remove();}
    return copy.innerHTML;
  }

  private onMutations(records: MutationRecord[]): void {
    if (!this.active || !records.length) return;
    for (const [el, source] of this.sources) {
      if (!el.isConnected) { this.sources.delete(el); continue; }
      if(!records.some(record=>record.target===el||el.contains(record.target)||(record.type==='attributes'&&record.target instanceof Element&&record.target.contains(el))))continue;
      if(this.blocked(el)){
        this.withoutObservation(()=>this.revertTranslation(el));this.sources.delete(el);this.snapshots.delete(el);this.queue.delete(el);this.forgetCount(el);this.doneCount=Math.max(0,this.doneCount-1);continue;
      }
      if (this.sourceSignature(el) === source && el.querySelector(':scope > .lf-trans')) continue;
      this.withoutObservation(() => this.revertTranslation(el));
      this.sources.delete(el);
      this.doneCount = Math.max(0, this.doneCount - 1);
      if (!this.inflight.has(el)) this.queue.add(el);
    }
    for (const [el, button] of this.errors) {
      if (!el.isConnected || !el.contains(button) || this.sourceText(el) !== this.errorSources.get(el)) {
        this.withoutObservation(() => button.remove());
        this.errors.delete(el);
        if (el.isConnected) { this.queue.add(el); } else this.counted.delete(el);
      }
    }
    this.rescanSoon();
    this.pumpSoon();
  }

  private showError(el: HTMLElement, message: string): void {
    if (this.errors.has(el)) return;
    const generation = this.generation;
    this.errorSources.set(el, this.sourceText(el));
    const button = document.createElement('button');
    button.className = 'lf-error';
    button.type = 'button';
    button.textContent = '翻译失败 · 重试';
    button.title = message;
    button.setAttribute('translate', 'no');
    button.addEventListener('click', (event) => {
      event.preventDefault(); event.stopPropagation();
      if (!this.active || generation !== this.generation) return;
      this.withSelfMutation(() => { button.remove(); this.errors.delete(el); });
      this.queue.add(el); this.pumpSoon();
    });
    el.append(button);
    this.errors.set(el, button);
  }

  /** Build the translate segment for a block: plain text in fast mode; text +
   * neighbour context + title flag in AI 精译 mode. */
  private toSegment(el: HTMLElement): QualitySegment {
    const snapshot=captureInline(el,this.opts.rules);this.snapshots.set(el,snapshot);
    const text = snapshot.bindings.size ? snapshot.text : this.sourceText(el);
    const format = snapshot.bindings.size ? 'inline' as const : undefined;
    if (!this.opts.quality) return { text,format };
    return {
      text,format,
      before: this.neighbor(el.previousElementSibling),
      after: this.neighbor(el.nextElementSibling),
      isTitle: /^H[1-6]$/.test(el.tagName) || el.getAttribute('role') === 'heading',
    };
  }

  private showSpinner(el: HTMLElement): void {
    if (this.spinners.has(el) || el.hasAttribute(ATTR_TRANSLATED)) return;
    const spinner = document.createElement('span');
    spinner.className = 'lf-loading';
    spinner.setAttribute('aria-hidden', 'true');
    el.appendChild(spinner);
    this.spinners.set(el, spinner);
  }

  private hideSpinner(el: HTMLElement): void {
    const spinner = this.spinners.get(el);
    if (spinner) {
      spinner.remove();
      this.spinners.delete(el);
    }
  }

  /** Undo a single element's translation (layout guard rejected it). */
  private revertTranslation(el: HTMLElement): void {
    const original = el.querySelector(':scope > .lf-original');
    el.querySelector(':scope > .lf-trans')?.remove();
    if (original) {
      while (original.firstChild) el.insertBefore(original.firstChild, original);
      original.remove();
    }
    el.removeAttribute(ATTR_TRANSLATED);
    el.classList.remove('lf-replaced', 'lf-stacked');
  }

  private applyTranslation(el: HTMLElement, translation: string): boolean {
    if (el.hasAttribute(ATTR_TRANSLATED)) return false;
    const snapshot=this.snapshots.get(el)??captureInline(el,this.opts.rules);
    const translatedContent=document.createElement('span');
    if(!renderInline(snapshot,translation,translatedContent))return false;

    // Decide BEFORE moving children out (it inspects el.textContent).
    // Layout-sensitive elements: hide the original and show only the
    // translation in place (no added block) so tight layouts don't break.
    this.sources.set(el, this.sourceSignature(el));
    const replace = shouldReplaceInPlace(el);
    if (replace) el.classList.add('lf-replaced');

    const original = document.createElement('span');
    original.className = 'lf-original';
    while (el.firstChild) original.appendChild(el.firstChild);

    // Headings read cleaner as plain text below the title, without the
    // tinted/underline block the body paragraphs use.
    const isHeading = /^H[1-6]$/.test(el.tagName);
    const style = replace || isHeading ? 'plain' : this.opts.style;
    const trans = document.createElement('span');
    trans.className = `lf-trans lf-style-${style}${isHeading && !replace ? ' lf-heading' : ''}`;
    trans.setAttribute('translate', 'no');
    trans.style.setProperty('--lf-font-scale', String(this.opts.fontScale));
    trans.append(...translatedContent.childNodes);
    if (style === 'blur') {
      trans.tabIndex = 0;
      trans.setAttribute('role', 'button');
      trans.setAttribute('aria-label', '显示或隐藏译文');
      const toggle = () => {
        const revealed = trans.classList.toggle('lf-revealed');
        trans.setAttribute('aria-expanded', String(revealed));
      };
      trans.setAttribute('aria-expanded', 'false');
      trans.addEventListener('click', toggle);
      trans.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    }

    el.appendChild(original);
    el.appendChild(trans);
    el.setAttribute(ATTR_TRANSLATED, '');
    return true;
  }

  private withoutObservation(fn: () => void): void {
    try { fn(); } finally { this.mo?.takeRecords(); }
  }

  private withSelfMutation(fn: () => void): void {
    // Process real site changes queued before our own writes; discard only
    // synchronous records produced by our writes, never an entire browser tick.
    const pending = this.mo?.takeRecords() ?? [];
    if (pending.length) this.onMutations(pending);
    this.withoutObservation(fn);
  }
}
