import type { QualitySegment } from './quality';

/**
 * Sentence-aware translation units (Layer 1 of the faithfulness architecture).
 *
 * A DOM block is split into sentences BEFORE translation so each sentence is
 * its own item in the existing batch request — small units keep the model's
 * attention on one parse at a time (the popup-vs-page experiment showed the
 * same model resolves modifier attachment correctly on short units and
 * incorrectly on whole paragraphs). Order is preserved and the block is
 * recomposed from the per-sentence translations afterwards.
 *
 * Splitting is deliberately conservative: under-splitting only makes a unit
 * longer (the pre-0.6.0 behavior); over-splitting can break meaning. Anything
 * ambiguous is merged back together.
 */

/** Blocks shorter than this are never split (headings, captions, UI labels). */
const MIN_SPLIT_CHARS = 120;
/** Upper bound on units per block so a pathological block can't explode a batch. */
const MAX_UNITS_PER_BLOCK = 24;

/** Sentence-terminal punctuation, optionally followed by closing quotes/brackets. */
const TERMINAL_RE = /[.!?…。！？]["'”’)\]]*$/;

// A trailing period that is (probably) an abbreviation, not a sentence end:
// honorifics/common Latin abbreviations, or any single capital initial
// ("U.S." ends in "S.", "Dr." matches directly).
const ABBREV_RE =
  /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|Inc|Ltd|Co|No|Fig|approx|e\.g|i\.e)|\b[A-Z])\.$/;

function segmentWithIntl(text: string): string[] | null {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return null;
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  return [...segmenter.segment(text)].map((s) => s.segment);
}

/** Conservative fallback: break after terminal punctuation + whitespace. The
 * merge pass below repairs abbreviation false positives. */
function segmentWithRegex(text: string): string[] {
  return text.split(/(?<=[.!?…。！？]["'”’)\]]*)\s+/);
}

/** Re-merge boundaries that are unsafe regardless of the segmentation engine:
 * previous piece lacks terminal punctuation, ends in an abbreviation, or the
 * next piece doesn't start like a new sentence. */
function mergeUnsafeBoundaries(pieces: string[]): string[] {
  const out: string[] = [];
  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) continue;
    const prev = out[out.length - 1];
    const unsafe =
      prev !== undefined &&
      (!TERMINAL_RE.test(prev) || ABBREV_RE.test(prev) || /^[a-z0-9]/.test(piece));
    if (unsafe) out[out.length - 1] = `${prev} ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Split one block's (whitespace-normalized) text into sentence units.
 * Returns the block unchanged when splitting is unnecessary or risky. */
export function splitSentences(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  if (t.length < MIN_SPLIT_CHARS) return [t];
  const units = mergeUnsafeBoundaries(segmentWithIntl(t) ?? segmentWithRegex(t));
  if (units.length <= 1) return [t];
  if (units.length > MAX_UNITS_PER_BLOCK) {
    return [...units.slice(0, MAX_UNITS_PER_BLOCK - 1), units.slice(MAX_UNITS_PER_BLOCK - 1).join(' ')];
  }
  return units;
}

const isCjk = (ch: string) => /[⺀-鿿豈-﫿＀-￯　-〿]/.test(ch);

/** Join per-sentence translations back into one block: no separator at CJK
 * boundaries, a single space at Latin boundaries (untranslated passthroughs,
 * mixed-language content). */
export function joinTranslations(parts: string[]): string {
  let out = '';
  for (const part of parts) {
    const p = part.trim();
    if (!p) continue;
    if (!out) {
      out = p;
      continue;
    }
    out += isCjk(out[out.length - 1]!) || isCjk(p[0]!) ? p : ` ${p}`;
  }
  return out;
}

/**
 * Expand per-block segments into per-sentence segments. In quality mode each
 * sentence carries its neighbours as reference-only context (the quality
 * prompt already forbids translating/outputting before/after); the block's
 * own neighbours frame the first/last sentence. Titles are never split.
 */
export function expandSegments(
  segments: QualitySegment[],
  quality: boolean,
): { units: QualitySegment[]; counts: number[] } {
  const units: QualitySegment[] = [];
  const counts: number[] = [];
  for (const seg of segments) {
    if(seg.format==='inline'){units.push({...seg});counts.push(1);continue;}
    const sentences = seg.isTitle ? [seg.text.trim()].filter(Boolean) : splitSentences(seg.text);
    counts.push(sentences.length);
    if (!quality) {
      for (const s of sentences) units.push({ text: s });
      continue;
    }
    sentences.forEach((s, i) => {
      units.push({
        text: s,
        before: i > 0 ? sentences[i - 1] : seg.before,
        after: i < sentences.length - 1 ? sentences[i + 1] : seg.after,
        isTitle: seg.isTitle,
      });
    });
  }
  return { units, counts };
}

/** Reassemble per-sentence translations into per-block strings, in source
 * order. A block with any failed (empty) sentence yields '' so the page never
 * renders a paragraph with a silent gap in its meaning. */
export function recomposeBlocks(translations: string[], counts: number[]): string[] {
  const out: string[] = [];
  let i = 0;
  for (const n of counts) {
    const parts = translations.slice(i, i + n);
    i += n;
    out.push(n > 0 && parts.length === n && parts.every((p) => p && p.trim()) ? joinTranslations(parts) : '');
  }
  return out;
}
