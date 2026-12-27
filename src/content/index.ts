import { isAssistantConfigured } from '@/shared/assistantConfig';
import { dictionaryGloss } from '@/shared/dictionaryEntry';
import type { KoilingoLookup } from '@/shared/koilingo';
import { isChineseLookup, wordSpeechLanguage, wordSpeechText } from '@/shared/chinese';
import {HoverTranslator} from './hoverTranslator';
import { copyText } from './copyText';
import {collectTranslatableBlocks} from '@/utils/dom';
import {rulesFor,termsFor} from '@/shared/readingSettings';
import {QualityRepairBudget} from '@/services/translation/repair';
import {checkInvariants} from '@/services/translation/invariants';
import {plainInline} from '@/services/translation/inlineProtocol';
import { sendTranslation } from '@/shared/messages';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import shadowCss from './ui/shadow.css?inline';
import './styles.css';
import { BbcAdapter } from '@/adapters/bbc';
import { GenericHtml5Adapter } from '@/adapters/generic';
import { TedAdapter } from '@/adapters/ted';
import { YouTubeAdapter } from '@/adapters/youtube';
import { initTimedTextCapture, onTimedTextCaptured } from '@/adapters/youtube/timedtext';
import {
  explainDifficultWordsPrompt,
  explainGrammarPrompt,
  explainWordPrompt,
  generateExamplesPrompt,
  rewritePrompt,
} from '@/services/ai/prompts';
import { VideoAdapterRegistry } from '@/services/video/adapter';
import { SubtitleController } from '@/services/video/controller';
import { sendRequest, type Response, type TabEnvelope } from '@/shared/messages';
import { shouldAutoTranslate, type ProviderSelection, type UserSettings } from '@/shared/settings';
import { builtinEntityMap, builtinGlossary } from '@/services/translation/builtinGlossary';
import { classifyDomain, type PageDomain } from '@/services/translation/domainClassifier';
import { EntityMemory, type TranslationContext } from '@/services/translation/entityMemory';
import type { Glossary, QualitySegment } from '@/services/translation/quality';
import { expandSegments, recomposeBlocks } from '@/services/translation/sentenceUnits';
import type { DisplayMode, PronunciationAccent } from '@/types/models';
import { extractPageText, sentenceAround } from '@/utils/dom';
import { PageTranslator } from './pageTranslator';
import { injectYouTubePlayerButton } from './youtubeButton';
import { App, type UIActions } from './ui/App';
import { showToast, uiStore, type AnchorRect } from './ui/store';
import {
  isFrameMessage,
  makeFrameCommand,
  shouldStartSubtitleFrame,
  type SubtitleFrameCommand,
} from './frameBridge';
import { createSubtitleRuntime } from './subtitleRuntime';

if (document.contentType === 'text/html') {
  // Top frame runs the full app; child frames (embedded players such as
  // YouTube in Khan Academy) run only the two-line subtitle runtime.
  if (window.top === window) void main();
  else void startChildSubtitleRuntime();
}

