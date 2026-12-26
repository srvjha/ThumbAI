/**
 * Where the words on a thumbnail came from. A hook may shorten, reorder or
 * fix the spelling of the user's words, but every word must trace back to
 * the request: an invented "FAST" or "10 BEST" is a claim the user never
 * made. Used by the prompt writer to reject its own draft, and by the evals.
 */

/** Splits into lowercase word tokens, separating letters from digits ("5AM" → 5, am). */
export const tokens = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/(\p{N})(\p{L})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const distance = (a: string, b: string): number => {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = cur;
    }
  }
  return row[b.length];
};

/** Spellings a headline may use for a word the user wrote. */
const ALIASES: Record<string, string[]> = {
  vs: ['versus', 'v'],
  and: ['&'],
  k: ['thousand', '000'],
  m: ['million'],
};

/** Connectives a hook may add without adding an idea ("IRON MAN IN INDIA"). */
const GLUE = new Set([
  'a',
  'an',
  'the',
  'in',
  'on',
  'of',
  'to',
  'for',
  'at',
  'with',
  'and',
  'or',
  'vs',
  'is',
  'my',
  'your',
  'how',
  'why',
  'what',
]);

const stem = (w: string) => w.replace(/(es|s)$/, '');

/** True when a headline word can be traced to a word the user wrote. */
export const fromRequest = (
  word: string,
  requestWords: Set<string>,
): boolean => {
  if (requestWords.has(word) || GLUE.has(word)) return true;
  if (ALIASES[word]?.some((a) => requestWords.has(a))) return true;
  for (const r of requestWords) {
    if (stem(r) === stem(word)) return true;
    // Same word family: "SURVIVING" for "survival".
    const shared = [...word].findIndex((ch, i) => r[i] !== ch);
    const prefix = shared === -1 ? word.length : shared;
    if (prefix >= 5 && prefix >= 0.7 * Math.min(word.length, r.length))
      return true;
    // Abbreviation: "SUBS" for "subscribers", "DEV" for "developers".
    if (stem(word).length >= 3 && r.startsWith(stem(word))) return true;
    // Typo correction: "priniciples" → "PRINCIPLES".
    if (word.length >= 5 && r.length >= 4 && distance(word, r) <= 2)
      return true;
  }
  return false;
};

/** Headline (or tag line) words that appear nowhere in the request. */
export const inventedWords = (text: string, request: string): string[] => {
  // A request in another script may be transliterated ("पनीर" → "PANEER"),
  // which word matching cannot follow; the judge covers those.
  if (!/[a-z]/i.test(request)) return [];
  const words = new Set(tokens(request));
  // A headline may restyle numbers ("10,000" → "10K") and add punctuation.
  if (/\d/.test(request)) words.add('k');
  return tokens(text).filter((w) => !fromRequest(w, words));
};

/** Quote pairs people type around on-image text, straight and curly. */
const QUOTED = [
  /["“”„«]([^"“”„«»]+)["“”»]/,
  // An apostrophe ("the text's", 'DON'T STOP') is not a quote.
  /(?<!\p{L})['‘]([^\n]+?)['’](?![\p{L}\p{N}])/u,
]
  .map((r) => r.source)
  .join('|');

/** Words that, right before a quote, say the quote is drawn on the image. */
const CUE =
  '(?:text|lettering|headline|heading|caption|sub-?title|sub-?heading|tag-?line|write|says|saying|reads|reading|texto|subt[ií]tulo|titular|yazı)';

const DICTATED = new RegExp(
  `(?<![\\p{L}\\p{N}])${CUE}(?: on (?:the|my) (?:thumbnail|image|cover))?\\s*[:=]?\\s*(?:${QUOTED})`,
  'giu',
);

/**
 * Every piece of text the user said goes on the image, in their spelling:
 * 'Text on the thumbnail: "X"', 'write "X"', 'smaller text "X"'. A quoted
 * title is not. It covers the common phrasings only; the prompt writer lists
 * the rest, in any language.
 */
export const explicitTexts = (request: string): string[] => {
  const found = [...request.matchAll(DICTATED)]
    .map((m) => (m[1] ?? m[2]).trim())
    .filter(Boolean);
  return found.filter((t, i) => found.findIndex((o) => sameText(o, t)) === i);
};

/**
 * What the composer's "Text on the thumbnail" field holds (composePrompt
 * writes the line), which is certain to be the headline. Null when the text
 * has quotes of its own, as where it ends is then a guess.
 */
export const fieldText = (request: string): string | null =>
  request.match(/^Text on the thumbnail: "([^"]+)"\s*$/m)?.[1].trim() || null;

/** Words that, right before a quote, say the quote is the video's title. */
const TITLE = new RegExp(
  `(?<![\\p{L}\\p{N}-])(?:title|titled|topic|called|named|t[ií]tulo)\\s*(?:is|es)?\\s*[:=]?\\s*(?:${QUOTED})`,
  'iu',
);

/** Longer titles are shortened to a hook. */
const MAX_TITLE_WORDS = 5;

/** The video's title when the user quoted one short enough to show whole. */
export const shortTitle = (request: string): string | null => {
  const match = request.match(TITLE);
  const title = (match?.[1] ?? match?.[2])?.trim();
  return title && title.split(/\s+/).length <= MAX_TITLE_WORDS ? title : null;
};

const NEGATION =
  /^(?:not|no|never|nobody|nothing|without|cannot|nunca|sin|(?:was|is|are|were|do|does|did|ca|wo|would|should|could|has|have|had|ai)nt)$/;

/**
 * The negation a headline lost, or null: "THE PLAN" for "This wasn't the
 * plan" says the opposite. Looks a few words past each negation, within its
 * own clause, so "no people, robots" leaves "ROBOTS" alone.
 */
export const lostNegation = (
  headline: string,
  request: string,
): string | null => {
  const shown = tokens(headline);
  if (shown.some((w) => NEGATION.test(w))) return null;
  const stems = new Set(shown.filter((w) => !GLUE.has(w)).map(stem));
  for (const clause of request.split(/[^\p{L}\p{N}\s'’-]+|\n/u)) {
    const words = tokens(clause);
    for (const [i, word] of words.entries()) {
      if (!NEGATION.test(word)) continue;
      if (words.slice(i + 1, i + 4).some((w) => stems.has(stem(w)))) {
        return word;
      }
    }
  }
  return null;
};

const PRONOUNS = new Set(['this', 'that', 'it', 'i', 'we', 'you', 'was']);

/** True for leftovers that say nothing alone, such as "THE" or "THIS". */
export const isFragment = (text: string): boolean =>
  tokens(text).every((w) => GLUE.has(w) || PRONOUNS.has(w));

const normalise = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** The same words and punctuation, whatever the letter case. */
export const sameText = (a: string, b: string): boolean =>
  normalise(a) === normalise(b);

/** True when the user wrote this text, word for word, in the request. */
export const isVerbatim = (text: string, request: string): boolean =>
  normalise(text) !== '' && normalise(request).includes(normalise(text));
