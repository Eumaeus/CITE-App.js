// SPDX-License-Identifier: GPL-3.0-only
/**
 * Search comparison folds characters that keyboards and files often encode
 * differently. The stored text, the displayed result, and the CEX data stay
 * as they are. Only the comparison string is folded.
 *
 * Acute accents: every Greek letter that has both a tonos form and an oxia
 * form, and the same letter written as a base plus combining acute, compare
 * equal. Grave, varia, circumflex, perispomeni, breathings, iota subscript,
 * and case stay distinct.
 *
 * Apostrophes: U+0027 APOSTROPHE and U+2019 RIGHT SINGLE QUOTATION MARK
 * compare equal.
 */

/** Oxia and combining-acute spellings, mapped to the matching tonos letter. */
const ACUTE_TO_TONOS = new Map([
  ['\u1F71', '\u03AC'], ['\u03B1\u0301', '\u03AC'], // alpha
  ['\u1F73', '\u03AD'], ['\u03B5\u0301', '\u03AD'], // epsilon
  ['\u1F75', '\u03AE'], ['\u03B7\u0301', '\u03AE'], // eta
  ['\u1F77', '\u03AF'], ['\u03B9\u0301', '\u03AF'], // iota
  ['\u1F79', '\u03CC'], ['\u03BF\u0301', '\u03CC'], // omicron
  ['\u1F7B', '\u03CD'], ['\u03C5\u0301', '\u03CD'], // upsilon
  ['\u1F7D', '\u03CE'], ['\u03C9\u0301', '\u03CE'], // omega
  ['\u1FBB', '\u0386'], ['\u0391\u0301', '\u0386'], // Alpha
  ['\u1FC9', '\u0388'], ['\u0395\u0301', '\u0388'], // Epsilon
  ['\u1FCB', '\u0389'], ['\u0397\u0301', '\u0389'], // Eta
  ['\u1FDB', '\u038A'], ['\u0399\u0301', '\u038A'], // Iota
  ['\u1FF9', '\u038C'], ['\u039F\u0301', '\u038C'], // Omicron
  ['\u1FEB', '\u038E'], ['\u03A5\u0301', '\u038E'], // Upsilon
  ['\u1FFB', '\u038F'], ['\u03A9\u0301', '\u038F'], // Omega
  ['\u1FD3', '\u0390'], ['\u03CA\u0301', '\u0390'], ['\u03B9\u0308\u0301', '\u0390'], // iota dialytika
  ['\u1FE3', '\u03B0'], ['\u03CB\u0301', '\u03B0'], ['\u03C5\u0308\u0301', '\u03B0']  // upsilon dialytika
]);

const ACUTE_BASES = new Set([
  '\u03B1', '\u03B5', '\u03B7', '\u03B9', '\u03BF', '\u03C5', '\u03C9',
  '\u0391', '\u0395', '\u0397', '\u0399', '\u039F', '\u03A5', '\u03A9',
  '\u03CA', '\u03CB'
]);

/**
 * Fold one string for comparison and record, for each folded UTF-16 index,
 * the original span that produced it.
 */
export function foldDocument(text) {
  text = String(text ?? '');
  let folded = '';
  const start = [];
  const end = [];
  for (let i = 0; i < text.length; ) {
    const here = text[i];
    let consumed = 1;
    let out = here;
    if (here === '\u2019') {
      out = "'";
    } else if (ACUTE_TO_TONOS.has(here)) {
      out = ACUTE_TO_TONOS.get(here);
    } else if (ACUTE_BASES.has(here) && text[i + 1] === '\u0301') {
      out = ACUTE_TO_TONOS.get(here + '\u0301');
      consumed = 2;
    } else if ((here === '\u03B9' || here === '\u03C5') &&
        text[i + 1] === '\u0308' && text[i + 2] === '\u0301') {
      out = ACUTE_TO_TONOS.get(here + '\u0308\u0301');
      consumed = 3;
    }
    for (let k = 0; k < out.length; k++) {
      start.push(i);
      end.push(i + consumed);
    }
    folded += out;
    i += consumed;
  }
  return { folded, start, end, source: text };
}

/** Comparison form of `text`. Original spelling is unchanged. */
export function foldForSearch(text) {
  return foldDocument(text).folded;
}

export function foldedEqual(a, b) {
  return foldForSearch(a) === foldForSearch(b);
}

export function foldedIncludes(text, query) {
  return foldForSearch(text).includes(foldForSearch(query));
}

/** Original [start, end) spans of every folded occurrence of `query`. */
export function foldedPositions(text, query) {
  const positions = [];
  query = String(query ?? '');
  if (!query) return positions;
  const doc = foldDocument(text);
  const needle = foldForSearch(query);
  if (!needle) return positions;
  for (let at = doc.folded.indexOf(needle); at >= 0;
      at = doc.folded.indexOf(needle, at + needle.length)) {
    positions.push([doc.start[at], doc.end[at + needle.length - 1]]);
  }
  return positions;
}

/** First original span matching `query`, or null. */
export function foldedFind(text, query) {
  return foldedPositions(text, query)[0] ?? null;
}
