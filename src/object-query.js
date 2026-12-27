// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { parseUrn, parseCite, ctsOverlaps, citeMatches } from './urn.js';

export function tryParse(urn) {
  if (typeof urn !== 'string' || !urn) return null;
  try {
    const p = parseUrn(urn);
    return p && (p.kind === 'cts' || p.kind === 'cite') ? p : null;
  } catch {
    return null;
  }
}

/** Normalize a CITE URN, removing property and extension selectors. */
export function citeParts(urn) {
  const p = parseCite(urn);
  const collectionUrn = p.collectionUrn;
  const ids = p.isRange ? [p.rangeStart, p.rangeEnd] : p.object ? [p.object] : [];
  const mode = !p.object ? 'collection' : p.isRange ? 'range' : 'object';
  return {
    ...p,
    collectionUrn,
    mode,
    ids,
    base: collectionUrn + ids.join('-')
  };
}

export function propertyName(collection, ref) {
  if (!ref) return '';
  if (String(ref).startsWith('urn:cite2:')) {
    try { return parseCite(ref).property || ''; } catch { return ''; }
  }
  return String(ref);
}

export function labelPropertyName(collection) {
  return propertyName(collection, collection?.labelProperty) || 'label';
}

export function orderingPropertyName(collection) {
  return propertyName(collection, collection?.orderingProperty);
}

export function isOrdered(collection) {
  return Boolean(collection && orderingPropertyName(collection));
}

export function vocabulary(property) {
  const a = property?.vocabularyList || property?.vocabulary || property?.authority;
  if (Array.isArray(a)) return a.filter(x => x !== '' && x != null).map(String);
  if (typeof a === 'string' && a.trim()) return a.split(',').map(x => x.trim()).filter(Boolean);
  return [];
}

export function propertyType(property) {
  const t = String(property?.type || '').trim();
  switch (t.toLowerCase()) {
    case 'string':
    case 'stringtype':
      return vocabulary(property).length ? 'ControlledVocabType' : 'StringType';
    case 'controlledvocab':
    case 'controlledvocabtype':
      return 'ControlledVocabType';
    case 'number':
    case 'numeric':
    case 'numerictype':
      return 'NumericType';
    case 'boolean':
    case 'booleantype':
      return 'BooleanType';
    case 'ctsurn':
    case 'ctsurntype':
      return 'CtsUrnType';
    case 'cite2urn':
    case 'cite2urntype':
      return 'Cite2UrnType';
    default:
      return t;
  }
}

export function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!/^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function valueOf(object, name) {
  if (!object) return '';
  if (name === 'urn') return object.values?.urn ?? object.urn;
  const values = object.values || {};
  if (Object.prototype.hasOwnProperty.call(values, name)) {
    const v = values[name];
    return v == null ? '' : String(v);
  }
  return '';
}

export function urnSimilar(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const pa = tryParse(a), pb = tryParse(b);
  if (!pa || !pb || pa.kind !== pb.kind) return false;
  try {
    if (pa.kind === 'cts') return Boolean(ctsOverlaps(a, b) || ctsOverlaps(b, a));
    return Boolean(citeMatches(a, b) || citeMatches(b, a));
  } catch {
    return false;
  }
}

const orderedCache = new WeakMap();

export function collectionObjects(collection) {
  if (!collection) return [];
  if (orderedCache.has(collection)) return orderedCache.get(collection);
  let objects = collection.objects || [];
  const key = orderingPropertyName(collection);
  if (key) {
    objects = [...objects].sort((a, b) => {
      const x = numeric(valueOf(a, key)), y = numeric(valueOf(b, key));
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return x - y;
    });
  }
  orderedCache.set(collection, objects);
  return objects;
}

export function matchingCollections(lib, urn) {
  if (!lib) return [];
  const p = citeParts(urn);
  const exact = lib.collections.get(p.collectionUrn);
  if (exact) return [exact];
  if (p.version) return [];
  return [...lib.collections.values()].filter(c => {
    try {
      const q = parseCite(c.urn);
      return q.namespace === p.namespace && q.collection === p.collection;
    } catch {
      return false;
    }
  });
}

