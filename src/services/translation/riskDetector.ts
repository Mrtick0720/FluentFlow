/**
 * Phase 1 of the validation pipeline: deterministic, source-side risk scoring.
 * Pure module — no DOM, no providers, no network, no mutation. The action taken
 * on a high-risk sentence is deliberately NOT decided here (Phase 2 may
 * validate, a later phase may route to a stronger model); this module only
 * measures and explains risk.
 */

export type RiskSignalType =
  | 'temporal_marker'
  | 'temporal_nesting'
  | 'negation_scope'
  | 'contrastive_discourse'
  | 'pronoun_density'
  | 'entity_density'
  | 'sentence_length'
  | 'clause_depth';

export type RiskLevel = 'none' | 'low' | 'medium' | 'high';

export type RiskSkipReason =
  | 'short_fragment'
  | 'title'
  | 'non_english'
  | 'code'
  | 'glossary_dominated'
  | 'no_signal';

export interface RiskSignal {
  type: RiskSignalType;
  weight: number;
  matches?: string[];
}

export interface TranslationRiskAssessment {
  score: number;
  level: RiskLevel;
  signals: RiskSignal[];
  skipped?: { reason: RiskSkipReason };
}

export interface RiskAssessmentInput {
  text: string;
  /** Previous source sentence, when the caller has it (discourse pairing). */
  before?: string;
  after?: string;
  isTitle?: boolean;
  /** BCP-47-ish code; 'en'/'auto'/undefined are treated as assessable. */
  sourceLanguage?: string;
  /** Known entity sources present in the text (from the existing glossary
   * machinery) — used for density and glossary-domination, never re-derived. */
  entities?: string[];
}

/** Every weight, cap, and threshold in one place. */
export const RISK_CONFIG = {
  skip: {
    /** Fragments below this are labels/headings — not worth validating. */
    minChars: 30,
    /** Entity characters above this share of the text = a name list. */
    glossaryDominatedRatio: 0.6,
    /** CJK share above this = not an English source sentence. */
    cjkRatio: 0.3,
  },
  weights: {
    temporalMarker: 2,
    temporalNesting: 3, // bonus when ≥2 temporal markers (attachment ambiguity)
    scopePhrase: 2, // "not only", "rather than", "instead of", both…and
    scopeWord: 1, // bare not/never/only/… outside a claimed phrase
    contrastivePaired: 2, // pairing anchor found (inline or in `before`)
    contrastiveUnpaired: 1, // reference word without a visible anchor
    pronounExtra: 1, // per pronoun beyond the first
    entityExtra: 1, // per entity beyond the second
    lengthStep: 1, // per `wordsPerStep` beyond `freeWords`
    clauseComma: 1, // per comma/semicolon beyond the second
  },
  caps: { pronoun: 3, entity: 2, length: 3, clause: 2 },
  length: { freeWords: 20, wordsPerStep: 15 },
  /** score ≥ medium ⇒ would be validated in Phase 2. */
  levels: { low: 1, medium: 5, high: 7 },
  validateThreshold: 5,
} as const;

const TEMPORAL_MARKERS = /\b(after|before|until|while|since|unless|despite|although)\b/gi;

// Multiword scope phrases are claimed BEFORE single scope words so "not only"
// is never additionally counted as a bare "not".
const SCOPE_PHRASES = /\b(not only|rather than|instead of|no longer|not just)\b/gi;
const SCOPE_WORDS = /\b(not|never|only|neither|nor|without)\b|n't\b/gi;
// Discontinuous pairs: the opener plus its partner later in the sentence.
const DISCONTINUOUS_PAIRS: Array<{ open: RegExp; close: RegExp; label: string }> = [
  { open: /\bboth\b/i, close: /\band\b/i, label: 'both…and' },
  { open: /\bneither\b/i, close: /\bnor\b/i, label: 'neither…nor' },
];

