import type { EntityMap } from './entityMemory';

/**
 * Built-in canonical renderings for high-value entities, keyed by domain.
 * These outrank the page's first-rendering-wins memory: a model's first (wrong)
 * output must never lock in over the standard sports-media rendering.
 */
export interface BuiltinEntity {
  target: string;
  /** Wrong renderings seen in the wild that normalize to the target. */
  variants?: string[];
}

const NBA_ENTITIES: Record<string, BuiltinEntity> = {
  'Kawhi Leonard': {
    target: '科怀·伦纳德',
    variants: ['卡怀·伦纳德', '卡瓦伊·伦纳德', '考瓦伊·伦纳德', '科怀-伦纳德'],
  },
  'LeBron James': { target: '勒布朗·詹姆斯' },
  'Stephen Curry': { target: '斯蒂芬·库里' },
  'Kevin Durant': { target: '凯文·杜兰特' },
  'Nikola Jokic': { target: '尼古拉·约基奇' },
  'Luka Doncic': { target: '卢卡·东契奇' },
  'Giannis Antetokounmpo': { target: '扬尼斯·阿德托昆博' },
  'Toronto Raptors': { target: '多伦多猛龙' },
  Raptors: { target: '猛龙' },
  'Los Angeles Clippers': { target: '洛杉矶快船' },
  Clippers: { target: '快船' },
  'Los Angeles Lakers': { target: '洛杉矶湖人' },
  Lakers: { target: '湖人' },
  'Golden State Warriors': { target: '金州勇士' },
  Warriors: { target: '勇士' },
  NBA: { target: 'NBA' },
};

// NBA names on a general sports page (espn.com classifies as 'sports') still
// need the canonical renderings; they only ever match when NBA is discussed.
export function builtinEntities(domain?: string): Record<string, BuiltinEntity> {
  return domain === 'sports.nba' || domain === 'sports' ? NBA_ENTITIES : {};
}

/** source → canonical target, for merging over the page entity map. */
export function builtinEntityMap(domain?: string): EntityMap {
  const out: EntityMap = {};
  for (const [source, e] of Object.entries(builtinEntities(domain))) out[source] = e.target;
  return out;
}

/** source → known wrong renderings, for post-processing normalization. */
export function builtinVariants(domain?: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [source, e] of Object.entries(builtinEntities(domain))) {
    if (e.variants?.length) out[source] = e.variants;
  }
  return out;
}

/** The AI 精译 glossary shape, for seeding a quality translation run. */
export function builtinGlossary(
  domain?: string,
): Record<string, { translation: string; domain?: string }> {
  const out: Record<string, { translation: string; domain?: string }> = {};
  for (const [source, e] of Object.entries(builtinEntities(domain))) {
    out[source] = { translation: e.target, domain };
  }
  return out;
}