/** Resolve a collection, object, property, extension, or range URN. */
export function resolveObjects(lib, urn) {
  if (!lib) throw new Error('No library loaded.');
  let p;
  try {
    p = citeParts(String(urn ?? '').trim());
  } catch {
    throw new Error(`Invalid CITE2 URN: ${urn}`);
  }
  const collections = matchingCollections(lib, p.base);
  if (!collections.length) throw new Error(`Collection ${p.collectionUrn} is not represented in this library.`);

  if (p.mode === 'collection') {
    return {
      mode: 'collection',
      urn: p.base,
      collection: collections[0],
      objects: collections.flatMap(c => collectionObjects(c))
    };
  }

  if (p.mode === 'range') {
    const collection = collections.find(isOrdered);
    if (!collection) {
      throw new Error(`The collection ${p.collectionUrn} is not an ordered collection, so range-citations are not applicable.`);
    }
    const objects = collectionObjects(collection);
    const from = objects.findIndex(o => o.urn === collection.urn + p.ids[0]);
    const to = objects.findIndex(o => o.urn === collection.urn + p.ids[1]);
    if (from < 0 || to < 0 || from > to) {
      throw new Error(`Unable to retrieve a range of objects between ${collection.urn + p.ids[0]} and ${collection.urn + p.ids[1]}.`);
    }
    return { mode: 'range', urn: collection.urn + p.ids.join('-'), collection, objects: objects.slice(from, to + 1) };
  }

  const found = [];
  for (const c of collections) {
    const u = c.urn + p.ids[0];
    const obj = lib.objects.get(u) || c.objects.find(o => o.urn === u);
    if (obj) found.push({ obj, c });
  }
  if (!found.length) throw new Error(`Object ${p.base} not in Library.`);
  if (found.length > 1) {
    return { mode: 'collection', urn: p.base, collection: found[0].c, objects: found.map(f => f.obj) };
  }
  return { mode: 'object', urn: found[0].obj.urn, collection: found[0].c, objects: [found[0].obj] };
}

export function controlledVocabulary(lib, collectionUrn = '', property = '') {
  if (!lib) return [];
  const collections = collectionUrn
    ? [lib.collections.get(collectionUrn)].filter(Boolean)
    : [...lib.collections.values()];
  const result = new Set();
  for (const c of collections) {
    for (const p of c.properties || []) {
      if (property && p.name !== property) continue;
      if (propertyType(p) === 'ControlledVocabType') {
        for (const v of vocabulary(p)) result.add(v);
      }
    }
  }
  return [...result];
}

function requireUrn(value, kind) {
  const p = tryParse(String(value ?? '').trim());
  if (!p || p.kind !== kind) {
    throw new Error(`${value ?? ''} is not a valid ${kind === 'cts' ? 'CTS' : 'CITE2'} URN.`);
  }
  return String(value).trim();
}

export function queryObjects(lib, query) {
  if (!lib) throw new Error('No library loaded.');
  const q = { ...query };
  let collections;
  if (q.collection) {
    const c = lib.collections.get(q.collection);
    if (!c) throw new Error(`Collection ${q.collection} is not represented in this library.`);
    collections = [c];
  } else {
    collections = [...lib.collections.values()];
  }

  const value = q.value == null ? '' : String(q.value);
  let predicate;
  let types;

  switch (q.type) {
    case 'StringType': {
      if (!value) throw new Error('Enter text to search for.');
      types = ['StringType', 'ControlledVocabType'];
      if (q.regex) {
        let re;
        try {
          re = new RegExp(value);
        } catch (e) {
          throw new Error(`Invalid regular expression: ${e.message}`);
        }
        predicate = v => re.test(v);
      } else if (q.caseSensitive) {
        predicate = v => v.includes(value);
      } else {
        const needle = value.toLowerCase();
        predicate = v => v.toLowerCase().includes(needle);
      }
      break;
    }
    case 'NumericType': {
      types = ['NumericType'];
      const a = numeric(q.value);
      const b = numeric(q.value2);
      if (a === null) throw new Error(`"${q.value ?? ''}" is not a numeric value.`);
      let compare;
      switch (q.operator || 'eq') {
        case 'eq': compare = n => n === a; break;
        case 'lt': compare = n => n < a; break;
        case 'gt': compare = n => n > a; break;
        case 'lteq': compare = n => n <= a; break;
        case 'gteq': compare = n => n >= a; break;
        case 'inRange':
          if (b === null) throw new Error(`"${q.value2 ?? ''}" is not a numeric value.`);
          compare = n => n >= a && n <= b;
          break;
        default:
          throw new Error(`Unrecognized numeric operator: ${q.operator}.`);
      }
      predicate = v => {
        const n = numeric(v);
        return n !== null && compare(n);
      };
      break;
    }
    case 'BooleanType': {
      types = ['BooleanType'];
      const wanted = String(q.value ?? 'true').toLowerCase();
      if (wanted !== 'true' && wanted !== 'false') throw new Error('Boolean search requires true or false.');
      predicate = v => v.trim().toLowerCase() === wanted;
      break;
    }
    case 'ControlledVocabType': {
      if (!value) throw new Error('Select a controlled vocabulary item.');
      types = ['ControlledVocabType', 'StringType'];
      predicate = v => v === value;
      break;
    }
    case 'CtsUrnType': {
      types = ['CtsUrnType'];
      const u = requireUrn(value, 'cts');
      predicate = v => Boolean(v) && urnSimilar(v, u);
      break;
    }
    case 'Cite2UrnType': {
      types = ['Cite2UrnType'];
      const u = requireUrn(value, 'cite');
      predicate = v => Boolean(v) && urnSimilar(v, u);
      break;
    }
    default:
      throw new Error(`Unrecognized property type: ${q.type}.`);
  }

  const results = [];
  for (const c of collections) {
    const label = labelPropertyName(c);
    let props;
    if (q.property) {
      const p = (c.properties || []).find(x => x.name === q.property || x.urn === q.property);
      if (!p) continue;
      const t = propertyType(p);
      if (!types.includes(t)) {
        throw new Error(`Type ${t} of property ${p.label || p.name} cannot be searched as ${q.type}.`);
      }
      props = [p];
    } else {
      props = (c.properties || []).filter(p => p.name !== 'urn' && p.name !== label && types.includes(propertyType(p)));
      // Substring searches across all properties also search object labels.
      if (q.type === 'StringType' && !q.regex) {
        const lp = (c.properties || []).find(p => p.name === label);
        if (lp) props.push(lp);
      }
    }
    for (const obj of collectionObjects(c)) {
      if (props.some(p => predicate(valueOf(obj, p.name)))) results.push(obj);
    }
  }
  return results;
}

