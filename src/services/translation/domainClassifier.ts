/**
 * Deterministic page-domain classification: hostname rules first, then keyword
 * scoring over page metadata + a visible-text sample. No LLM call — this runs
 * on every page before translation starts, so it must be free.
 */

export type PageDomain =
  | 'sports'
  | 'sports.nba'
  | 'technology'
  | 'programming'
  | 'finance'
  | 'medicine'
  | 'ai_research'
  | 'general';

export interface DomainSignals {
  hostname: string;
  title?: string;
  /** meta description / keywords content */
  metadata?: string;
  /** first ~2k chars of visible page text */
  textSample?: string;
}

const HOST_RULES: Array<{ pattern: RegExp; domain: PageDomain }> = [
  { pattern: /(^|\.)nba\.com$/i, domain: 'sports.nba' },
  { pattern: /(^|\.)(espn|skysports|bleacherreport|cbssports|si|theathletic)\.com$/i, domain: 'sports' },
  { pattern: /(^|\.)(github|gitlab|stackoverflow|npmjs)\.(com|org)$/i, domain: 'programming' },
  { pattern: /(^|\.)(arxiv\.org|openreview\.net|huggingface\.co|paperswithcode\.com)$/i, domain: 'ai_research' },
  { pattern: /(^|\.)(techcrunch|theverge|wired|engadget|arstechnica)\.com$/i, domain: 'technology' },
  { pattern: /(^|\.)(bloomberg|cnbc|marketwatch|investopedia|ft|wsj)\.com$/i, domain: 'finance' },
  { pattern: /(^|\.)(webmd\.com|mayoclinic\.org|nih\.gov|medscape\.com|who\.int)$/i, domain: 'medicine' },
];

// Scored against lowercased title+metadata+text. Multi-word phrases are matched
// as substrings; single words at word boundaries (so "ai" doesn't hit "said").
const KEYWORDS: Array<{ domain: PageDomain; terms: string[] }> = [
  {
    domain: 'sports.nba',
    terms: ['nba', 'playoffs', 'all-star', 'raptors', 'lakers', 'clippers', 'celtics', 'warriors', 'lebron', 'dunk', 'triple-double'],
  },
  {
    domain: 'sports',
    terms: ['league', 'match', 'tournament', 'championship', 'coach', 'roster', 'season opener', 'trade deadline', 'football', 'soccer', 'tennis'],
  },
  {
    domain: 'ai_research',
    terms: ['machine learning', 'neural network', 'llm', 'transformer', 'benchmark', 'fine-tuning', 'reinforcement learning', 'alignment', 'inference'],
  },
  {
    domain: 'programming',
    terms: ['api', 'compiler', 'typescript', 'javascript', 'python', 'debugging', 'open source', 'repository', 'framework', 'runtime'],
  },
  {
    domain: 'finance',
    terms: ['stock', 'earnings', 'revenue', 'ipo', 'interest rate', 'inflation', 'portfolio', 'nasdaq', 'bond', 'hedge fund'],
  },
  {
    domain: 'medicine',
    terms: ['patient', 'clinical', 'diagnosis', 'symptom', 'vaccine', 'therapy', 'fda', 'disease', 'treatment', 'trial'],
  },
  {
    domain: 'technology',
    terms: ['startup', 'smartphone', 'chip', 'silicon valley', 'gadget', 'app store', 'hardware', 'software update', 'cloud'],
  },
];

const cache = new Map<string, PageDomain>();

export function classifyDomain(signals: DomainSignals): PageDomain {
  const hostname = signals.hostname.toLowerCase();
  const cached = cache.get(hostname);
  if (cached) return cached;

  const domain = classify(signals, hostname);
  cache.set(hostname, domain);
  return domain;
}

function classify(signals: DomainSignals, hostname: string): PageDomain {
  for (const rule of HOST_RULES) {
    if (rule.pattern.test(hostname)) return rule.domain;
  }

  const haystack = [signals.title, signals.metadata, signals.textSample]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (!haystack) return 'general';

  let best: PageDomain = 'general';
  let bestScore = 0;
  for (const { domain, terms } of KEYWORDS) {
    let score = 0;
    for (const term of terms) {
      if (term.includes(' ') || term.includes('-')) {
        if (haystack.includes(term)) score++;
      } else if (new RegExp(`\\b${term}\\b`).test(haystack)) {
        score++;
      }
    }
    if (score > bestScore) {
      best = domain;
      bestScore = score;
    }
  }
  // One stray keyword is noise; require two independent hits to leave 'general'.
  return bestScore >= 2 ? best : 'general';
}

export function __clearDomainCacheForTests(): void {
  cache.clear();
}