const FORMER_LATTER = /\bthe (former|latter)\b/gi;
// Sentence-initial Others/The rest — a reference whose antecedent lives in the
// previous sentence ("Some teams… / Others…").
const OTHERS_OPENER = /^(?:["'“‘(]*\s*)(others|the rest)\b/i;
const SOME_ANCHOR = /\bsome\b/i;
const SOME_OTHERS_INLINE = /\bsome\b[\s\S]*\bothers\b/i;
// Sentence-initial This/That + likely-noun (excluding copulas/auxiliaries so
// "This is…" doesn't fire). Approximation, documented.
const THIS_THAT_NP =
  /^(?:["'“‘(]*\s*)(this|that)\s+(?!is\b|was\b|are\b|were\b|has\b|had\b|will\b|would\b|can\b|could\b|may\b|might\b|means\b|comes\b|makes\b)[a-z]+/i;

const PRONOUNS = /\b(he|she|they|it|him|her|them|his|their|its|hers|theirs)\b/gi;

const CODE_LIKE = /[{}[\]]|=>|<\/?[a-z][^>]*>|\b(function|const|var|let)\b\s|;\s*[a-z_$]+\s*\(/i;

const CJK_RE = /[⺀-鿿豈-﫿＀-￯　-〿]/g;

interface Span {
  start: number;
  end: number;
}

/** Claim spans so overlapping regexes can't double-count the same marker. */
function makeClaims() {
  const claimed: Span[] = [];
  return (start: number, end: number): boolean => {
    for (const s of claimed) {
      if (start < s.end && end > s.start) return false;
    }
    claimed.push({ start, end });
    return true;
  };
}

function collect(text: string, re: RegExp, claim: (s: number, e: number) => boolean): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    const s = m.index!;
    const e = s + m[0]!.length;
    if (claim(s, e)) out.push(m[0]!.toLowerCase());
  }
  return out;
}

export function assessTranslationRisk(input: RiskAssessmentInput): TranslationRiskAssessment {
  const cfg = RISK_CONFIG;
  const text = input.text.trim();
  const none = (reason: RiskSkipReason): TranslationRiskAssessment => ({
    score: 0,
    level: 'none',
    signals: [],
    skipped: { reason },
  });

  if (input.isTitle) return none('title');
  if (text.length < cfg.skip.minChars) return none('short_fragment');
  if (CODE_LIKE.test(text)) return none('code');
  const lang = input.sourceLanguage;
  if (lang && lang !== 'en' && lang !== 'auto' && !lang.startsWith('en-')) return none('non_english');
  const cjkChars = text.match(CJK_RE)?.length ?? 0;
  if (cjkChars / text.length > cfg.skip.cjkRatio) return none('non_english');
  if (input.entities && input.entities.length > 0) {
    const entityChars = input.entities.reduce((n, e) => n + e.length, 0);
    if (entityChars / text.length > cfg.skip.glossaryDominatedRatio) return none('glossary_dominated');
  }

  const claim = makeClaims();
  const signals: RiskSignal[] = [];

  // Evaluation (and output) order is fixed for deterministic diagnostics.
  // 1. Scope PHRASES claim their spans first (so "not only" ≠ bare "not")…
  const scopePhrases = collect(text, SCOPE_PHRASES, claim);
  for (const { open, close, label } of DISCONTINUOUS_PAIRS) {
    const o = open.exec(text);
    if (!o) continue;
    const c = close.exec(text.slice(o.index + o[0].length));
    if (!c) continue;
    if (claim(o.index, o.index + o[0].length)) scopePhrases.push(label);
  }
  // 2. …then temporal markers…
  const temporal = collect(text, TEMPORAL_MARKERS, claim);
  if (temporal.length > 0) {
    signals.push({
      type: 'temporal_marker',
      weight: temporal.length * cfg.weights.temporalMarker,
      matches: temporal,
    });
    if (temporal.length >= 2) {
      signals.push({ type: 'temporal_nesting', weight: cfg.weights.temporalNesting });
    }
  }
  // 3. …then bare scope/negation words in the remaining unclaimed text.
  const scopeWords = collect(text, SCOPE_WORDS, claim);
  const scopeWeight =
    scopePhrases.length * cfg.weights.scopePhrase + scopeWords.length * cfg.weights.scopeWord;
  if (scopeWeight > 0) {
    signals.push({
      type: 'negation_scope',
      weight: scopeWeight,
      matches: [...scopePhrases, ...scopeWords],
    });
  }

  // 4. Contrastive discourse references.
  const contrastive: Array<{ label: string; paired: boolean }> = [];
  for (const m of text.matchAll(FORMER_LATTER)) contrastive.push({ label: m[0]!.toLowerCase(), paired: true });
  const others = OTHERS_OPENER.exec(text);
  if (others) {
    contrastive.push({
      label: others[1]!.toLowerCase(),
      paired: !!input.before && SOME_ANCHOR.test(input.before),
    });
  } else if (SOME_OTHERS_INLINE.test(text)) {
    contrastive.push({ label: 'some…others', paired: true });
  }
  const thisThat = THIS_THAT_NP.exec(text);
  if (thisThat) contrastive.push({ label: thisThat[0]!.trim().toLowerCase(), paired: !!input.before });
  if (contrastive.length > 0) {
    signals.push({
      type: 'contrastive_discourse',
      weight: contrastive.reduce(
        (n, c) => n + (c.paired ? cfg.weights.contrastivePaired : cfg.weights.contrastiveUnpaired),
        0,
      ),
      matches: contrastive.map((c) => c.label),
    });
  }

  // 5. Pronoun density.
  const pronouns = [...text.matchAll(PRONOUNS)].map((m) => m[0]!.toLowerCase());
  if (pronouns.length > 1) {
    signals.push({
      type: 'pronoun_density',
      weight: Math.min((pronouns.length - 1) * cfg.weights.pronounExtra, cfg.caps.pronoun),
      matches: pronouns,
    });
  }

  // 6. Entity density (entities supplied by the existing glossary machinery).
  const entityCount = input.entities?.length ?? 0;
  if (entityCount > 2) {
    signals.push({
      type: 'entity_density',
      weight: Math.min((entityCount - 2) * cfg.weights.entityExtra, cfg.caps.entity),
    });
  }

  // 7. Length.
  const words = text.split(/\s+/).length;
  const lengthSteps = Math.floor(Math.max(0, words - cfg.length.freeWords) / cfg.length.wordsPerStep);
  if (lengthSteps > 0) {
    signals.push({
      type: 'sentence_length',
      weight: Math.min(lengthSteps * cfg.weights.lengthStep, cfg.caps.length),
    });
  }

  // 8. Clause depth proxy.
  const separators = (text.match(/[,;]/g) ?? []).length;
  if (separators > 2) {
    signals.push({
      type: 'clause_depth',
      weight: Math.min((separators - 2) * cfg.weights.clauseComma, cfg.caps.clause),
    });
  }

  if (signals.length === 0) return none('no_signal');

  const score = signals.reduce((n, s) => n + s.weight, 0);
  const level: RiskLevel =
    score >= cfg.levels.high ? 'high' : score >= cfg.levels.medium ? 'medium' : 'low';
  return { score, level, signals };
}