async function main() {
  let settings: UserSettings = await sendRequest('settings.get', null).catch(() => null as never);
  if (!settings) return; // background unavailable (e.g. extension reloading)

  /* ---------- shadow-DOM UI host ---------- */

  const host = document.createElement('div');
  host.id = 'lf-host';
  host.style.all = 'initial';
  // Open, not closed: "type anywhere to focus the composer" pages (ChatGPT)
  // decide whether you're already typing by looking at
  // document.activeElement.shadowRoot.activeElement. A closed root reads as
  // null there, so they treat our textarea as "not an input", steal focus on
  // the first keydown (in capture phase, before stopPageHotkeys can run) and
  // the text lands in their box. Closed mode never hid keystrokes anyway —
  // page capture listeners see every key event before it reaches us.
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = shadowCss;
  shadow.appendChild(style);
  const mount = document.createElement('div');
  shadow.appendChild(mount);
  document.documentElement.appendChild(host);

  const isOwnEvent = (e: Event) => e.composedPath().includes(host);

  // Keys typed into our own fields must not reach page shortcuts: the page only
  // sees the retargeted host, so e.g. YouTube treats Space/k/f/j as player
  // hotkeys and preventDefaults Space — which also breaks IME candidate commit.
  // Escape still bubbles so the page-level close handlers keep working.
  // Listen on the shadow root itself so composedPath()[0] is the inner target.
  const stopPageHotkeys = (e: Event) => {
    if ((e as KeyboardEvent).key === 'Escape') return;
    const target = e.composedPath()[0];
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
      e.stopPropagation();
    }
  };
  for (const type of ['keydown', 'keypress', 'keyup'] as const) shadow.addEventListener(type, stopPageHotkeys);

  /* ---------- page translation ---------- */

  // Whole-page translation. 'fast' uses machine translation (its own fast
  // provider) so a slow LLM chosen for selection/explanations doesn't make整页
  // 翻译 crawl. 'ai' uses the LLM with context + a per-page glossary threaded
  // across batches for terminology consistency.
  let pageMode: 'fast' | 'ai' = settings.pageTranslationMode;
  let pageGlossary: Glossary = {};
  // Domain inferred by the first AI batch, reused by the rest (no re-inference).
  let pageDomain: string | undefined;

  // Page-level entity consistency: one memory shared by page translation and
  // subtitles, so a name keeps a single rendering across all batches.
  let entityMemory = new EntityMemory();
  let pageGeneration = 0;
  const recordRepair=(outcome:import('@/services/translation/repair').RepairOutcome)=>{void sendRequest('risk.validation',{outcome}).catch(()=>{});};
  let repairBudget=new QualityRepairBudget(settings.qualityRepair.maxPerPage,recordRepair);
  let classifiedDomain: PageDomain | undefined;
  const pageDomainClass = (): PageDomain =>
    (classifiedDomain ??= classifyDomain({
      hostname: location.hostname,
      title: document.title,
      metadata:
        document.querySelector('meta[name="description"]')?.getAttribute('content') ?? undefined,
      textSample: document.body?.innerText?.slice(0, 2000),
    }));
  const translationContext = (): TranslationContext => {
    const domain = pageDomainClass();
    // Built-in canonical renderings outrank learned ones (merge order matters).
    return { domain, entities: { ...entityMemory.snapshot(), ...builtinEntityMap(domain) } };
  };

  // Resolve an OpenAI-compatible endpoint for AI 精译 from the user's config.
  const aiTranslationProvider = (): ProviderSelection => {
    const p = settings.translationProvider;
    if (p === 'anthropic' || p === 'openai' || p.startsWith('custom:')) return p;
    if(settings.providers.anthropic?.apiKey)return 'anthropic';
    const first = settings.customEndpoints[0];
    return first ? (`custom:${first.id}` as ProviderSelection) : 'openai';
  };

  // Video subtitles use the configured translation provider (the LLM — product
  // decision, not a speed choice). A coordinated worker-pool pre-fill in the
  // SubtitleController's worker-pool pre-fill keeps it ahead of playback.
  const translateSubtitle = async (texts: string[]) => {
    const generation = pageGeneration;
    const res = await sendRequest('translation.translate', {
      texts,
      from: settings.sourceLanguage,
      to: settings.targetLanguage,
      context: translationContext(),
    });
    if (generation === pageGeneration) entityMemory.recordAll(res.entities, { domain: pageDomainClass() });
    return res.translations;
  };

  async function repairPageUnits(units:QualitySegment[],translations:string[],signal:AbortSignal):Promise<string[]> {
    const generation=pageGeneration;const budget=repairBudget;const config=settings;const selection=aiTranslationProvider();
    const available=selection==='anthropic'?!!config.providers.anthropic?.apiKey:selection==='openai'?!!config.providers.openai?.apiKey:selection.startsWith('custom:')&&!!config.customEndpoints.find(endpoint=>`custom:${endpoint.id}`===selection)?.baseUrl;
    const known={...translationContext().entities,...termsFor(config,pageDomainClass(),config.targetLanguage)};
    return Promise.all(units.map(async(seg,index)=>budget.repair({text:seg.text,translation:translations[index]??'',from:config.sourceLanguage,to:config.targetLanguage,known,signal,enabled:config.qualityRepair.enabled,available,run:async()=>{
      const failures=checkInvariants(plainInline(seg.text),plainInline(translations[index]??''),known).failures.map(f=>f.type);
      const result=await sendTranslation('translation.translateQuality',{segments:[seg],from:config.sourceLanguage,to:config.targetLanguage,provider:selection,model:selection==='anthropic'?config.repairModel:undefined,domain:pageDomain,glossary:pageGlossary,repair:{previous:translations[index]??'',failures}},signal);
      signal.throwIfAborted();if(generation!==pageGeneration)throw new DOMException('Stale repair','AbortError');return result.translations[0]??'';
    }})));
  }

  const translatePage = async (segments: QualitySegment[], signal: AbortSignal) => {
    const generation = pageGeneration;
    // Sentence-aware units: each block is split into sentences so the model
    // parses one sentence at a time; the block is recomposed afterwards.
    if (pageMode === 'ai') {
      const { units, counts } = expandSegments(segments, true);
      const res = await sendTranslation('translation.translateQuality', {
        segments: units,
        from: settings.sourceLanguage,
        to: settings.targetLanguage,
        provider: aiTranslationProvider(),
        model:aiTranslationProvider()==='anthropic'?settings.repairModel:undefined,
        domain: pageDomain ?? (pageDomainClass()==='general'?undefined:pageDomainClass()),
        glossary: pageGlossary,
      }, signal);
      signal.throwIfAborted();
      if (generation !== pageGeneration) throw new DOMException('Stale page', 'AbortError');
      if (res.glossary) {
        pageGlossary = { ...pageGlossary, ...res.glossary };
        // Share proper-noun renderings with the fast/subtitle pipeline too.
        for (const [term, entry] of Object.entries(res.glossary)) {
          if (/^[A-Z]/.test(term)) entityMemory.record(term, entry.translation, { domain: entry.domain });
        }
      }
      if (!pageDomain && res.domain) pageDomain = res.domain; // lock in after batch 1
      return recomposeBlocks(await repairPageUnits(units,res.translations,signal), counts);
    }
    const { units, counts } = expandSegments(segments, false);
    const res = await sendTranslation('translation.translate', {
      texts: units.map((u) => u.text),
      from: settings.sourceLanguage,
      to: settings.targetLanguage,
      provider: settings.pageTranslationProvider,
      context: translationContext(),
      kind: 'page',
    }, signal);
    signal.throwIfAborted();
    if (generation !== pageGeneration) throw new DOMException('Stale page', 'AbortError');
    if (generation === pageGeneration) entityMemory.recordAll(res.entities, { domain: pageDomainClass() });
    return recomposeBlocks(await repairPageUnits(units,res.translations,signal), counts);
  };

  let errorToastShown = false;
  const translator = new PageTranslator({
    translate: translatePage,
    rules:rulesFor(settings,location.hostname),
    targetLanguage: settings.targetLanguage,
    mode: settings.displayMode,
    quality: settings.pageTranslationMode === 'ai',
    style: settings.translationStyle,
    fontScale: settings.fontScale,
    onProgress: (done, total) => uiStore.set({ progress: { done, total } }),
    onError: (message) => {
      // Transient per-line failures (bad JSON / count mismatch) self-heal via
      // retry — don't nag. Only surface a likely config problem (key/URL/model)
      // once per translation run.
      if (/valid JSON|translations in response/i.test(message)) return;
      if (errorToastShown) return;
      errorToastShown = true;
      showToast(`翻译失败：${message}`);
    },
  });

  const hoverPageTranslator=new PageTranslator({translate:translatePage,targetLanguage:settings.targetLanguage,mode:'bilingual',style:settings.translationStyle,fontScale:settings.fontScale,rules:rulesFor(settings,location.hostname)});
  let hoverController:HoverTranslator|undefined;
  function stopHover(){hoverController?.stop();hoverController=undefined;hoverPageTranslator.stop();}
  function configureHover(){
    stopHover();if(!settings.hoverTranslation.enabled||translator.active||settings.neverTranslateSites.includes(location.hostname))return;
    hoverPageTranslator.configure({targetLanguage:settings.targetLanguage,quality:settings.pageTranslationMode==='ai',style:settings.translationStyle,fontScale:settings.fontScale,rules:rulesFor(settings,location.hostname)});
    hoverPageTranslator.start(false);
    hoverController=new HoverTranslator({modifier:settings.hoverTranslation.modifier,resolve:target=>collectTranslatableBlocks(document.body,rulesFor(settings,location.hostname)).find(el=>el===target||el.contains(target)),translate:element=>{if(!translator.active)hoverPageTranslator.translateElement(element);}});hoverController.start();
  }

  function togglePage() {
    if (translator.active) {
      translator.stop();
      configureHover();
      uiStore.set({ pageActive: false, progress: { done: 0, total: 0 } });
    } else {
      errorToastShown = false; // re-arm the one-time error toast for this run
      stopHover();
      translator.start();
      uiStore.set({ pageActive: true });
    }
    // Green toolbar badge while this tab is being translated.
    void sendRequest('action.setBadge', { active: translator.active }).catch(() => {});
  }

  // Translate the whole page in a chosen mode. When it's already active this
  // just toggles it off (restore). 'bilingual' keeps the original above each
  // translation; 'translation-only' replaces the original in place (Chrome-style).
  function translatePageAs(mode: DisplayMode, quality: 'fast' | 'ai' = 'fast') {
    if (!translator.active) {
      translator.setMode(mode);
      pageMode = quality;
      // Fresh run, but seeded with what the page already established: entity
      // renderings from earlier subtitle/fast batches and the deterministic
      // domain classification (the model still refines a 'general' page).
      // Built-in canonical renderings win over learned ones.
      pageGlossary = { ...entityMemory.toGlossary(), ...builtinGlossary(pageDomainClass()) };
      pageDomain = pageDomainClass() === 'general' ? undefined : pageDomainClass();
      translator.setQuality(quality === 'ai');
      void sendRequest('settings.set', {
        patch: { displayMode: mode, pageTranslationMode: quality },
      }).catch(() => {});
    }
    togglePage();
  }

  /* ---------- subtitle learning ---------- */

  const adapterRegistry = new VideoAdapterRegistry()
    .register(new YouTubeAdapter())
    .register(new TedAdapter())
    .register(new BbcAdapter())
    .register(new GenericHtml5Adapter());

  let videoWatchedRecorded = false;
  // Tracks the YouTube videoId so SPA navigation to a different video hard-resets
  // the subtitle session (old segments must never advance against the new video).
  let lastVideoId = currentVideoId();
  // True from yt-navigate-start until the new page settles: the video frame goes
  // black / repositions during this window, so we freeze the layout sync (no rect
  // updates) and keep the overlay hidden — nothing can jump.
  let navigating = false;
  const subtitleController = new SubtitleController(adapterRegistry, {
    translate: translateSubtitle,
    onState: (state) => uiStore.set({ subtitleState: state }),
    onDebug: (info) => uiStore.set({ subtitleDebug: info }),
    onTranscript: (segments) => uiStore.set({ transcript: segments }),
    smartTranslate: async (texts) =>
      (
        await sendRequest('subtitle.smartTranslate', {
          texts,
          to: settings.targetLanguage,
          context: translationContext(),
        })
      ).sentences,
  });

  // Auto-open coordination. Opening in live mode and then upgrading to the full
  // transcript flickers; on YouTube we instead wait for captions to be ready
  // and open directly in track mode.
  let autoSubtitleArmed = false; // want to auto-open on this page
  let autoSubtitleOpened = false; // already auto-opened (don't repeat)
  let subtitleUpgraded = false; // live→track upgrade already done

  function openAutoSubtitle() {
    if (!autoSubtitleArmed || autoSubtitleOpened || uiStore.get().subtitleVisible) return;
    autoSubtitleArmed = false;
    autoSubtitleOpened = true;
    void toggleSubtitlePanel();
  }

  function requestAutoSubtitle() {
    if (autoSubtitleArmed || autoSubtitleOpened || uiStore.get().subtitleVisible) return;
    autoSubtitleArmed = true;
    if (/(^|\.)youtube\.com$/.test(location.hostname)) {
      // Prefer opening once the player has fetched captions (→ track mode).
      // onTimedTextCaptured triggers openAutoSubtitle; this is the fallback.
      setTimeout(openAutoSubtitle, 5000);
    } else {
      openAutoSubtitle();
    }
  }

  function resetAutoSubtitle() {
    autoSubtitleArmed = false;
    autoSubtitleOpened = false;
    subtitleUpgraded = false;
  }

  function detectVideo(attempt = 0) {
    if (isVideoPage() && findMainVideo()) {
      uiStore.set({ videoDetected: true });
      startVideoLayoutSync(); // pin the floating buttons to the video
      // Auto-open the bilingual subtitle panel: globally, or on this site.
      const autoSubtitle =
        settings.autoSubtitleVideoSites || settings.autoSubtitleSites.includes(location.hostname);
      if (autoSubtitle) requestAutoSubtitle();
    } else if (attempt < 5) {
      setTimeout(() => detectVideo(attempt + 1), 1500);
    }
  }
  // detectVideo() is invoked after all `let` declarations below are
  // initialized (it calls startVideoLayoutSync / toggleSubtitlePanel).

  // YouTube: a native-looking button in the player control bar opens the
  // quick-action menu (translate page / subtitles / styles / learning panel).
  if (/(^|\.)youtube\.com$/.test(location.hostname)) {
    injectYouTubePlayerButton((rect) => {
      const open = uiStore.get().playerMenu !== null;
      uiStore.set({ playerMenu: open ? null : { x: rect.left, y: rect.top } });
    });
    // SPA navigation: leaving a watch page tears down the video UI (so the
    // buttons/subtitle don't linger over the feed); entering one re-detects.

    // Hide the old overlay the INSTANT navigation begins — before the video frame
    // goes black / repositions — so it can't jump. Freeze the layout sync (below)
    // so nothing repositions during the transition; detach stops the sync loop and
    // clears the old segments now. subtitleVisible is kept so the overlay is
    // restored once the new video loads. The full hard reset still runs at -finish.
    window.addEventListener('yt-navigate-start', () => {
      navigating = true;
      if (!uiStore.get().subtitleVisible) return;
      subtitleController.detach();
      uiStore.set({ subtitleState: null, transcript: [], transcriptVisible: false, subtitleDebug: null });
    });

    window.addEventListener('yt-navigate-finish', () => {
      const newVideoId = currentVideoId();
      if (newVideoId !== lastVideoId) {
        lastVideoId = newVideoId;
        // Hard video-context reset: the player reuses the same <video> element,
        // so the old segments would keep advancing against the NEW video's time.
        // Tear the session down immediately (clears segments/track/index/text,
        // cancels in-flight fill/translations via the generation bump) before
        // the new video plays.
        const wasVisible = uiStore.get().subtitleVisible;
        subtitleController.detach();
        uiStore.set({ subtitleState: null, transcript: [], transcriptVisible: false, subtitleDebug: null });
        videoWatchedRecorded = false;
        subtitleUpgraded = false;
        setTimeout(() => {
          navigating = false; // new page settled — resume layout tracking
          resetAutoSubtitle();
          if (isVideoPage()) {
            detectVideo();
            if (wasVisible) void reattachSubtitle(); // rebind to the new video
          } else {
            uiStore.set({
              subtitleVisible: false,
              videoDetected: false,
              videoRect: null,
              playerMenu: null,
            });
          }
        }, 300);
        return;
      }
      // Same videoId (e.g. re-navigation to the current video): if the overlay
      // was hidden at navigate-start, restore it once the page settles.
      setTimeout(() => {
        navigating = false; // page settled — resume layout tracking
        resetAutoSubtitle();
        if (isVideoPage()) {
          detectVideo();
          const state = uiStore.get();
          if (state.subtitleVisible && !state.subtitleState) void reattachSubtitle();
        } else {
          if (uiStore.get().subtitleVisible) void toggleSubtitlePanel();
          uiStore.set({ videoDetected: false, videoRect: null, playerMenu: null });
        }
      }, 300);
    });
  }

  // YouTube: once the player fetches captions (user enables CC), the page
  // hook hands us a valid full-transcript URL — upgrade live mode to the
  // complete track without the user doing anything else.
  if (/(^|\.)youtube\.com$/.test(location.hostname)) {
    initTimedTextCapture();
    onTimedTextCaptured(() => {
      // Auto-open path: captions are now ready — open directly in track mode.
      if (autoSubtitleArmed) {
        openAutoSubtitle();
        return;
      }
      // Manual early-open path: upgrade live → full transcript, at most once.
      const ui = uiStore.get();
      if (ui.subtitleVisible && ui.subtitleState?.mode === 'live' && !subtitleUpgraded) {
        subtitleUpgraded = true;
        void subtitleController.attach(location.href).then(() => {
          showToast('已获取完整字幕，切换到整片模式');
        });
      }
    });
  }

  // Feed/list pages (e.g. YouTube home, search) have hover-preview thumbnails
  // that are real <video> elements. Only show the video UI on a genuine watch
  // page. Known sites are gated by URL; unknown sites fall back to a size
  // heuristic in findMainVideo (a main player is large; a thumbnail is not).
  function isVideoPage(): boolean {
    const host = location.hostname;
    const path = location.pathname;
    if (/(^|\.)youtube\.com$/.test(host)) return /^\/(watch|shorts|embed)\b/.test(path);
    if (/(^|\.)bilibili\.com$/.test(host)) {
      return /^\/(video|bangumi|cheese|medialist|watchlater|list|festival)\b/.test(path);
    }
    return true;
  }

  const urlGatedSite = /(^|\.)(youtube|bilibili)\.com$/.test(location.hostname);

  // The main <video> on the page — anchors the FAB + subtitle panel.
  function findMainVideo(): HTMLVideoElement | null {
    if (!isVideoPage()) return null;
    // Unknown sites: require the player to occupy a meaningful part of the
    // viewport so feed thumbnails don't qualify.
    const minMainWidth = Math.min(window.innerWidth * 0.5, 600);
    const videos = [...document.querySelectorAll('video')].filter((v) => {
      const r = v.getBoundingClientRect();
      if (r.width < 200 || r.height < 120) return false;
      if (urlGatedSite) return true; // URL already confirms a watch page
      return r.width >= minMainWidth && r.height >= 170;
    });
    if (videos.length === 0) return null;
    return videos.reduce((best, v) => {
      const area = (el: HTMLVideoElement) => {
        const r = el.getBoundingClientRect();
        return r.width * r.height;
      };
      return area(v) > area(best) ? v : best;
    });
  }

  // Track the main video's rect continuously (resize / scroll / fullscreen /
  // layout changes), so the floating buttons stay pinned to the video.
  let videoLayoutStarted = false;
  function startVideoLayoutSync(): void {
    if (videoLayoutStarted) return;
    videoLayoutStarted = true;
    let frame = 0;
    let observed: HTMLVideoElement | null = null;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => measure())
        : null;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Frozen during SPA navigation: don't chase the video's rect while the
        // frame goes black / repositions, so the overlay/buttons can't jump.
        if (navigating) return;
        const video = findMainVideo();
        if (video && video !== observed) {
          if (observed) resizeObserver?.unobserve(observed);
          resizeObserver?.observe(video);
          observed = video;
        }
        const rect = video?.getBoundingClientRect();
        const hasVideo = !!rect && rect.width > 0;
        uiStore.set({
          videoDetected: hasVideo,
          videoRect: hasVideo
            ? { left: rect!.left, top: rect!.top, width: rect!.width, height: rect!.height }
            : null,
        });
        // Close a lingering subtitle panel when the main video is gone
        // (e.g. SPA navigation away from a watch page on any site).
        if (!hasVideo && uiStore.get().subtitleVisible) {
          subtitleController.detach();
          uiStore.set({ subtitleVisible: false, transcript: [], transcriptVisible: false });
          resetAutoSubtitle();
        }
      });
    };
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    document.addEventListener('fullscreenchange', measure);
    // YouTube resizes the player (theater/mini) without firing resize; poll.
    setInterval(measure, 1000);
    measure();
  }

  // ── Docked transcript column (YouTube) ──────────────────────────────────────
  // The transcript list docks exactly onto YouTube's recommendation column: we
  // measure #secondary's rect, place the (opaque) panel over it, and hide the
  // recommendation content underneath. The video lives in #primary to the left
  // and is never covered; as the window narrows, YouTube's own flex shrinks
  // #primary while #secondary stays a fixed-width right column, so the panel
  // tracks it automatically — no page-margin reflow. A #secondary that has
  // wrapped below the player (narrow / mobile) or is absent (non-YouTube) falls
  // back to the overlay.
  const DOCK_TOP_MIN = 56; // keep the panel below the fixed masthead when scrolled
  let recsStyleEl: HTMLStyleElement | null = null;

  function setRecsHidden(on: boolean): void {
    if (on && !recsStyleEl) {
      recsStyleEl = document.createElement('style');
      recsStyleEl.id = 'lf-transcript-dock-style';
      // Keep #secondary's box (so it still reserves the column) but hide its
      // recommendation content behind the panel.
      recsStyleEl.textContent =
        'html.lf-transcript-docked ytd-watch-flexy #secondary{visibility:hidden!important}';
      document.documentElement.appendChild(recsStyleEl);
    }
    document.documentElement.classList.toggle('lf-transcript-docked', on);
  }

  function computeDockRect(): { left: number; top: number; width: number } | null {
    const s = uiStore.get();
    if (!(s.subtitleVisible && s.transcriptVisible) || s.isFullscreen) return null;
    const vr = s.videoRect;
    const secondary = document.querySelector('ytd-watch-flexy #secondary');
    if (!vr || !secondary) return null;
    const r = secondary.getBoundingClientRect();
    // Only dock when #secondary is the right-hand column beside the player — not
    // wrapped below it on a narrow / mobile layout (then fall back to overlay).
    const sideBySide = r.width >= 200 && r.left >= vr.left + vr.width - 40 && r.top <= vr.top + 40;
    if (!sideBySide) return null;
    return {
      left: Math.round(r.left),
      // Align the panel top with the player's top edge (not #secondary's, which
      // can sit a few px lower); clamp below the fixed masthead when scrolled.
      top: Math.round(Math.max(vr.top, DOCK_TOP_MIN)),
      width: Math.round(r.width),
    };
  }

  // Idempotent; runs on every UI-state change (subscribed below) — including the
  // videoRect updates measure() pushes on resize/scroll/poll — so the panel keeps
  // tracking #secondary. Converges without looping (no-op when the rect is same).
  function syncDock(): void {
    const rect = computeDockRect();
    const cur = uiStore.get().dockRect;
    const same =
      (!rect && !cur) ||
      (!!rect &&
        !!cur &&
        rect.left === cur.left &&
        rect.top === cur.top &&
        rect.width === cur.width);
    if (!same) uiStore.set({ dockRect: rect });
    setRecsHidden(rect != null);
  }

  uiStore.subscribe(syncDock);
  // Never leave the recommendation column hidden if the page is frozen/unloaded.
  window.addEventListener('pagehide', () => setRecsHidden(false));

  // Set when an embedded player frame (e.g. YouTube in Khan Academy) reports a
  // video. The player and its two lines live in the child; the top frame only
  // offers the toggle and forwards the command.
  let hasEmbeddedVideoFrame = false;

  // Forward the subtitle command to embedded player frames so their two-line
  // runtime toggles in lock-step. Only the command crosses the boundary.
  function broadcastSubtitleCommand(command: SubtitleFrameCommand) {
    for (const frame of document.querySelectorAll('iframe')) {
      frame.contentWindow?.postMessage(makeFrameCommand(command), '*');
    }
  }

  // A child frame (possibly relayed up through nesting) hosts a player. Expose
  // the subtitle affordance and, if subtitles are already open, tell it to open.
  window.addEventListener('message', (event) => {
    if (!isFrameMessage(event.data)) return;
    if (event.data.type === 'subtitle-frame-ready') {
      hasEmbeddedVideoFrame = true;
      if (!uiStore.get().videoDetected) uiStore.set({ videoDetected: true });
      if (uiStore.get().subtitleVisible) broadcastSubtitleCommand('open');
    }
  });

  // Rebind the open subtitle panel to the current video after an SPA video
  // change. attach() detaches the old session first; retry a few times because
  // the new video's caption track may not be ready immediately after navigation.
  async function reattachSubtitle(attempt = 0) {
    if (!uiStore.get().subtitleVisible || !isVideoPage()) return;
    const state = await subtitleController.attach(location.href);
    if ((state.status === 'no-subtitles' || state.status === 'no-video') && attempt < 5) {
      setTimeout(() => void reattachSubtitle(attempt + 1), 1200);
    }
  }

  async function toggleSubtitlePanel() {
    const closing = uiStore.get().subtitleVisible;
    broadcastSubtitleCommand(closing ? 'close' : 'open');

    // No local video but an embedded frame has one: it renders the two lines
    // itself, so don't attach / show a top-frame panel — just track the state.
    if (!findMainVideo() && hasEmbeddedVideoFrame) {
      uiStore.set({ subtitleVisible: !closing, transcript: [], transcriptVisible: false });
      return;
    }

    if (closing) {
      subtitleController.detach();
      uiStore.set({
        subtitleVisible: false,
        transcript: [],
        transcriptVisible: false,
      });
      return;
    }
    uiStore.set({ subtitleVisible: true });
    const state = await subtitleController.attach(location.href);
    if (state.status === 'ready' && !videoWatchedRecorded) {
      videoWatchedRecorded = true;
      void sendRequest('stats.record', {
        kind: 'video-watched',
        url: location.href,
        title: document.title,
      }).catch(() => {});
    }
  }

  // Everything the callback chain needs is now initialized — safe to start.
  detectVideo();

  // Hide the floating widget during fullscreen video playback.
  document.addEventListener('fullscreenchange', () => {
    uiStore.set({ isFullscreen: !!document.fullscreenElement });
  });

  /* ---------- word & sentence cards ---------- */

  /** Fire and forget: recording must never get in the way of a lookup. */
  function recordLookup(lookup: KoilingoLookup) {
    void sendRequest('koilingo.record', lookup).catch(() => {});
  }

  async function openWordCard(
    word: string,
    context: string | undefined,
    x: number,
    y: number,
    anchor?: AnchorRect,
  ) {
    const aiOn = isAssistantConfigured(settings) && !isChineseLookup(word);
    uiStore.set({
      wordCard: { x, y, anchor, word, context, loading: true, saved: false },
      sentenceCard: null,
      toolbar: null,
    });
    try {
      const entry = await sendRequest('dictionary.lookup', { word, context });
      // A character-by-character breakdown is not a translation of the word.
      if (!entry.characterBreakdown) recordLookup({ text: word, translation: dictionaryGloss(entry), context });
      // Show the base entry (word, IPA, translated definitions) immediately;
      // the AI enrichment (CEFR + collocations) streams in without blocking.
      uiStore.set((prev) =>
        prev.wordCard?.word === word && prev.wordCard.context === context
          ? { wordCard: { ...prev.wordCard, entry, loading: false, enrichLoading: aiOn } }
          : {},
      );
      if (aiOn) {
        sendRequest('dictionary.enrich', { word })
          .then((enrichment) =>
            uiStore.set((prev) =>
              prev.wordCard?.word === word && prev.wordCard.context === context && prev.wordCard.entry
                ? {
                    wordCard: {
                      ...prev.wordCard,
                      entry: {
                        ...prev.wordCard.entry,
                        cefr: enrichment.cefr ?? prev.wordCard.entry.cefr,
                        collocations: enrichment.collocations ?? prev.wordCard.entry.collocations,
                      },
                      enrichLoading: false,
                    },
                  }
                : {},
            ),
          )
          .catch(() =>
            uiStore.set((prev) =>
              prev.wordCard?.word === word && prev.wordCard.context === context
                ? { wordCard: { ...prev.wordCard, enrichLoading: false } }
                : {},
            ),
          );
      }
    } catch (err) {
      uiStore.set((prev) =>
        prev.wordCard?.word === word && prev.wordCard.context === context
          ? {
              wordCard: {
                ...prev.wordCard,
                loading: false,
                error: err instanceof Error ? err.message : '查询失败',
              },
            }
          : {},
      );
    }
  }

  async function openSentenceCard(text: string, x: number, y: number, anchor?: AnchorRect, lookupChinese = true) {
    if (lookupChinese && isChineseLookup(text)) {
      const selection = window.getSelection();
      const context = selection?.anchorNode ? sentenceAround(selection.anchorNode, text) : undefined;
      return openWordCard(text.trim(), context, x, y, anchor);
    }
    uiStore.set({
      sentenceCard: { x, y, anchor, text, loading: true, saved: false },
      wordCard: null,
      toolbar: null,
    });
    try {
      const { translations } = await sendRequest('translation.translate', {
        texts: [text],
        from: settings.sourceLanguage,
        to: settings.targetLanguage,
      });
      recordLookup({ text, translation: translations[0] ?? '', to: settings.targetLanguage });
      uiStore.set((prev) =>
        prev.sentenceCard?.text === text
          ? {
              sentenceCard: {
                ...prev.sentenceCard,
                translation: translations[0],
                loading: false,
              },
            }
          : {},
      );
    } catch (err) {
      uiStore.set((prev) =>
        prev.sentenceCard?.text === text
          ? {
              sentenceCard: {
                ...prev.sentenceCard,
                loading: false,
                error: err instanceof Error ? err.message : '翻译失败',
              },
            }
          : {},
      );
    }
  }

  function currentSelectionInfo():
    | { text: string; x: number; y: number; anchor: AnchorRect }
    | null {
    const selection = window.getSelection();
    const text = selection?.toString().replace(/\s+/g, ' ').trim() ?? '';
    if (!text || !selection || selection.rangeCount === 0) return null;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return {
      text,
      x: rect.left,
      y: rect.bottom,
      anchor: { top: rect.top, bottom: rect.bottom, left: rect.left },
    };
  }

  /* ---------- UI actions ---------- */

  const actions: UIActions = {
    togglePage,
    toolbarTranslate() {
      const t = uiStore.get().toolbar;
      if (t) void openSentenceCard(t.text, t.x, t.y, t.anchor, false);
    },
    toolbarLookup() {
      const t = uiStore.get().toolbar;
      if (t) {
        const selection = window.getSelection();
        const context = selection?.anchorNode ? sentenceAround(selection.anchorNode, t.text) : undefined;
        void openWordCard(t.text.trim(), context, t.x, t.y, t.anchor);
      }
    },
    toolbarSpeak() {
      const t = uiStore.get().toolbar;
      if (t) speak(t.text, wordSpeechLanguage(t.text));
      uiStore.set({toolbar: null});
    },
    toolbarCopy() {
      const t = uiStore.get().toolbar;
      if (t) void copyText(t.text).then(() => showToast('已复制'), () => showToast('复制失败'));
      uiStore.set({toolbar: null});
    },
    toolbarClose() { uiStore.set({toolbar: null}); },
    toolbarExplain() {
      const t = uiStore.get().toolbar;
      if (!t) return;
      if (isChineseLookup(t.text)) {
        const selection = window.getSelection();
        const context = selection?.anchorNode ? sentenceAround(selection.anchorNode, t.text) : undefined;
        void openWordCard(t.text, context, t.x, t.y, t.anchor).then(() => actions.wordAI('explain'));
      } else {
        void openSentenceCard(t.text, t.x, t.y, t.anchor, false).then(() => actions.sentenceAI('grammar'));
      }
    },
    toolbarSave() {
      const t = uiStore.get().toolbar;
      if (!t) return;
      void (async () => {
        try {
          const { translations } = await sendRequest('translation.translate', {
            texts: [t.text],
            from: settings.sourceLanguage,
            to: settings.targetLanguage,
          });
          await sendRequest('sentences.add', {
            text: t.text,
            translation: translations[0] ?? '',
            sourceUrl: location.href,
            sourceTitle: document.title,
            tags: [],
          });
          uiStore.set({ toolbar: null });
          showToast('已加入句子本');
        } catch {
          showToast('保存失败');
        }
      })();
    },
    closeWordCard: () => uiStore.set({ wordCard: null }),
    saveWord() {
      const card = uiStore.get().wordCard;
      if (!card) return;
      const sense = card.entry?.senses[0];
      void sendRequest('vocabulary.add', {
        word: card.word,
        translation: dictionaryGloss(card.entry),
        ipa: card.entry?.pinyin ?? card.entry?.ipa,
        partOfSpeech: sense?.partOfSpeech,
        example: card.entry?.examples?.[0] ?? sense?.example ?? card.context,
        cefr: card.entry?.cefr,
        sourceUrl: location.href,
        sourceTitle: document.title,
        reviewStatus: 'new',
        tags: [],
      })
        .then(() => {
          uiStore.set((prev) => (prev.wordCard ? { wordCard: { ...prev.wordCard, saved: true } } : {}));
          showToast('已加入生词本');
        })
        .catch(() => showToast('保存失败'));
    },
    playWord() {
      const card = uiStore.get().wordCard;
      if (!card) return;
      if (card.entry?.audioUrl) {
        speechGeneration++;
        void sendRequest('speech.stop', null).catch(() => {});
        void new Audio(card.entry.audioUrl).play().catch(() => speak(wordSpeechText(card.word, card.context), wordSpeechLanguage(card.word)));
      } else {
        speak(wordSpeechText(card.word, card.context), wordSpeechLanguage(card.word));
      }
    },
    wordAI(kind) {
      const card = uiStore.get().wordCard;
      if (!card) return;
      const messages =
        kind === 'explain'
          ? explainWordPrompt(card.word, card.context)
          : generateExamplesPrompt(card.word);
      uiStore.set({ wordCard: { ...card, aiLoading: true, aiText: undefined } });
      sendRequest('ai.complete', { messages, cacheKey: `word-${kind}|${card.word}` })
        .then(({ text }) =>
          uiStore.set((prev) =>
            prev.wordCard ? { wordCard: { ...prev.wordCard, aiLoading: false, aiText: text } } : {},
          ),
        )
        .catch((err: Error) =>
          uiStore.set((prev) =>
            prev.wordCard
              ? { wordCard: { ...prev.wordCard, aiLoading: false, aiText: `AI 调用失败：${err.message}` } }
              : {},
          ),
        );
    },
    closeSentenceCard: () => uiStore.set({ sentenceCard: null }),
    sentenceAI(kind) {
      const card = uiStore.get().sentenceCard;
      if (!card) return;
      const [messages, label] = {
        grammar: [explainGrammarPrompt(card.text), '语法'] as const,
        difficult: [explainDifficultWordsPrompt(card.text), '难词'] as const,
        easier: [rewritePrompt(card.text, 'easier'), '简化'] as const,
        advanced: [rewritePrompt(card.text, 'advanced'), '进阶'] as const,
      }[kind];
      uiStore.set({ sentenceCard: { ...card, aiLoading: true, aiLabel: label, aiText: undefined } });
      sendRequest('ai.complete', { messages, cacheKey: `sent-${kind}|${card.text.slice(0, 200)}` })
        .then(({ text }) =>
          uiStore.set((prev) =>
            prev.sentenceCard
              ? { sentenceCard: { ...prev.sentenceCard, aiLoading: false, aiText: text } }
              : {},
          ),
        )
        .catch((err: Error) =>
          uiStore.set((prev) =>
            prev.sentenceCard
              ? {
                  sentenceCard: {
                    ...prev.sentenceCard,
                    aiLoading: false,
                    aiText: `AI 调用失败：${err.message}`,
                  },
                }
              : {},
          ),
        );
    },
    saveSentence() {
      const card = uiStore.get().sentenceCard;
      if (!card) return;
      void sendRequest('sentences.add', {
        text: card.text,
        translation: card.translation ?? '',
        grammar: card.aiLabel === '语法' ? card.aiText : undefined,
        sourceUrl: location.href,
        sourceTitle: document.title,
        tags: [],
      })
        .then(() => {
          uiStore.set((prev) =>
            prev.sentenceCard ? { sentenceCard: { ...prev.sentenceCard, saved: true } } : {},
          );
          showToast('已加入句子本');
        })
        .catch(() => showToast('保存失败'));
    },
    exportSentence() {
      const card = uiStore.get().sentenceCard;
      if (!card) return;
      const payload = `${card.text}\n${card.translation ?? ''}\n— ${document.title} (${location.href})`;
      void copyText(payload).then(
        () => showToast('已复制'),
        () => showToast('复制失败'),
      );
    },
    toggleSubtitlePanel: () => void toggleSubtitlePanel(),
    subtitlePrev: () => subtitleController.prev(),
    subtitleToggleLoop: () => subtitleController.toggleLoop(),
    subtitleNext: () => subtitleController.next(),
    subtitleAB: () => subtitleController.toggleABLoop(),
    subtitleSpeed: (rate) => subtitleController.setSpeed(rate),
    subtitleSelectTrack: (id) => subtitleController.selectTrack(id),
    subtitleBookmark() {
      const current = subtitleController.currentWithTranslation();
      if (!current) {
        showToast('当前没有字幕句');
        return;
      }
      void sendRequest('sentences.add', {
        text: current.segment.text,
        translation: current.translation,
        notes: `视频时间点 ${formatTime(current.segment.start)}`,
        sourceUrl: location.href,
        sourceTitle: document.title,
        tags: ['subtitle'],
      })
        .then(() => showToast('已收藏字幕句'))
        .catch(() => showToast('保存失败'));
    },
    subtitleToggleAutoPause() {
      const on = !(uiStore.get().subtitleState?.autoPause ?? false);
      subtitleController.setAutoPause(on);
      showToast(
        on
          ? 'Study Mode on — pauses after every sentence. Press Space or ▶ to continue.'
          : 'Study Mode off',
      );
    },
    subtitleToggleTranscript() {
      uiStore.set((prev) => ({ transcriptVisible: !prev.transcriptVisible }));
    },
    subtitleSeekTo(index) {
      subtitleController.seekToSegment(index);
    },
    subtitleExplain() {
      const current = subtitleController.currentWithTranslation();
      if (!current) {
        showToast('当前没有字幕句');
        return;
      }
      void openSentenceCard(
        current.segment.text,
        window.innerWidth / 2 - 190,
        window.innerHeight * 0.2,
      ).then(() => actions.sentenceAI('grammar'));
    },
    openSidePanel: () => void sendRequest('sidepanel.open', null).catch(() => {}),
    openSubtitleStyle: () => void sendRequest('options.open', { hash: 'subtitle' }).catch(() => {}),
    closePlayerMenu: () => uiStore.set({ playerMenu: null }),
    togglePlayerMenu: (anchor) => {
      const open = uiStore.get().playerMenu !== null;
      uiStore.set({ playerMenu: open ? null : { x: anchor.left, y: anchor.top } });
    },
    openSettings: () => void sendRequest('options.open', {}).catch(() => {}),
    quickTranslate: () => {
      uiStore.set({ quickTranslateOpen: !uiStore.get().quickTranslateOpen, playerMenu: null });
    },
    closeQuickTranslate: () => uiStore.set({ quickTranslateOpen: false }),
    recordLookup,
    lookupPronunciation: async (word) => {
      const entry = await sendRequest('dictionary.lookup', { word });
      if (entry.pronunciations?.length) return entry.pronunciations;
      return entry.ipa || entry.audioUrl
        ? [{ accent: 'other', ipa: entry.ipa, audioUrl: entry.audioUrl }]
        : [];
    },
    playPronunciation,
    translateText: async (text, from, to) => {
      const res = await sendRequest('translation.translate', { texts: [text], from, to });
      return res.translations[0] ?? '';
    },
    // 双语翻译: original on top, translation below (fast machine translation).
    immersiveTranslate: () => translatePageAs('bilingual'),
    // 翻译成中文（替换原文），like Chrome's built-in page translate.
    translateReplace: () => translatePageAs('translation-only'),
    // AI 精译: LLM with context + glossary + title optimization (premium, slower).
    aiQualityTranslate: () => translatePageAs('bilingual', 'ai'),
    saveFabPos: (pos) => {
      uiStore.set({ fabPos: pos });
      void sendRequest('settings.set', { patch: { fabPos: pos } }).catch(() => {});
    },
  };

  function translationLabel(s: UserSettings): string {
    const names: Record<string, string> = {
      google: 'Google 翻译',
      deepl: 'DeepL',
      openai: 'OpenAI',anthropic:'Claude',
      azure: 'Azure',
    };
    if (s.translationProvider.startsWith('custom:')) {
      const id = s.translationProvider.slice('custom:'.length);
      const ep = s.customEndpoints.find((e) => e.id === id);
      return ep?.name?.trim() || ep?.model?.trim() || '自定义端点';
    }
    if (s.translationProvider === 'custom') {
      return s.providers.custom?.model?.trim() || '自定义端点';
    }
    return names[s.translationProvider] ?? s.translationProvider;
  }

  createRoot(mount).render(createElement(App, { actions }));
  uiStore.set({
    aiAvailable: isAssistantConfigured(settings),
    subtitleStyle: settings.subtitleStyle,
    translationLabel: translationLabel(settings),
    fabPos: settings.fabPos,
  });

  /* ---------- selection & word events ---------- */

  // A double-click also fires mouseup; this suppresses the toolbar that mouseup
  // would otherwise raise, so a double-clicked word opens only the dictionary card.
  let suppressToolbarUntil = 0;

  document.addEventListener('mouseup', (e) => {
    if (isOwnEvent(e) || !settings.selectionEnabled) return;
    // Defer so the selection is final (click clears, dblclick sets).
    setTimeout(() => {
      if (Date.now() < suppressToolbarUntil) return; // part of a double-click
      const info = currentSelectionInfo();
      // The toolbar is for a hand-selected phrase/sentence. A single word is
      // handled by double-click → dictionary card, so it never raises the
      // toolbar (avoids the stacked-UI clutter).
      if (info && info.text.length <= 1200 && /[a-zA-Z\p{Script=Han}]/u.test(info.text)) {
        uiStore.set({ toolbar: { x: info.x, y: info.y, text: info.text, anchor: info.anchor }, wordCard: null, sentenceCard: null });
      } else {
        uiStore.set({ toolbar: null });
      }
    }, 10);
  });

  document.addEventListener('mousedown', (e) => {
    if (isOwnEvent(e)) return;
    uiStore.set({ toolbar: null });
  });

  document.addEventListener('dblclick', (e) => {
    if (isOwnEvent(e)) return;
    // Opt-in only: a plain double/triple-click is how people select text to
    // copy, so the dictionary card opens on ⌥/Alt + double-click.
    if (!e.altKey) return;
    const selection = window.getSelection();
    const word = selection?.toString().trim() ?? '';
    if (!/^[A-Za-z][A-Za-z'-]{1,40}$/.test(word)) return;
    // Suppress the toolbar this double-click's mouseup would otherwise show, and
    // clear any toolbar already up, so only the dictionary card remains.
    suppressToolbarUntil = Date.now() + 400;
    uiStore.set({ toolbar: null });
    const context = selection?.anchorNode
      ? sentenceAround(selection.anchorNode, word)
      : undefined;
    // Anchor the card to the selected word's rect so it can flip above/below.
    let x = e.clientX;
    let y = e.clientY;
    let anchor: AnchorRect | undefined;
    if (selection && selection.rangeCount > 0) {
      const r = selection.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) {
        x = r.left;
        y = r.bottom + 6;
        anchor = { top: r.top, bottom: r.bottom, left: r.left };
      }
    }
    void openWordCard(word, context, x, y, anchor);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      uiStore.set({ wordCard: null, sentenceCard: null, toolbar: null });
    }
  });

  /* ---------- messages from the extension ---------- */

  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const envelope = message as TabEnvelope;
    if (!envelope || envelope.kind !== 'lf-tab-request') return undefined;
    const respond = (data: unknown) => sendResponse({ ok: true, data } satisfies Response<unknown>);

    switch (envelope.type) {
      case 'content.toggleTranslation':
        togglePage();
        respond({ active: translator.active });
        return undefined;
      case 'content.setDisplayMode':
        translator.setMode((envelope.payload as { mode: DisplayMode }).mode);
        if (!translator.active) togglePage();
        respond(null);
        return undefined;
      case 'content.translateSelection': {
        const info = currentSelectionInfo();
        if (info) void openSentenceCard(info.text, info.x, info.y, info.anchor);
        else showToast('请先选中要翻译的文本');
        respond(null);
        return undefined;
      }
      case 'content.getPageContext':
        respond({
          url: location.href,
          title: document.title,
          text: extractPageText(),
          selection: window.getSelection()?.toString() || undefined,
        });
        return undefined;
      case 'content.openQuickTranslate':
        actions.quickTranslate();
        respond(null);
        return undefined;
      case 'content.toggleSubtitle':
        void toggleSubtitlePanel();
        respond(null);
        return undefined;
    }
  });

  function resetPageContext(): void {
    pageGeneration++;
    repairBudget=new QualityRepairBudget(settings.qualityRepair.maxPerPage,recordRepair);
    entityMemory = new EntityMemory();
    pageGlossary = {};
    pageDomain = undefined;
    classifiedDomain = undefined;
    errorToastShown = false;
  }
  function pageSettingsFingerprint(value: UserSettings): string {
    return JSON.stringify([value.sourceLanguage,value.targetLanguage,value.pageTranslationProvider,value.translationProvider,value.pageTranslationMode,value.providers,value.customEndpoints,value.translationStyle,value.fontScale,value.rateLimits,value.siteRules,value.userGlossary,value.hoverTranslation,value.qualityRepair,value.repairModel]);
  }
  let pageUrl = location.href;
  function onPageNavigation(): void {
    if (pageUrl === location.href) return;
    pageUrl = location.href;
    const active = translator.active;
    stopHover();
    if (active) translator.stop();
    resetPageContext();
    if (active) translator.start();
    configureHover();
  }
  const navigation = (window as unknown as {navigation?: EventTarget}).navigation;
  navigation?.addEventListener('navigatesuccess', onPageNavigation);
  window.addEventListener('popstate', onPageNavigation);
  window.addEventListener('hashchange', onPageNavigation);

  /* ---------- settings live-reload ---------- */

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['lf-settings']) return;
    void sendRequest('settings.get', null).then((next) => {
      const previousFingerprint = pageSettingsFingerprint(settings);
      const wasActive = translator.active;
      const changed = previousFingerprint !== pageSettingsFingerprint(next);
      if (changed && wasActive) translator.stop();
      settings = next;
      if (changed) {
        resetPageContext();
        pageMode = next.pageTranslationMode;
        translator.configure({targetLanguage:next.targetLanguage, quality:pageMode === 'ai', style:next.translationStyle, fontScale:next.fontScale, mode:next.displayMode,rules:rulesFor(next,location.hostname)});
        if (wasActive) translator.start();
      }
      uiStore.set({
        aiAvailable: isAssistantConfigured(next),
        subtitleStyle: next.subtitleStyle,
        translationLabel: translationLabel(next),
      });
      translator.setMode(next.displayMode);
      configureHover();
    });
  });

  configureHover();

  /* ---------- reading statistics (local only) ---------- */

  const TICK_MS = 30_000;
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    const videoPlaying = [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended);
    void sendRequest('stats.record', {
      kind: videoPlaying ? 'video-time' : 'reading-time',
      ms: TICK_MS,
      url: location.href,
      title: document.title,
    }).catch(() => {});
  }, TICK_MS);

  let articleRecorded = false;
  const startedAt = Date.now();
  document.addEventListener(
    'scroll',
    () => {
      if (articleRecorded || Date.now() - startedAt < 30_000) return;
      const scrolled = window.scrollY + window.innerHeight;
      if (scrolled >= document.documentElement.scrollHeight * 0.9) {
        articleRecorded = true;
        void sendRequest('stats.record', {
          kind: 'article-finished',
          url: location.href,
          title: document.title,
        }).catch(() => {});
      }
    },
    { passive: true },
  );

  /* ---------- auto-translate rules ---------- */

  if (shouldAutoTranslate(location.hostname, settings)) {
    togglePage();
  }
}

