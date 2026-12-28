// SPDX-License-Identifier: GPL-3.0-only
/**
 * Speaker attribution for dramatic texts.
 *
 * Roles are read from the citations, as in `5.1.speaker` or `5.1.text.token3`.
 * A speaker label applies until the next one, so texts may repeat it on every
 * line or give it only when the speaker changes.
 */
const ROLE = /(?:^|\.)(speaker|text|stage)(\.[^.]+)?$/;
const NO_TEXTS = Object.freeze({ texts: new Map(), speakers: new Map() });
const indexes = new WeakMap();

function role(passage) {
  return ROLE.exec(passage)?.[1] ?? null;
}

/**
 * The rule for recognizing drama: some citations end in `.speaker` and others in
 * `.text`, in each case with or without one more level for tokens.
 */
export function isDrama(passages) {
  const roles = new Set(passages.map(role));
  return roles.has('speaker') && roles.has('text');
}

function normalizeName(name) {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function indexText(text, nodes, speakers) {
  let label = { parent: null, tokens: new Map() };
  let order = 0;
  return nodes.map(node => {
    const kind = role(node.passage);
    if (kind === 'speaker') {
      const token = node.passage.slice(node.passage.lastIndexOf('speaker') + 'speaker'.length);
      const parent = node.passage.slice(0, node.passage.length - token.length);
      // A repeated citation restates the label; some editions list a label twice.
      if (parent !== label.parent || label.tokens.has(token)) label = { parent, tokens: new Map() };
      label.tokens.set(token, String(node.content ?? ''));
    }
    // NaN is never adjacent to another passage, so paratext cannot join a speech.
    if (kind === 'speaker' || kind === 'stage') return { paratext: true, speaker: null, order: NaN };
    const name = kind === 'text' ? normalizeName([...label.tokens.values()].join(' ')) : '';
    const speaker = name ? `${text}#${name}` : null;
    if (speaker && !speakers.has(speaker)) speakers.set(speaker, { key: speaker, text, name });
    return { paratext: false, speaker, order: order++ };
  });
}

function speakerIndex(lib) {
  if (!lib?.byText) return NO_TEXTS;
  let index = indexes.get(lib);
  if (!index) {
    index = { texts: new Map(), speakers: new Map() };
    for (const [text, nodes] of lib.byText) {
      if (isDrama(nodes.map(node => node.passage))) index.texts.set(text, indexText(text, nodes, index.speakers));
    }
    indexes.set(lib, index);
  }
  return index;
}

function lookup(index, node) {
  return index.texts.get(node.text)?.[node.index] ?? null;
}

export function hasDrama(lib) {
  return speakerIndex(lib).texts.size > 0;
}

/** A speaker is identified by text and name, so namesakes in different plays stay separate. */
export function getSpeaker(lib, key) {
  return speakerIndex(lib).speakers.get(key) ?? null;
}

/**
 * Predicates that omit speaker labels and stage directions, and passages by
 * anyone other than the given speakers. Empty for a library without drama.
 */
export function speakerFilters(lib, { speakers = [], includeParatext = false } = {}) {
  const index = speakerIndex(lib);
  const filters = [];
  if (index.texts.size && !includeParatext) filters.push(node => !lookup(index, node)?.paratext);
  if (speakers.length) {
    const wanted = new Set(speakers);
    filters.push(node => wanted.has(lookup(index, node)?.speaker));
  }
  return filters;
}

/**
 * Add `speaker` and `segment` to the passages of dramatic texts. Passages share
 * a segment only when they are consecutive, with one speaker and nothing omitted
 * between them, so an analysis that reads across lines must stay within a
 * segment. Stage directions do not divide a speech. Other texts are unchanged.
 */
export function markSpeeches(lib, units) {
  const index = speakerIndex(lib);
  if (!index.texts.size) return units;
  let segment = 0;
  let last = null;
  return units.map(unit => {
    const first = lookup(index, unit);
    if (!first) {
      last = null;
      return unit;
    }
    if (!last || last.text !== unit.text || last.speaker !== first.speaker || first.order !== last.order + 1) segment++;
    const final = unit.nodes ? lookup(index, unit.nodes[unit.nodes.length - 1]) : first;
    last = { text: unit.text, speaker: first.speaker, order: final.order };
    return { ...unit, speaker: first.speaker, segment };
  });
}

/** Speakers of the given passages in order of appearance, with the number of passages each speaks. */
export function speakersIn(lib, units) {
  const index = speakerIndex(lib);
  const counts = new Map();
  for (const unit of units) {
    if (unit.speaker) counts.set(unit.speaker, (counts.get(unit.speaker) || 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ ...index.speakers.get(key), count }));
}
