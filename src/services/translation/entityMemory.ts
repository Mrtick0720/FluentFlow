/**
 * Page-level entity memory: the first rendering chosen for a proper noun wins
 * for the rest of the page, so "Kawhi Leonard" can't be 科怀·伦纳德 in one
 * batch and 莱昂纳德 in the next. One instance lives per page in the content
 * script and is threaded through every translation request as context.
 */

export type EntityType =
  | 'person'
  | 'team'
  | 'company'
  | 'product'
  | 'framework'
  | 'location'
  | 'organization'
  | 'unknown';

export interface EntityRecord {
  source: string;
  target: string;
  type?: EntityType;
  domain?: string;
  confidence?: number;
}

/** source → chosen target rendering, the shape sent to / reported by the model. */
export type EntityMap = Record<string, string>;

/** Per-request translation context (optional everywhere — absent = old behavior). */
export interface TranslationContext {
  domain?: string;
  entities?: EntityMap;
}

export class EntityMemory {
  private records = new Map<string, EntityRecord>(); // key: lowercased source
  private counts = new Map<string, number>();

  /** First write wins; re-recording the same target raises confidence. */
  record(source: string, target: string, meta?: { type?: EntityType; domain?: string; confidence?: number }): void {
    const src = source.trim();
    const tgt = target.trim();
    if (!src || !tgt) return;
    const key = src.toLowerCase();
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const existing = this.records.get(key);
    if (existing) {
      if (existing.target === tgt) {
        existing.confidence = Math.min(1, (existing.confidence ?? 0.5) + 0.1);
      }
      return;
    }
    this.records.set(key, {
      source: src,
      target: tgt,
      type: meta?.type ?? 'unknown',
      domain: meta?.domain,
      confidence: meta?.confidence ?? 0.5,
    });
  }

  recordAll(entities: EntityMap | undefined, meta?: { domain?: string }): void {
    if (!entities) return;
    for (const [source, target] of Object.entries(entities)) {
      if (typeof target === 'string') this.record(source, target, meta);
    }
  }

  get(source: string): EntityRecord | undefined {
    return this.records.get(source.trim().toLowerCase());
  }

  get size(): number {
    return this.records.size;
  }

  /** Most-seen entities first, capped so the prompt doesn't bloat. */
  snapshot(limit = 40): EntityMap {
    const entries = [...this.records.entries()]
      .sort((a, b) => (this.counts.get(b[0]) ?? 0) - (this.counts.get(a[0]) ?? 0))
      .slice(0, limit);
    const out: EntityMap = {};
    for (const [, rec] of entries) out[rec.source] = rec.target;
    return out;
  }

  /** Bridge to the AI 精译 glossary shape so both pipelines share renderings. */
  toGlossary(): Record<string, { translation: string; domain?: string }> {
    const out: Record<string, { translation: string; domain?: string }> = {};
    for (const rec of this.records.values()) {
      out[rec.source] = { translation: rec.target, domain: rec.domain };
    }
    return out;
  }
}

/**
 * Detect a model that echoed the source untranslated (or with only the known
 * entity renderings swapped in). Such an output must never be entity-stamped
 * or cached: stamping renderings into an untranslated sentence produces
 * corrupted half-translations like "科怀·伦纳德 trade to 猛龙 put on hold".
 * Scoped to texts that contain a known entity and have meaningful sentence
 * content beyond the names — a line that IS just a name (score lines, "Kawhi
 * Leonard") legitimately survives translation looking like the source.
 */
export function isUntranslatedEcho(
  source: string,
  output: string,
  known: EntityMap | undefined,
): boolean {
  const src = source.trim();
  const out = output.trim();
  if (!src || !out) return false;
  const names = Object.keys(known ?? {}).filter((n) => src.includes(n));
  if (names.length === 0) return false;
  if (out !== src) {
    const stamped = applyEntityConsistency([src], [src], known)[0]!.trim();
    if (out !== stamped) return false;
  }
  let residue = src;
  for (const name of names) residue = residue.split(name).join(' ');
  return (residue.match(/[A-Za-z]/g)?.length ?? 0) >= 8;
}

/** Latin-boundary-aware, CJK-particle-aware exact replacement. Skips matches
 * glued to a name particle (·/-) or embedded in a longer Latin word, so a
 * partial rendering is never replaced inside a longer full name. */
function replaceExact(text: string, from: string, to: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const hit = text.indexOf(from, i);
    if (hit === -1) {
      out += text.slice(i);
      break;
    }
    const prev = hit > 0 ? text[hit - 1]! : '';
    const next = hit + from.length < text.length ? text[hit + from.length]! : '';
    const latinFrom = /[A-Za-z]$/.test(from) || /^[A-Za-z]/.test(from);
    const glued =
      prev === '·' || prev === '-' || next === '·' ||
      (latinFrom && (/[A-Za-z]/.test(prev) || /[A-Za-z]/.test(next)));
    out += text.slice(i, hit) + (glued ? from : to);
    i = hit + from.length;
  }
  return out;
}

/**
 * Conservative post-processing: for every source text containing a known
 * entity, make the corresponding output use the stored rendering.
 * Three safe moves only:
 *  1. the model itself reported which rendering it used and it differs from
 *     the stored one → replace that exact reported string;
 *  2. a known wrong variant of this entity appears → normalize it;
 *  3. the output kept the source verbatim → replace source with stored target.
 * Every move is gated on the FULL source name appearing in the source text
 * (a bare "Leonard" never triggers anything) and anything else is left
 * alone — blind fuzzy replacement corrupts text.
 */
export function applyEntityConsistency(
  sources: string[],
  outputs: string[],
  known: EntityMap | undefined,
  reported?: EntityMap,
  variants?: Record<string, string[]>,
): string[] {
  if (!known) return outputs;
  const entries = Object.entries(known).filter(([src, tgt]) => src && tgt && src !== tgt);
  if (entries.length === 0) return outputs;

  return outputs.map((output, i) => {
    const source = sources[i];
    if (!source || !output) return output;
    let result = output;
    for (const [src, tgt] of entries) {
      if (!source.includes(src)) continue;
      const alt = reported?.[src];
      if (alt && alt !== tgt && alt !== src) {
        result = replaceExact(result, alt, tgt);
      }
      for (const variant of variants?.[src] ?? []) {
        if (variant !== tgt) result = replaceExact(result, variant, tgt);
      }
      if (!result.includes(tgt) && result.includes(src)) {
        result = replaceExact(result, src, tgt);
      }
    }
    return result;
  });
}