/**
 * Runs in a child frame that hosts an embedded player. It shows only the
 * two FluentFlow lines, listens for commands from the parent, and reports
 * status back. No subtitle text, credentials, or provider settings cross the
 * frame boundary — the child fetches its own settings and translates locally.
 */
async function startChildSubtitleRuntime() {
  const settings: UserSettings | null = await sendRequest('settings.get', null).catch(() => null);
  if (!settings) return;

  const isYouTube = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/.test(location.hostname);
  if (isYouTube) initTimedTextCapture();

  const runtime = createSubtitleRuntime({
    translate: async (texts) =>
      (
        await sendRequest('translation.translate', {
          texts,
          from: settings.sourceLanguage,
          to: settings.targetLanguage,
        })
      ).translations,
    onState: (status, mode) => {
      window.parent?.postMessage(
        mode
          ? { source: 'linguaflow', type: 'subtitle-frame-state', status, mode }
          : { source: 'linguaflow', type: 'subtitle-frame-state', status },
        '*',
      );
    },
  });

  // Announce readiness to the parent once this frame actually hosts a player.
  let announced = false;
  const announce = () => {
    if (announced) return;
    const videos = [...document.querySelectorAll('video')].map((v) => {
      const r = v.getBoundingClientRect();
      return { width: r.width, height: r.height };
    });
    if (shouldStartSubtitleFrame(window.top === window, videos)) {
      announced = true;
      window.parent?.postMessage({ source: 'linguaflow', type: 'subtitle-frame-ready' }, '*');
    }
  };
  announce();
  const poll = setInterval(announce, 1500);
  setTimeout(() => clearInterval(poll), 30_000);

  const relayDown = (msg: unknown) => {
    for (const frame of document.querySelectorAll('iframe')) {
      frame.contentWindow?.postMessage(msg, '*');
    }
  };

  window.addEventListener('message', (event) => {
    if (!isFrameMessage(event.data)) return;
    const msg = event.data;
    // Commands flow down from the parent; relay to nested frames, and act only
    // in the frame that actually hosts the player.
    if (msg.type === 'subtitle-command' && event.source === window.parent) {
      relayDown(msg);
      if (!runtime.detect()) return;
      if (msg.command === 'open') void runtime.open();
      else if (msg.command === 'close') runtime.close();
      else void runtime.toggle();
      return;
    }
    // A descendant announced readiness; relay it up toward the top frame.
    if (msg.type === 'subtitle-frame-ready' && event.source !== window.parent) {
      window.parent?.postMessage(msg, '*');
    }
  });

  window.addEventListener('pagehide', () => runtime.destroy());
}

