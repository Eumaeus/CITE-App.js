// SPDX-License-Identifier: GPL-3.0-only
/**
 * Tokenized editions: texts in which each citable node is one word or mark of
 * punctuation, cited one level below the line or section that contains it.
 *
 * `examineTokenization` decides whether a text is one. `groupTokens` rebuilds
 * the containing passages so that analyses can work on lines. `omitTokenizedCopies`
 * keeps a passage from being counted twice when a library holds both an edition
 * and its tokenization.
 */
import { parseCts } from './urn.js';

/** Share of nodes that must fit the pattern. Real tokenizations contain a few irregular nodes. */
const MOSTLY = 0.95;
const MIN_TOKENS_PER_UNIT = 2;
const COPY_AGREEMENT = 0.9;

const examinations = new WeakMap();

function cached(lib, kind, text, compute) {
  let caches = examinations.get(lib);
  if (!caches) examinations.set(lib, caches = { profile: new Map(), tokenized: new Map(), copy: new Map() });
  if (!caches[kind].has(text)) caches[kind].set(text, compute());
  return caches[kind].get(text);
}

const words = text => String(text ?? '').trim().split(/\s+/).filter(Boolean).length;
const hasLetters = text => /[\p{L}\p{N}]/u.test(text);

function splitCitation(passage) {
  const dot = passage.lastIndexOf('.');
  return dot < 0 ? [null, passage] : [passage.slice(0, dot), passage.slice(dot + 1)];
}

/** The shape of a text's citations and passages. */
function profile(lib, text) {
  return cached(lib, 'profile', text, () => {
    const nodes = lib.byText.get(text) || [];
    const depths = new Map();
    let single = 0;
    let nested = 0;
    let runs = 0;
    let pairs = 0;
    let increasing = 0;
    let marks = 0;
    let parent;
    let number;
    for (const node of nodes) {
      const depth = node.passage.split('.').length;
      depths.set(depth, (depths.get(depth) || 0) + 1);
      const content = String(node.content ?? '');
      if (words(content) <= 1) single++;
      if (content.trim() && !hasLetters(content)) marks++;
      const [above, last] = splitCitation(node.passage);
      if (above !== null) nested++;
      const digits = /(\d+)$/.exec(last);
      const next = digits ? Number(digits[1]) : NaN;
      if (above === parent) {
        pairs++;
        if (next > number) increasing++;
      } else {
        runs++;
      }
      parent = above;
      number = next;
    }
    const total = nodes.length || 1;
    return {
      depth: [...depths].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0,
      wordLevel: nodes.length > 0 && single / total >= MOSTLY,
      sequential: nested / total >= MOSTLY && pairs > 0 && increasing / pairs >= MOSTLY,
      grouped: runs > 0 && nodes.length / runs >= MIN_TOKENS_PER_UNIT,
      loosePunctuation: marks > 0
    };
  });
}

const looksTokenized = p => p.wordLevel && p.sequential && p.grouped;

/** Share of the units of one text that another text cites as passages. */
function sharedUnits(lib, text, other) {
  const passages = new Set(lib.byText.get(other).map(node => node.passage));
  const units = new Set(lib.byText.get(text).map(node => splitCitation(node.passage)[0]));
  return [...units].filter(unit => passages.has(unit)).length / units.size;
}

/**
 * Decide whether a text is tokenized, from the data alone. Names such as `tok`
 * or `token` are not considered.
 *
 * All of these are required: nodes are single words, their final citation
 * components count upward within a passage, and passages hold several nodes.
 * Because an ordinary text of one-word lines could also fit, at least one
 * further sign is needed:
 *   - the URN identifies an exemplar;
 *   - another edition of the work is cited one level higher, by the same passages;
 *   - punctuation marks are nodes of their own.
 * When the exemplar's own edition is loaded, the exemplar must be cited exactly
 * one level deeper. Otherwise it must be the least deep of that edition's
 * exemplars. This excludes finer analyses, such as syllables and metrical feet.
 *
 * Returns { tokenized, evidence }, where evidence lists the signs in words.
 */
