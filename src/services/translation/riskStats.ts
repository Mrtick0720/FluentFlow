import type { InvariantResult } from './invariants';
import type { RiskLevel, RiskSignalType, RiskSkipReason, TranslationRiskAssessment } from './riskDetector';
import { RISK_CONFIG } from './riskDetector';

/**
 * Local observation and bounded repair outcomes: in-memory counters only, reset with the
 * service-worker lifetime. Stores counts exclusively — never source text,
 * translations, or match strings. No network, no persistence, no identifiers.
 */

export interface RiskStatsSummary {
  validation:Record<'attempted'|'improved'|'failed'|'skipped',number>;
  assessed: number;
  skipped: Partial<Record<RiskSkipReason, number>>;
  byLevel: Partial<Record<RiskLevel, number>>;
  signals: Partial<Record<RiskSignalType, number>>;
  invariantFailures: Partial<Record<'missing_negation' | 'missing_number' | 'missing_entity', number>>;
  /** Sentences a Phase-2 validator would inspect (score ≥ threshold OR invariant failure). */
  wouldValidate: number;
  validateThreshold: number;
}

class RiskStats {
  private validation={attempted:0,improved:0,failed:0,skipped:0};
  recordValidation(outcome:keyof typeof this.validation):void {if(Object.hasOwn(this.validation,outcome))this.validation[outcome]++;}
  private assessed = 0;
  private skipped = new Map<RiskSkipReason, number>();
  private byLevel = new Map<RiskLevel, number>();
  private signals = new Map<RiskSignalType, number>();
  private invariantFailures = new Map<string, number>();
  private wouldValidate = 0;

  private bump<K>(map: Map<K, number>, key: K): void {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  recordAssessment(a: TranslationRiskAssessment): void {
    this.assessed++;
    if (a.skipped) this.bump(this.skipped, a.skipped.reason);
    this.bump(this.byLevel, a.level);
    for (const s of a.signals) this.bump(this.signals, s.type);
  }

  recordInvariants(r: InvariantResult): void {
    for (const f of r.failures) this.bump(this.invariantFailures, f.type);
  }

  /** Call once per sentence when both the assessment and invariants are known. */
  recordWouldValidate(a: TranslationRiskAssessment, r?: InvariantResult): void {
    if (a.score >= RISK_CONFIG.validateThreshold || (r && !r.passed)) this.wouldValidate++;
  }

  summary(): RiskStatsSummary {
    return {
      validation:{...this.validation},
      assessed: this.assessed,
      skipped: Object.fromEntries(this.skipped) as RiskStatsSummary['skipped'],
      byLevel: Object.fromEntries(this.byLevel) as RiskStatsSummary['byLevel'],
      signals: Object.fromEntries(this.signals) as RiskStatsSummary['signals'],
      invariantFailures: Object.fromEntries(this.invariantFailures) as RiskStatsSummary['invariantFailures'],
      wouldValidate: this.wouldValidate,
      validateThreshold: RISK_CONFIG.validateThreshold,
    };
  }

  reset(): void {
    this.validation={attempted:0,improved:0,failed:0,skipped:0};
    this.assessed = 0;
    this.wouldValidate = 0;
    this.skipped.clear();
    this.byLevel.clear();
    this.signals.clear();
    this.invariantFailures.clear();
  }
}

export const riskStats = new RiskStats();