// macOS ships many "novelty" voices (Jester, Bells, Zarvox, Bad News, …) and one
// of them can be the system default. SpeechSynthesis with no explicit voice then
// reads words in that silly voice. Prefer a natural English voice and never fall
// through to the system default.
const NOVELTY_VOICE =
  /albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|flo|grandma|grandpa|reed|rocko|sandy|shelley|eddy|junior|kathy|ralph|fred/i;

function pickEnglishVoice(
  voices: SpeechSynthesisVoice[],
  lang: SpeechLang = 'en-US',
): SpeechSynthesisVoice | undefined {
  const en = voices.filter((v) => /^en(-|$)/i.test(v.lang) && !NOVELTY_VOICE.test(v.name));
  if (en.length === 0) return voices.find((v) => /^en(-|$)/i.test(v.lang));
  const named = (re: RegExp) => en.find((v) => re.test(v.name));
  const sameLang = (v: SpeechSynthesisVoice) => v.lang.replace('_', '-').toLowerCase() === lang.toLowerCase();
  const preferred =
    lang === 'en-GB'
      ? named(/Google UK English/i) || named(/^Daniel/i) || named(/^(Kate|Serena|Arthur|Oliver)/i)
      : lang === 'en-AU'
        ? named(/^(Karen|Lee|Catherine)/i)
        : named(/Google US English/i) || named(/^Samantha/i) || named(/^Alex$/i);
  return (
    preferred ||
    en.find((v) => sameLang(v) && v.default) ||
    en.find(sameLang) ||
    named(/Google US English/i) ||
    named(/^Samantha/i) ||
    en.find((v) => v.lang === 'en-US') ||
    en[0]
  );
}