export function examineTokenization(lib, text) {
  return cached(lib, 'tokenized', text, () => {
    const shape = profile(lib, text);
    const no = reason => ({ tokenized: false, evidence: [reason] });
    if (!shape.wordLevel) return no('passages hold more than one word');
    if (!shape.sequential) return no('final citation components do not count upward');
    if (!shape.grouped) return no('too few nodes in each passage');

    const urn = parseCts(text);
    const related = [...lib.byText.keys()].filter(other => other !== text).map(other => ({ text: other, urn: parseCts(other) }))
      .filter(o => ['namespace', 'textGroup', 'work'].every(level => o.urn[level] === urn[level]));
    const evidence = [];

    if (urn.exemplar) {
      const same = related.filter(o => o.urn.version === urn.version);
      const edition = same.find(o => !o.urn.exemplar);
      if (edition && profile(lib, edition.text).depth !== shape.depth - 1) {
        return no('not cited one level below its edition');
      }
      if (!edition && same.some(o => {
        const other = profile(lib, o.text);
        return looksTokenized(other) && other.depth < shape.depth;
      })) return no('divides something smaller than the passages of another exemplar');
      evidence.push('exemplar URN');
    }
    if (related.some(o => {
      const other = profile(lib, o.text);
      return !looksTokenized(other) && other.depth === shape.depth - 1 && sharedUnits(lib, text, o.text) >= COPY_AGREEMENT;
    })) evidence.push('one citation level below another edition');
    if (shape.loosePunctuation) evidence.push('punctuation cited separately');
    if (!evidence.length) return no('one-word passages without further signs of tokenization');
    return { tokenized: true, evidence: ['single words', 'numbered in sequence', ...evidence] };
  });
}

export function isTokenized(lib, text) {
  return Boolean(lib?.byText?.has(text)) && examineTokenization(lib, text).tokenized;
}