export function describeQuery(lib, q, count = 0) {
  let s = q.collection ? `${q.collection} :` : 'All collections. ';
  const c = q.collection && lib?.collections.get(q.collection);
  const p = c && q.property ? c.properties.find(x => x.name === q.property || x.urn === q.property) : null;
  s += q.property ? `Property: ${p?.label || q.property}. ` : 'All properties. ';
  s += `${q.type}. `;
  switch (q.type) {
    case 'StringType':
      s += `Search for “${q.value}”. `;
      if (q.caseSensitive && !q.regex) s += 'Case sensitive. ';
      if (q.regex) s += 'With Regex. ';
      break;
    case 'ControlledVocabType':
      s += `Search for Controlled Vocabulary Item “${q.value}”. `;
      break;
    case 'BooleanType':
      s += `Search for Boolean value [${q.value}]. `;
      break;
    case 'CtsUrnType':
      s += `Search for Cts Urn ${q.value}. `;
      break;
    case 'Cite2UrnType':
      s += `Search for Cite2 Urn ${q.value}. `;
      break;
    case 'NumericType': {
      const ops = { eq: '=', gt: '>', lt: '<', gteq: '>=', lteq: '<=' };
      s += q.operator === 'inRange'
        ? `Search for value in range ${q.value}–${q.value2}. `
        : `Search for value ${ops[q.operator || 'eq']} ${q.value}. `;
      break;
    }
  }
  return `${s} (${count} Objects)`;
}

export function modelCollections(lib, model) {
  if (!lib) return [];
  return (lib.dataModels || [])
    .filter(d => {
      const m = String(d.model || '');
      return m === model || m.split(':').pop() === model;
    })
    .map(d => lib.collections.get(d.collection))
    .filter((c, i, all) => c && all.indexOf(c) === i);
}

export function modelObjects(lib, model) {
  return modelCollections(lib, model).flatMap(c => collectionObjects(c));
}

export function textExtension(lib, objectUrn, property) {
  if (!lib) return null;
  const p = citeParts(objectUrn);
  const prefix = p.collectionUrn.slice(0, -1) + '.' + property + ':';
  for (const ext of modelObjects(lib, 'extensions_text')) {
    const target = valueOf(ext, 'propertyurn');
    if (target === prefix || target === prefix + p.ids.join('-')) {
      return valueOf(ext, 'extendedtype');
    }
  }
  return null;
}

export function roiFromUrn(urn, dataUrn, contextUrn) {
  try {
    const p = citeParts(urn);
    if (!p.extension) return null;
    const parts = p.extension.split(',');
    if (parts.length !== 4) return null;
    const nums = parts.map(numeric);
    if (nums.some(n => n === null || n < 0 || n > 1)) return null;
    const [l, t, w, h] = nums;
    return { l, t, w, h, dataUrn: dataUrn || null, contextUrn: contextUrn || null };
  } catch {
    return null;
  }
}

export function sameCiteObject(a, b) {
  try {
    return citeParts(a).base === citeParts(b).base;
  } catch {
    return false;
  }
}

export function dseForImage(lib, imageUrn) {
  return modelObjects(lib, 'dsemodel').filter(d => sameCiteObject(valueOf(d, 'imageroi'), imageUrn));
}

export function roisForImage(lib, imageUrn, contextUrn) {
  const rois = [];
  const own = roiFromUrn(imageUrn, contextUrn, contextUrn);
  if (own) rois.push(own);
  for (const d of dseForImage(lib, imageUrn)) {
    const roi = roiFromUrn(valueOf(d, 'imageroi'), valueOf(d, 'passage'), d.urn);
    if (roi) rois.push(roi);
  }
  return rois;
}

export function imageImplementations(lib, urn) {
  if (!lib) return [];
  let p;
  try { p = citeParts(urn); } catch { return []; }
  return modelObjects(lib, 'binaryimg').filter(o => {
    const c = valueOf(o, 'collection');
    return c && urnSimilar(c, p.collectionUrn);
  });
}

export function findRelations(lib, urn, verb = '') {
  if (!lib) return [];
  if (!tryParse(urn)) throw new Error(`Invalid URN: ${urn ?? ''}`);
  return (lib.relations || [])
    .filter(r => (!verb || verb === 'None' || urnSimilar(r.relation, verb)) &&
      (urnSimilar(r.urn1, urn) || urnSimilar(r.urn2, urn)))
    .sort((a, b) => a.urn1 < b.urn1 ? -1 : a.urn1 > b.urn1 ? 1 : 0);
}
