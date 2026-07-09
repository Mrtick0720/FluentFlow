/**
 * Heuristic proper-noun extraction from English source text. Used to tell the
 * translation model which names to report renderings for — false positives are
 * cheap (the model just echoes them), so the heuristics favour recall while
 * filtering the obvious sentence-starter noise.
 */

// Words that are capitalized for grammatical reasons, not because they name
// something. Lowercased for comparison.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'i', 'we', 'you', 'he',
  'she', 'it', 'they', 'my', 'our', 'your', 'his', 'her', 'its', 'their',
  'and', 'or', 'but', 'so', 'as', 'if', 'when', 'while', 'after', 'before',
  'because', 'although', 'though', 'however', 'meanwhile', 'then', 'now',
  'here', 'there', 'what', 'who', 'why', 'how', 'where', 'which', 'not', 'no',
  'yes', 'in', 'on', 'at', 'by', 'for', 'from', 'with', 'to', 'of', 'is',
  'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'have', 'has',
  'had', 'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must',
  'let', 'also', 'just', 'still', 'even', 'welcome', 'today', 'tomorrow',
  'yesterday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday',
]);

// A capitalized word, optionally chained with more capitalized words (allowing
// name particles like "of" / "de" in the middle: "Bank of America").
const NAME_RE = /[A-Z][A-Za-z0-9'’.&-]*(?:\s+(?:of|de|da|van|von|for)\s+[A-Z][A-Za-z0-9'’.&-]*|\s+[A-Z][A-Za-z0-9'’.&-]*)*/g;

const isStopword = (w: string) => STOPWORDS.has(w.toLowerCase().replace(/[^a-z]/gi, '').toLowerCase());

/** True when the match begins a sentence (start of text or after .!?:;). */
function atSentenceStart(text: string, index: number): boolean {
  for (let i = index - 1; i >= 0; i--) {
    const ch = text[i]!;
    if (/\s|["'“”‘’(]/.test(ch)) continue;
    return /[.!?:;\n]/.test(ch);
  }
  return true;
}

/**
 * Extract likely proper nouns from a batch of source texts, most frequent
 * first. Single capitalized words only count when they appear mid-sentence or
 * repeat; multi-word capitalized runs always count.
 */
export function extractEntityCandidates(texts: string[], max = 24): string[] {
  interface Seen {
    count: number;
    midSentence: boolean;
    multiWord: boolean;
    display: string;
  }
  const seen = new Map<string, Seen>();

  for (const text of texts) {
    for (const m of text.matchAll(NAME_RE)) {
      let candidate = m[0]!;
      let index = m.index!;
      // Strip a leading grammatical capital ("The Raptors won" → "Raptors").
      const words = candidate.split(/\s+/);
      while (words.length > 1 && isStopword(words[0]!)) {
        index += words[0]!.length + 1;
        words.shift();
      }
      candidate = words.join(' ').replace(/[.,;:!?]+$/, '');
      if (!candidate || !/^[A-Z]/.test(candidate)) continue;
      if (words.length === 1 && (isStopword(candidate) || candidate.length < 2)) continue;

      const key = candidate.toLowerCase();
      const entry = seen.get(key) ?? { count: 0, midSentence: false, multiWord: false, display: candidate };
      entry.count++;
      entry.multiWord ||= words.length > 1;
      entry.midSentence ||= !atSentenceStart(text, index);
      seen.set(key, entry);
    }
  }

  return [...seen.values()]
    .filter((e) => e.multiWord || e.midSentence || e.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, max)
    .map((e) => e.display);
}