const ATTACH_TO_PREVIOUS = /^(?:[,.·;:!?|)”»〉⟩⟧·-]|\.\.\.|…)+$/;
const ATTACH_TO_NEXT = /^[(“‘«〈⟨⟦]$/;
const QUOTE = /^["ʹ]$/;
const APOSTROPHE = /^['’ʼ᾽᾿]$/;
/** The tokenizer used for some Greek editions writes ʹ for any character it does not recognize. */
const UNRECOGNIZED = /^ʹ[ʹ\s]*$/;

/** An apostrophe elides the word before it, or after a vowel begins the next, as in ἢ ’ν. */
function followsVowel(word) {
  return /[αεηιουω]$/i.test(String(word ?? '').normalize('NFD').replace(/\p{M}/gu, ''));
}

/**
 * Write tokens as running text, with punctuation set against its word.
 * Dashes, brackets and daggers stand apart, as in most of the source editions.
 * Returns the text and the position of each token within it.
 */
export function joinTokens(tokens) {
  // Some tokens hold a space before a combining elision mark, as in "κατ ̓".
  const parts = tokens.map(token => String(token ?? '').trim().replace(/\s+(?=\p{M})/gu, ''));
  const open = new Set();
  const spans = [];
  let text = '';
  let glue = true;
  parts.forEach((part, i) => {
    const final = i === parts.length - 1;
    let toPrevious = ATTACH_TO_PREVIOUS.test(part) && !/^[[{]$/.test(parts[i - 1] ?? '');
    let toNext = ATTACH_TO_NEXT.test(part);
    if (QUOTE.test(part)) {
      toNext = !final && !open.has(part) && (part === '"' || i === 0 || parts.includes(part, i + 1));
      toPrevious = !toNext;
      if (toNext) open.add(part);
      else open.delete(part);
    } else if (APOSTROPHE.test(part)) {
      toNext = !final && (i === 0 || followsVowel(parts[i - 1]));
      toPrevious = !toNext;
    }
    if (part && !glue && !toPrevious) text += ' ';
    const start = text.length;
    text += part;
    spans.push({ start, end: text.length });
    if (part) glue = toNext;
  });
  return { text, spans };
}

/**
 * The text of a passage for finding words without punctuation. Where a tokenized
 * edition has a mark in place of an unrecognized character, commas of the same
 * length stand for it, so that it is ignored like other punctuation.
 */
export function wordText(unit) {
  let text = String(unit.content ?? '');
  for (const { start, end } of unit.tokens || []) {
    if (UNRECOGNIZED.test(text.slice(start, end))) {
      text = text.slice(0, start) + ','.repeat(end - start) + text.slice(end);
    }
  }
  return text;
}

/**
 * Replace runs of tokens with the passages that contain them. A grouped passage
 * is a node cited one level up, with its text in `content`, the original nodes
 * in `nodes`, and in `tokens` the URN and position of each. Tokens are grouped
 * only when consecutive, so an omitted token divides a passage. Nodes of texts
 * that are not tokenized are returned as they are.
 */
export function groupTokens(lib, nodes) {
  if (!nodes.some(node => isTokenized(lib, node.text))) return nodes;
  const units = [];
  let last = null;
  for (const node of nodes) {
    if (!isTokenized(lib, node.text)) {
      units.push(node);
      last = null;
      continue;
    }
    const [passage] = splitCitation(node.passage);
    if (last && last.text === node.text && passage !== null && last.passage === passage &&
        last.nodes[last.nodes.length - 1].index + 1 === node.index) {
      last.nodes.push(node);
      continue;
    }
    last = passage === null
      ? { ...node, nodes: [node] }
      : { ...node, urn: node.text + passage, passage, nodes: [node] };
    units.push(last);
  }
  for (const unit of units) {
    if (!unit.nodes) continue;
    const { text, spans } = joinTokens(unit.nodes.map(node => node.content));
    unit.content = text;
    unit.tokens = unit.nodes.map((node, i) => ({ urn: node.urn, passage: node.passage, ...spans[i] }));
  }
  return units;
}

/**
 * URNs for the tokens at the given [start, end) positions in a grouped passage,
 * as single tokens or ranges. Undefined for a passage that was not tokenized.
 */
export function tokenUrns(unit, positions) {
  if (!unit.tokens) return undefined;
  const urns = new Set();
  for (const [start, end] of positions) {
    const hit = unit.tokens.filter(token => token.start < end && token.end > start);
    if (!hit.length) continue;
    const last = hit[hit.length - 1];
    urns.add(hit.length === 1 ? hit[0].urn : `${hit[0].urn}-${last.passage}`);
  }
  return [...urns];
}

const letters = text => String(text ?? '').normalize('NFC').replace(/[^\p{Lu}\p{Ll}\p{Lt}\p{Lo}\p{N}]/gu, '');

/**
 * The loaded edition whose wording a tokenized text repeats, or null. An
 * exemplar is compared only with its own edition. Lemmatized and other exemplars
 * that change the wording are not copies.
 */
export function copiedEdition(lib, text) {
  return cached(lib, 'copy', text, () => {
    if (!isTokenized(lib, text)) return null;
    const urn = parseCts(text);
    const units = new Map();
    for (const node of lib.byText.get(text)) {
      const [passage] = splitCitation(node.passage);
      units.set(passage, (units.get(passage) ?? '') + letters(node.content));
    }
    for (const [other, nodes] of lib.byText) {
      if (other === text || isTokenized(lib, other)) continue;
      const o = parseCts(other);
      if (o.namespace !== urn.namespace || o.textGroup !== urn.textGroup || o.work !== urn.work) continue;
      if (urn.exemplar && (o.exemplar || o.version !== urn.version)) continue;
      const shared = nodes.filter(node => units.has(node.passage));
      const same = shared.filter(node => letters(node.content) === units.get(node.passage));
      if (shared.length && same.length / shared.length >= COPY_AGREEMENT) return other;
    }
    return null;
  });
}

/**
 * Drop tokens of passages whose edition is also among the nodes, so that each
 * passage is analyzed once. Returns the remaining nodes; in `copies`, how many
 * passages of each tokenized text were left to its edition; and in `variants`,
 * exemplars kept beside their edition because their words differ, as lemmata do.
 */
export function omitTokenizedCopies(lib, nodes) {
  const texts = new Set(nodes.map(node => node.text));
  const copies = new Map();
  const variants = [];
  if (texts.size > 1) {
    for (const text of texts) {
      if (!isTokenized(lib, text)) continue;
      const edition = copiedEdition(lib, text);
      if (edition) {
        if (texts.has(edition)) copies.set(text, { text, edition, omitted: new Set() });
        continue;
      }
      const urn = parseCts(text);
      const own = urn.exemplar && [...texts].find(other => {
        const o = parseCts(other);
        return !o.exemplar && o.workUrn === urn.workUrn && o.version === urn.version;
      });
      if (own) variants.push({ text, edition: own });
    }
  }
  if (!copies.size) return { nodes, copies: [], variants };

  const editions = new Map([...copies.values()].map(copy => [copy.edition, new Set()]));
  for (const node of nodes) editions.get(node.text)?.add(node.passage);
  const kept = nodes.filter(node => {
    const copy = copies.get(node.text);
    if (!copy) return true;
    const [passage] = splitCitation(node.passage);
    if (!editions.get(copy.edition).has(passage)) return true;
    copy.omitted.add(passage);
    return false;
  });
  return {
    nodes: kept,
    copies: [...copies.values()].filter(copy => copy.omitted.size)
      .map(({ text, edition, omitted }) => ({ text, edition, passages: omitted.size })),
    variants
  };
}
