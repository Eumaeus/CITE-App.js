// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { analyses } from './analysis.js';
import {
  foldForSearch, foldedEqual, foldedFind, foldedIncludes, foldedPositions
} from './search-fold.js';
import { tokenUrns, wordText } from './tokenization.js';

const punctuation = /[!"#$%&*+,\-./:;?@^_`|~··‡—]/g;

export function stripPunctuation(text) {
  return String(text ?? '').replace(punctuation, '');
}

/** Split on literal spaces, discarding trailing empty tokens as Scala does. */
function splitSpaces(text) {
  const parts = String(text ?? '').split(' ');
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

export function tokenize(text, { ignorePunctuation = true } = {}) {
  const source = ignorePunctuation ? stripPunctuation(text) : String(text ?? '');
  return source.split(/\s+/).filter(Boolean);
}

/** The words `tokenize` returns, with their positions in the original text. */
function locateWords(text, { ignorePunctuation = true } = {}) {
  const words = [];
  for (const match of text.matchAll(/\S+/g)) {
    let start = match.index;
    let end = start + match[0].length;
    if (ignorePunctuation) {
      while (start < end && !stripPunctuation(text[start])) start++;
      while (end > start && !stripPunctuation(text[end - 1])) end--;
    }
    if (start < end) {
      const word = text.slice(start, end);
      words.push({ word: ignorePunctuation ? stripPunctuation(word) : word, start, end });
    }
  }
  return words;
}

/** A search result. In a tokenized edition it also cites the matching tokens. */
function passageItem(node, context, locate) {
  const item = { urn: node.urn, context };
  if (node.tokens) item.tokens = tokenUrns(node, locate());
  return item;
}

function stringPositions(text, query) {
  return foldedPositions(text, query);
}

/** Common filtering step for every text search and analysis. */
export function filterNodes(nodes = [], { lib = null, filters = [] } = {}) {
  const list = nodes || [];
  if (!filters || filters.length === 0) return list.slice();
  return list.filter(node => filters.every(filter => filter(node, lib)));
}

function firstChars(s, n) {
  return n >= s.length ? s : s.slice(0, n) + '...';
}

function lastChars(s, n) {
  return n >= s.length ? s : '...' + s.slice(s.length - n);
}

/** Return a literal match surrounded by up to `context` characters on each side. */
export function kwic(text, query, context = 20) {
  text = String(text ?? '');
  query = String(query ?? '');
  if (foldedEqual(query, text)) return text;
  if (query === '') return firstChars(text, context);
  const span = foldedFind(text, query);
  if (!span) return firstChars(text, context);
  const [index, end] = span;
  const matched = text.slice(index, end);
  const before = text.slice(0, index);
  const after = text.slice(end);
  return `${lastChars(before, context)}**${matched}**${firstChars(after, context)}`;
}

function tokenKwic(text, token, context = 30) {
  const padded = ` ${token} `;
  if (foldedIncludes(text, padded)) return kwic(text, padded, context);
  let offset = 0;
  for (const part of text.split(' ')) {
    if (foldedEqual(part, token)) {
      const before = text.slice(0, offset);
      const after = text.slice(offset + part.length);
      if (foldedEqual(text, token)) return text;
      return `${lastChars(before, context)}**${part}**${firstChars(after, context)}`;
    }
    offset += part.length + 1;
  }
  return kwic(text, token, context);
}

export function parseTokenQuery(query) {
  if (Array.isArray(query)) return query.map(String).filter(t => t !== '');
  return String(query ?? '').split(/\s+/).filter(Boolean);
}

export function searchString(nodes, query, { lib = null, filters = [], context = 30 } = {}) {
  query = String(query ?? '');
  const items = [];
  for (const node of filterNodes(nodes, { lib, filters })) {
    const text = String(node.content ?? '');
    if (foldedIncludes(text, query)) {
      items.push(passageItem(node, kwic(text, query, context), () => stringPositions(text, query)));
    }
  }
  return { kind: 'passages', items };
}

/**
 * Check whether all tokens occur within a span of at most `distance` words.
 * Follows the alternating start/end trimming used by ohco2.
 */
export function tokensWithin(text, tokens, distance = 20) {
  const words = splitSpaces(text).map(foldForSearch);
  const foldedTokens = tokens.map(foldForSearch);
  const wanted = new Set(foldedTokens);
  const containsAll = (a, b) => {
    const span = words.slice(a, b).join(' ');
    return foldedTokens.every(t => span.includes(t));
  };

  let start = 0;
  let end = words.length;
  while (start < end && !wanted.has(words[start])) start++;
  while (end > start && !wanted.has(words[end - 1])) end--;
  if (!containsAll(start, end)) return false;
  if (end - start <= distance) return true;

  start = 0;
  end = words.length;
  while (start < end) {
    start++;
    while (start < end && !wanted.has(words[start])) start++;
    if (end - start <= distance) return containsAll(start, end);
    if (end > start) end--;
    while (end > start && !wanted.has(words[end - 1])) end--;
    if (end - start <= distance) return containsAll(start, end);
  }
  return false;
}

export function searchTokens(nodes, query, { lib = null, filters = [], proximity = 20, omitPunctuation = true } = {}) {
  const tokens = parseTokenQuery(query);
  const selected = filterNodes(nodes, { lib, filters });
  if (!tokens.length) throw new Error('No token entered.');
  if (!Number.isInteger(proximity) || proximity < 0) {
    throw new Error('Proximity value must be a non-negative integer.');
  }
  const items = [];
  for (const node of selected) {
    const original = String(node.content ?? '');
    const source = omitPunctuation ? wordText(node) : original;
    const text = omitPunctuation ? stripPunctuation(source) : source;
    if (omitPunctuation && !text.length) continue;
    const words = new Set(splitSpaces(text).map(foldForSearch));
    if (!tokens.every(t => words.has(foldForSearch(t)))) continue;
    if (tokens.length > 1 && !tokensWithin(text, tokens, proximity)) continue;
    items.push(passageItem(node, tokenKwic(text, tokens[0], 30), () =>
      locateWords(source, { ignorePunctuation: omitPunctuation })
        .filter(({ word }) => tokens.some(token => foldedEqual(word, token)))
        .map(({ start, end }) => [start, end])));
  }
  return { kind: 'passages', items };
}

export function nodeNgrams(text, n, { ignorePunctuation = true } = {}) {
  if (!Number.isInteger(n) || n < 1) throw new Error('N-Gram size must be a positive integer.');
  const words = tokenize(text, { ignorePunctuation });
  const result = [];
  for (let i = 0; i + n <= words.length; i++) {
    result.push(words.slice(i, i + n).join(' '));
  }
  return result;
}

/** Count n-grams occurring more than `threshold` times. */
export function ngramHistogram(nodes, {
  n = 1, threshold = 3, filterString = '', ignorePunctuation = true,
  lib = null, filters = []
} = {}) {
  if (!Number.isInteger(n) || n < 1) throw new Error('N-Gram size must be a positive integer.');
  if (!Number.isInteger(threshold)) throw new Error('Minimum Occurrances value must be an integer.');
  filterString = String(filterString ?? '');
  const counts = new Map();
  for (const node of filterNodes(nodes, { lib, filters })) {
    const text = String(node.content ?? '');
    if (filterString && !foldedIncludes(text, filterString)) continue;
    for (const gram of nodeNgrams(ignorePunctuation ? wordText(node) : text, n, { ignorePunctuation })) {
      if (filterString && !foldedIncludes(gram, filterString)) continue;
      const key = foldForSearch(gram);
      let entry = counts.get(key);
      if (!entry) {
        entry = { label: gram, count: 0, urns: [] };
        counts.set(key, entry);
      }
      entry.count++;
      if (entry.urns[entry.urns.length - 1] !== node.urn) entry.urns.push(node.urn);
    }
  }
  const items = [...counts.values()]
    .filter(entry => entry.count > threshold)
    .sort((a, b) => b.count - a.count);
  return { kind: 'groups', items };
}

export function findNgram(nodes, gram, { lib = null, filters = [], ignorePunctuation = true } = {}) {
  gram = String(gram ?? '');
  const n = gram.split(' ').length;
  const items = [];
  for (const node of filterNodes(nodes, { lib, filters })) {
    const text = String(node.content ?? '');
    const readable = ignorePunctuation ? wordText(node) : text;
    if (nodeNgrams(readable, n, { ignorePunctuation }).some(found => foldedEqual(found, gram))) {
      const source = foldedIncludes(text, gram) || !ignorePunctuation ? text : stripPunctuation(readable);
      items.push(passageItem(node, kwic(source, gram, 30), () => {
        const found = locateWords(readable, { ignorePunctuation });
        return found.slice(0, found.length - n + 1).flatMap(({ start }, i) =>
          foldedEqual(found.slice(i, i + n).map(({ word }) => word).join(' '), gram)
            ? [[start, found[i + n - 1].end]] : []);
      }));
    }
  }
  return { kind: 'passages', items };
}

export function isRtl(text) {
  return /[\u0600-\u06FF\u0591-\u05F4]/.test(String(text ?? '').slice(0, 10));
}

export const BUILTIN_ANALYSIS_IDS = Object.freeze({
  string: 'string-search',
  token: 'token-search',
  ngrams: 'ngrams'
});

const builtins = [
  {
    id: BUILTIN_ANALYSIS_IDS.string,
    label: 'String Search',
    options: [{ name: 'query', label: 'String Search:', type: 'text', default: '' }],
    run: ({ units, options = {} }) =>
      searchString(units, options.query ?? '', { context: options.context ?? 30 })
  },
  {
    id: BUILTIN_ANALYSIS_IDS.token,
    label: 'Token Search',
    options: [
      { name: 'query', label: 'Token Search:', type: 'text', default: '' },
      { name: 'proximity', label: 'Proximity:', type: 'number', default: 20 }
    ],
    run: ({ units, options = {} }) =>
      searchTokens(units, options.query ?? '', {
        proximity: options.proximity ?? 20,
        omitPunctuation: options.omitPunctuation ?? true
      })
  },
  {
    id: BUILTIN_ANALYSIS_IDS.ngrams,
    label: 'N-Gram Tools',
    options: [
      {
        name: 'n', label: 'N-Gram', type: 'select', default: 1,
        choices: Array.from({ length: 15 }, (_, i) => i + 1)
      },
      { name: 'threshold', label: 'Occurs >', type: 'number', default: 3 },
      { name: 'filterString', label: 'Filter String', type: 'text', default: '' },
      { name: 'ignorePunctuation', label: 'Ignore Punctuation', type: 'checkbox', default: true }
    ],
    run: ({ units, options = {} }) =>
      ngramHistogram(units, { ...options, n: Number(options.n ?? 1) })
  }
];

for (const analysis of builtins) {
  if (!analyses.analyses.has(analysis.id)) analyses.register(analysis);
}

/** Run any registered analysis after applying the common passage filters. */
export async function runAnalysis(id, { lib = null, nodes = [], ...request } = {}) {
  return analyses.run(id, { lib, nodes, ...request });
}
