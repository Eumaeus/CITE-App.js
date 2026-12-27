// SPDX-License-Identifier: GPL-3.0-only
// URN syntax and matching follow the CITE architecture's xcite library.

function invalid(type, value, reason = '') {
  throw new Error(`Invalid ${type} URN: ${String(value)}${reason ? ` (${reason})` : ''}`);
}

function checkString(value, type, prefix) {
  if (typeof value !== 'string' || !value.startsWith(prefix)) invalid(type, value);
  if (/[\s#]/.test(value)) invalid(type, value, 'contains whitespace or a delimiter');
}

// Numeric subreferences may themselves contain a hyphen, as in 1.1@2-4.
function splitPassage(p, original) {
  if (p === '') return [];
  const firstAt = p.indexOf('@');
  if (firstAt === -1) return p.split('-');

  const ats = p.split('@').length - 1;
  if (ats > 2) invalid('CTS', original, 'too many subreferences');

  const headHyphen = p.indexOf('-');
  if (headHyphen !== -1 && headHyphen < firstAt) {
    // Only the ending endpoint has a subreference.
    const end = p.slice(headHyphen + 1);
    const endAt = end.indexOf('@');
    const endRef = end.slice(0, endAt);
    const endSub = end.slice(endAt + 1);
    if (endRef.includes('-') || (endSub.includes('-') && !/^\d+-\d+$/.test(endSub))) {
      invalid('CTS', original, 'more than two elements in range');
    }
    return [p.slice(0, headHyphen), end];
  }

  if (ats === 2) {
    const secondAt = p.indexOf('@', firstAt + 1);
    // The separator is the last hyphen before the second subreference.
    const sep = p.lastIndexOf('-', secondAt);
    if (sep <= firstAt) invalid('CTS', original, 'invalid range');
    const a = p.slice(0, sep);
    const b = p.slice(sep + 1);
    const aSub = a.slice(firstAt + 1);
    const bSub = b.slice(b.indexOf('@') + 1);
    if ((aSub.includes('-') && !/^\d+-\d+$/.test(aSub)) ||
        (bSub.includes('-') && !/^\d+-\d+$/.test(bSub))) {
      invalid('CTS', original, 'more than two elements in range');
    }
    return [a, b];
  }

  const sub = p.slice(firstAt + 1);
  if (!sub.includes('-') || /^\d+-\d+$/.test(sub)) return [p];
  const sep = p.indexOf('-', firstAt + 1);
  // A numeric word range on the starting endpoint: 1.1@2-4-1.3
  const numeric = p.slice(firstAt + 1).match(/^\d+-\d+-(.+)$/);
  if (numeric) {
    const end = numeric[1];
    return [p.slice(0, p.length - end.length - 1), end];
  }
  const rest = p.slice(sep + 1);
  if (rest.includes('-')) invalid('CTS', original, 'more than two elements in range');
  return [p.slice(0, sep), rest];
}

export function parseCts(value) {
  if (value && typeof value === 'object' && value.kind === 'cts') return value;
  checkString(value, 'CTS', 'urn:cts:');
  const parts = value.split(':');
  const namespace = parts[2];
  if (!namespace) invalid('CTS', value, 'missing namespace');

  // Namespace-level queries select every text in that namespace.
  if (parts.length === 3 ||
      (parts.length === 4 && parts[3] === '') ||
      (parts.length === 5 && parts[3] === '' && parts[4] === '')) {
    const text = `urn:cts:${namespace}::`;
    return {
      kind: 'cts', raw: value, namespace, textGroup: '', work: '', version: '',
      exemplar: '', passage: '', subref: '', text, workUrn: text, isRange: false,
      rangeStart: '', rangeEnd: '', startSubref: '', endSubref: ''
    };
  }

  if (parts.length !== 5) invalid('CTS', value, 'wrong number of components');
  const workComponent = parts[3];
  const workParts = workComponent.split('.');
  if (!workComponent || workParts.length > 4 || workParts.some(p => !p)) {
    invalid('CTS', value, 'invalid work component');
  }
  const [textGroup, work = '', version = '', exemplar = ''] = workParts;
  const endpoints = splitPassage(parts[4], value);
  if (endpoints.length > 2) invalid('CTS', value, 'more than two elements in range');

  const refs = [];
  const subs = [];
  for (const endpoint of endpoints) {
    const at = endpoint.indexOf('@');
    const ref = at === -1 ? endpoint : endpoint.slice(0, at);
    const sub = at === -1 ? '' : endpoint.slice(at + 1);
    if (!ref || ref.split('.').some(p => !p)) invalid('CTS', value, 'invalid passage');
    if (at !== -1 && !sub) invalid('CTS', value, 'empty subreference');
    refs.push(ref);
    subs.push(sub);
  }

  const isRange = refs.length === 2;
  const text = `urn:cts:${namespace}:${workComponent}:`;
  return {
    kind: 'cts',
    raw: value,
    namespace,
    textGroup,
    work,
    version,
    exemplar,
    passage: refs.join('-'),
    subref: subs[0] || subs[1] || '',
    text,
    workUrn: `urn:cts:${namespace}:${work ? `${textGroup}.${work}` : textGroup}:`,
    isRange,
    rangeStart: isRange ? refs[0] : '',
    rangeEnd: isRange ? refs[1] : '',
    startSubref: subs[0] || '',
    endSubref: isRange ? subs[1] : ''
  };
}

export function parseCite(value) {
  if (value && typeof value === 'object' && value.kind === 'cite') return value;
  checkString(value, 'CITE', 'urn:cite2:');
  const parts = value.split(':');
  if (parts.length !== 5) invalid('CITE', value, 'wrong number of components');
  const [, , namespace, collectionComponent, objectComponent] = parts;
  if (!namespace) invalid('CITE', value, 'missing namespace');
  const cp = collectionComponent.split('.');
  if (!collectionComponent || cp.length > 3 || cp.some(p => !p)) {
    invalid('CITE', value, 'invalid collection component');
  }
  const [collection, version = '', property = ''] = cp;

  let object = '';
  let extension = '';
  let isRange = false;
  let rangeStart = '';
  let rangeEnd = '';

  if (objectComponent) {
    const range = objectComponent.split('-');
    if (range.length > 2 || range.some(p => !p)) invalid('CITE', value, 'invalid object');
    const objects = [];
    const extensions = [];
    for (const part of range) {
      const ext = part.split('@');
      if (ext.length > 2 || !ext[0] || (ext.length === 2 && !ext[1])) {
        invalid('CITE', value, 'invalid extension');
      }
      objects.push(ext[0]);
      extensions.push(ext[1] || '');
    }
    object = objects.join('-');
    extension = extensions[0] || extensions[1] || '';
    if (range.length === 2) {
      isRange = true;
      [rangeStart, rangeEnd] = objects;
    }
  }

  const collectionUrn = `urn:cite2:${namespace}:${collection}${version ? `.${version}` : ''}:`;
  return {
    kind: 'cite',
    raw: value,
    namespace,
    collection,
    version,
    property,
    object,
    extension,
    collectionUrn,
    objectUrn: collectionUrn + object,
    isRange,
    rangeStart,
    rangeEnd
  };
}

export function parseUrn(value) {
  if (value && typeof value === 'object') {
    if (value.kind === 'cts') return value;
    if (value.kind === 'cite') return value;
  }
  if (typeof value === 'string') {
    if (value.startsWith('urn:cts:')) return parseCts(value);
    if (value.startsWith('urn:cite2:')) return parseCite(value);
  }
  throw new Error(`Invalid URN: ${String(value)}`);
}

export function isUrn(value) {
  try {
    parseUrn(value);
    return true;
  } catch {
    return false;
  }
}

const levels = ['textGroup', 'work', 'version', 'exemplar'];

export function ctsWorkContains(query, node) {
  const q = parseCts(query);
  const n = parseCts(node);
  if (q.namespace !== n.namespace) return false;
  for (const level of levels) {
    if (q[level] && q[level] !== n[level]) return false;
  }
  return true;
}

function passageContains(parent, child) {
  return !parent || parent === child || child.startsWith(parent + '.');
}

function compareComponent(a, b) {
  if (a === b) return 0;
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  if (an && bn) {
    const x = Number(a), y = Number(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const ax = a.match(/\d+|\D+/g) || [];
  const bx = b.match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
    if (ax[i] === bx[i]) continue;
    const x = ax[i], y = bx[i];
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
      continue;
    }
    return x < y ? -1 : 1;
  }
  return ax.length < bx.length ? -1 : ax.length > bx.length ? 1 : 0;
}

export function comparePassages(a, b) {
  if (a === b) return 0;
  const ap = a.split('.');
  const bp = b.split('.');
  for (let i = 0; i < Math.min(ap.length, bp.length); i++) {
    const c = compareComponent(ap[i], bp[i]);
    if (c) return c;
  }
  return ap.length < bp.length ? -1 : ap.length > bp.length ? 1 : 0;
}

// Each citation denotes an interval including all of its descendants.
// Empty references denote the whole text.
function interval(u) {
  if (!u.passage) return { start: '', end: '' };
  if (u.isRange) return { start: u.rangeStart, end: u.rangeEnd };
  return { start: u.passage, end: u.passage };
}

function related(a, b) {
  return passageContains(a, b) || passageContains(b, a);
}

function compareStarts(a, b) {
  if (!a || !b) return a === b ? 0 : !a ? -1 : 1;
  return comparePassages(a, b);
}

function compareEnds(a, b) {
  if (!a || !b) return a === b ? 0 : !a ? 1 : -1;
  if (a === b) return 0;
  if (passageContains(a, b)) return 1;
  if (passageContains(b, a)) return -1;
  return comparePassages(a, b);
}

// Does the beginning of a occur at or before the end of b?
function startsBeforeEnd(a, b) {
  if (!a || !b || related(a, b)) return true;
  return comparePassages(a, b) <= 0;
}

function validInterval(i) {
  return startsBeforeEnd(i.start, i.end);
}

function intervalContains(a, b) {
  return validInterval(a) && validInterval(b) &&
    compareStarts(a.start, b.start) <= 0 &&
    compareEnds(b.end, a.end) <= 0;
}

function intervalOverlaps(a, b) {
  return validInterval(a) && validInterval(b) &&
    startsBeforeEnd(a.start, b.end) && startsBeforeEnd(b.start, a.end);
}

// Legacy corpora contain leaf citations with literal hyphens, such as 13.13-14.1.
// Represent such a stored node as a single citation.
export function literalCts(value) {
  const parsed = parseCts(value);
  if (!parsed.isRange) return parsed;
  const rawPassage = parsed.raw.split(':')[4];
  if (rawPassage.includes('@')) return parsed;
  return {
    ...parsed,
    passage: rawPassage,
    isRange: false,
    rangeStart: '',
    rangeEnd: ''
  };
}

export function ctsContains(query, nodeUrn) {
  const q = parseCts(query);
  const n = parseCts(nodeUrn);
  if (!ctsWorkContains(q, n)) return false;
  if (!q.passage) return true;
  if (!n.passage) return false;
  if (q.passage === n.passage && q.isRange === n.isRange) return true;
  if (!q.isRange && !n.isRange) return passageContains(q.passage, n.passage);
  return intervalContains(interval(q), interval(n));
}

export function ctsOverlaps(a, b) {
  const x = parseCts(a);
  const y = parseCts(b);
  if (x.namespace !== y.namespace) return false;
  for (const level of levels) {
    if (x[level] && y[level] && x[level] !== y[level]) return false;
  }
  if (!x.passage || !y.passage) return true;
  if (x.passage === y.passage) return true;
  if (!x.isRange && !y.isRange) {
    return passageContains(x.passage, y.passage) || passageContains(y.passage, x.passage);
  }
  return intervalOverlaps(interval(x), interval(y));
}

export function citeMatches(query, objectUrn) {
  const q = parseCite(query);
  const o = parseCite(objectUrn);
  if (q.namespace !== o.namespace || q.collection !== o.collection) return false;
  if (q.version && q.version !== o.version) return false;
  if (!q.object) return true;
  if (!o.object) return false;
  return q.object === o.object;
}

export function baseCite(value) {
  return parseCite(value).objectUrn;
}

function decodeSubref(s) {
  if (!s.includes('%')) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function findTextSubref(text, subref) {
  const match = subref.match(/^(.+?)(?:\[(\d+)\])?$/);
  if (!match) throw new Error(`Invalid CTS subreference: ${subref}`);
  const needle = decodeSubref(match[1]);
  const occurrence = match[2] === undefined ? 1 : Number(match[2]);
  if (occurrence < 1) throw new Error(`Invalid CTS subreference: ${subref}`);
  let from = 0;
  for (let i = 1; i <= occurrence; i++) {
    const index = text.indexOf(needle, from);
    if (index === -1) return null;
    if (i === occurrence) return { start: index, end: index + needle.length };
    from = index + Math.max(1, needle.length);
  }
  return null;
}

export function subrefBounds(text, subref) {
  text = String(text ?? '');
  let s = String(subref ?? '');
  if (s.startsWith('@')) s = s.slice(1);
  if (!s) return { start: 0, end: text.length };

  const numeric = s.match(/^(\d+)(?:-(\d+))?$/);
  if (numeric) {
    const first = Number(numeric[1]);
    const last = numeric[2] === undefined ? first : Number(numeric[2]);
    if (first < 1 || last < first) throw new Error(`Invalid CTS subreference: ${subref}`);
    const words = [...text.matchAll(/\S+/g)];
    if (first > words.length) return null;
    const a = words[first - 1];
    const b = words[Math.min(last, words.length) - 1];
    return { start: a.index, end: b.index + b[0].length };
  }

  const bracket = s.indexOf('[');
  if (bracket !== -1 && !/^[^\[\]]+\[\d+\]$/.test(s)) {
    throw new Error(`Invalid CTS subreference: ${subref}`);
  }
  return findTextSubref(text, s);
}

export function extractSubref(text, subref) {
  text = String(text ?? '');
  if (subref === undefined || subref === null || subref === '') return text;
  const bounds = subrefBounds(text, subref);
  return bounds ? text.slice(bounds.start, bounds.end) : '';
}

export function dropCtsSubref(value) {
  const p = parseCts(value);
  return p.text + p.passage;
}

export function splitList(value, delimiter = ',') {
  if (value === undefined || value === null || value === '') return [];
  return String(value).split(delimiter);
}