type SpeechLang = 'en-US' | 'en-GB' | 'en-AU' | 'zh-CN';

const ACCENT_SPEECH_LANG: Record<PronunciationAccent, SpeechLang> = {
  uk: 'en-GB',
  us: 'en-US',
  au: 'en-AU',
  other: 'en-US',
};

let speechGeneration = 0;
function speak(text: string, lang: SpeechLang = 'en-US') {
  const generation = ++speechGeneration;
  speechSynthesis.cancel();
  pronunciationAudio?.pause();
  void sendRequest('speech.play', {text,lang}).catch(() => {
    if (generation !== speechGeneration) return;
    showToast('微软语音暂不可用，已改用系统声音');
    speakSystem(text,lang);
  });
}

function speakSystem(text: string, lang: SpeechLang = 'en-US') {
  // The browser resolves a default voice from utterance.lang even before
  // getVoices() is populated. Waiting only for voiceschanged can stall forever.
  const voices = speechSynthesis.getVoices();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  const voice = lang === 'zh-CN'
    ? voices.find(v => v.lang === 'zh-CN') ?? voices.find(v => /^zh[-_](CN|Hans)/i.test(v.lang)) ?? voices.find(v => /^zh/i.test(v.lang))
    : pickEnglishVoice(voices, lang);
  if (voice) utterance.voice = voice;
  utterance.rate = 0.95;
  speechSynthesis.cancel(); // drop any queued utterance (e.g. a novelty one)
  speechSynthesis.speak(utterance);
}

let pronunciationAudio: HTMLAudioElement | null = null;

/** Real recording first (dictionary audio); the accent's TTS voice if it's missing or blocked. */
function playPronunciation(text: string, accent: PronunciationAccent, audioUrl?: string) {
  pronunciationAudio?.pause();
  speechSynthesis.cancel();
  speechGeneration++;
  void sendRequest('speech.stop', null).catch(() => {});
  const lang = ACCENT_SPEECH_LANG[accent];
  if (!audioUrl) {
    speak(text, lang);
    return;
  }
  const audio = new Audio(audioUrl);
  pronunciationAudio = audio;
  void audio.play().catch(() => {
    if (pronunciationAudio === audio) speak(text, lang);
  });
}

/** The current YouTube videoId (watch `?v=`, or /shorts//embed/ path), or null. */
function currentVideoId(): string | null {
  const v = new URLSearchParams(location.search).get('v');
  if (v) return v;
  const m = location.pathname.match(/\/(?:shorts|embed)\/([^/?#]+)/);
  return m ? m[1]! : null;
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
