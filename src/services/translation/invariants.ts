import type { EntityMap } from './entityMemory';

/**
 * Phase 1 bilingual invariants: deterministic properties a faithful en→zh
 * translation must preserve. Conservative by design — an invariant may miss
 * errors, but a failure should almost always be a real problem. Pure checks:
 * never modify the translation, never call anything.
 *
 * Documented limits (deliberate, not TODOs):
 * - negation: presence check only, no scope validation; extra target-side
 *   negation is always fine.
 * - numbers: values ≤ 99 accept digit or Chinese-numeral form; larger values
 *   and decimals are checked as digit strings only; the word "one" is skipped
 *   entirely (idioms: "no one", "one of"); fractions, ranges ("3–4"), and
 *   spelled ordinals ("twelfth") are out of scope.
 */

export interface InvariantFailure {
  type: 'missing_negation' | 'missing_number' | 'missing_entity';
  sourceEvidence: string[];
  targetEvidence?: string[];
}

export interface InvariantResult {
  passed: boolean;
  failures: InvariantFailure[];
}

// "No. 24" / "no. 5" is a number abbreviation, not negation — masked first.
const NUMBER_ABBREV = /\bno\.\s*\d+/gi;
const EN_NEGATION = /\b(not|never|no|none|nothing|neither|nor|without)\b|n't\b/gi;
const ZH_NEGATIVES = /[不没未无非勿别莫否]/;

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, forty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1000, million: 1_000_000, billion: 1_000_000_000,
};
const NUMBER_WORD_RE = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b`, 'gi');
// Digits with optional thousands separators / decimal / ordinal suffix.
const DIGIT_RE = /\d[\d,]*(?:\.\d+)?(?:st|nd|rd|th)?/g;

const CJK_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 0–99 → Chinese numeral(s); values with common variants return several. */
function cjkNumerals(value: number): string[] {
  if (!Number.isInteger(value) || value < 0 || value > 99) return [];
  if (value < 10) return value === 2 ? ['二', '两'] : [CJK_DIGITS[value]!];
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  const tensPart = tens === 1 ? '十' : `${CJK_DIGITS[tens]}十`;
  return [ones === 0 ? tensPart : `${tensPart}${CJK_DIGITS[ones]}`];
}

function checkNegation(source: string, translation: string): InvariantFailure | null {
  const masked = source.replace(NUMBER_ABBREV, ' ');
  const negations = [...masked.matchAll(EN_NEGATION)].map((m) => m[0]!);
  if (negations.length === 0) return null;
  if (ZH_NEGATIVES.test(translation)) return null;
  return { type: 'missing_negation', sourceEvidence: negations, targetEvidence: [] };
}

function checkNumbers(source: string, translation: string): InvariantFailure | null {
  const targetDigits = translation.replace(/,/g, '');
  const missing: string[] = [];

  for (const m of source.matchAll(DIGIT_RE)) {
    const raw = m[0]!;
    const plain = raw.replace(/,/g, '').replace(/(st|nd|rd|th)$/i, '');
    const value = Number(plain);
    const asCjk = cjkNumerals(value);
    const found =
      targetDigits.includes(plain) || asCjk.some((c) => translation.includes(c));
    if (!found) missing.push(raw);
  }

  for (const m of source.matchAll(NUMBER_WORD_RE)) {
    const raw = m[0]!;
    const value = NUMBER_WORDS[raw.toLowerCase()]!;
    const asCjk = cjkNumerals(value);
    const found =
      targetDigits.includes(String(value)) ||
      asCjk.some((c) => translation.includes(c)) ||
      // "hundred/thousand/…" satisfied by their unit characters (一百/上千/百万).
      (value === 100 && translation.includes('百')) ||
      (value === 1000 && translation.includes('千')) ||
      (value === 1_000_000 && translation.includes('百万')) ||
      (value === 1_000_000_000 && /(十亿|亿)/.test(translation));
    if (!found) missing.push(raw);
  }

  if (missing.length === 0) return null;
  return { type: 'missing_number', sourceEvidence: missing, targetEvidence: [] };
}

/** Reuses the existing entity map — no separate canonicalization. An entity
 * counts as present when the translation carries its canonical rendering OR
 * kept the source form (the keep-English policy). */
function checkEntities(
  source: string,
  translation: string,
  known: EntityMap | undefined,
): InvariantFailure | null {
  if (!known) return null;
  const missing: string[] = [];
  for (const [src, tgt] of Object.entries(known)) {
    if (!src || !tgt || !source.includes(src)) continue;
    if (translation.includes(tgt) || translation.includes(src)) continue;
    missing.push(src);
  }
  if (missing.length === 0) return null;
  return { type: 'missing_entity', sourceEvidence: missing, targetEvidence: [] };
}

export function checkInvariants(
  source: string,
  translation: string,
  known?: EntityMap,
): InvariantResult {
  // Nothing to check against an empty/failed translation.
  if (!source.trim() || !translation.trim()) return { passed: true, failures: [] };
  const failures = [
    checkNegation(source, translation),
    checkNumbers(source, translation),
    checkEntities(source, translation, known),
  ].filter((f): f is InvariantFailure => f !== null);
  return { passed: failures.length === 0, failures };
}
