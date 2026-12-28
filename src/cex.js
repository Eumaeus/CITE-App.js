// SPDX-License-Identifier: GPL-3.0-only
import {
  parseCts, parseCite, parseUrn, ctsContains, ctsWorkContains,
  extractSubref, subrefBounds, baseCite, literalCts
} from './urn.js';

const KNOWN_BLOCKS = new Set([
  'cexversion', 'citelibrary', 'ctsdata', 'ctscatalog', 'citedata',
  'citecollections', 'citeproperties', 'relations', 'citerelationset',
  'datamodels'
]);

const PROPERTY_TYPES = new Map([
  ['cite2urn', 'Cite2Urn'],
  ['ctsurn', 'CtsUrn'],
  ['number', 'Number'],
  ['string', 'String'],
  ['boolean', 'Boolean']
]);

// The original CEX libraries split columns directly. Backslash escapes are
// supported here so that serialized values containing delimiters round-trip.
export function splitCexLine(line, delimiter = '#') {
  if (line.indexOf('\\') === -1) return line.split(delimiter);
  const result = [];
  let current = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') {
      let j = i + 1;
      while (j < line.length && line[j] === '\\') j++;
      const count = j - i;
      if (line[j] === delimiter) {
        current += '\\'.repeat(Math.floor(count / 2));
        if (count % 2) current += delimiter;
        else {
          result.push(current);
          current = '';
        }
        i = j + 1;
      } else {
        current += line.slice(i, j);
        i = j;
      }
    } else {
      if (ch === delimiter) {
        result.push(current);
        current = '';
      } else {
        current += ch;
      }
      i++;
    }
  }
  result.push(current);
  return result;
}

function encodeField(value, delimiter = '#', last = false) {
  const s = value === undefined || value === null ? '' : String(value);
  if (/[\r\n]/.test(s)) throw new Error('Cannot serialize CEX: a field contains a line break');
  if (!s.includes(delimiter) && !s.includes('\\')) return s;
  let out = '';
  let slashes = 0;
  for (const ch of s) {
    if (ch === '\\') {
      slashes++;
    } else if (ch === delimiter) {
      out += '\\'.repeat(slashes * 2) + '\\' + delimiter;
      slashes = 0;
    } else {
      out += '\\'.repeat(slashes) + ch;
      slashes = 0;
    }
  }
  out += '\\'.repeat(last ? slashes : slashes * 2);
  return out;
}

function encodeRow(fields) {
  return fields.map((f, i) => encodeField(f, '#', i === fields.length - 1)).join('#');
}

function setValue(target, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value, enumerable: true, writable: true, configurable: true
    });
  } else {
    target[key] = value;
  }
}

function fail(message, line) {
  throw new Error(`Invalid CEX${line ? ` at line ${line}` : ''}: ${message}`);
}

function warn(lib, message) {
  if (!lib.warnings.includes(message)) lib.warnings.push(message);
}

// Prefer '#' unless a content line uses '|' first. Beta Code writes iota
// subscript as '|', so a later '|' in the text must not change the delimiter.
function detectDelimiter(blocks) {
  for (const block of blocks) {
    for (const line of block.lines) {
      const hash = line.indexOf('#');
      const pipe = line.indexOf('|');
      if (hash === -1 && pipe === -1) continue;
      if (hash === -1) return '|';
      if (pipe === -1) return '#';
      return pipe < hash ? '|' : '#';
    }
  }
  return '#';
}

function looksLikeUrn(value) {
  return typeof value === 'string' && (value.startsWith('urn:cts:') || value.startsWith('urn:cite2:'));
}

function dropTrailingEmpty(cols, width) {
  const result = cols.slice();
  while (result.length > width && result[result.length - 1] === '') result.pop();
  return result;
}

function propertyName(value) {
  if (!value) return '';
  if (value.startsWith('urn:cite2:')) return parseCite(value).property;
  return value;
}

export function parseCex(source) {
  if (typeof source !== 'string') throw new Error('Invalid CEX: input must be a string');
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);

  const blocks = [];
  const lineNumbers = new WeakMap();
  let current = null;
  let numbers = null;
  const lines = source.split(/\r\n|\n|\r/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === '' || line.startsWith('//')) continue;
    if (line.startsWith('#!')) {
      const name = line.slice(2).trim();
      if (!name) fail('empty block name', i + 1);
      current = { name, lines: [] };
      numbers = [];
      lineNumbers.set(current, numbers);
      blocks.push(current);
      continue;
    }
    if (!current) {
      // The original parser ignores introductory material before the first block.
      continue;
    }
    current.lines.push(line);
    numbers.push(i + 1);
  }

  if (!blocks.length) fail('no CEX blocks found');

  const grouped = new Map();
  for (const block of blocks) {
    if (!grouped.has(block.name)) grouped.set(block.name, []);
    grouped.get(block.name).push(block);
  }
  const of = name => grouped.get(name) || [];
  const delimiter = detectDelimiter(blocks);
  const split = (line, delim = delimiter) => splitCexLine(line, delim);

  const versionBlocks = of('cexversion');
  if (versionBlocks.length > 1 || (versionBlocks[0] && versionBlocks[0].lines.length > 1)) {
    fail('only one cexversion value is allowed');
  }

  const lib = {
    name: '',
    urn: '',
    license: '',
    namespaces: [],
    catalog: new Map(),
    nodes: [],
    byText: new Map(),
    nodeMap: new Map(),
    collections: new Map(),
    objects: new Map(),
    relations: [],
    dataModels: [],
    warnings: [],
    delimiter,
    blocks
  };
  lib.version = versionBlocks[0]?.lines[0] || '';

  function rows(block, header = false) {
    const nums = lineNumbers.get(block);
    const result = [];
    for (let i = 0; i < block.lines.length; i++) {
      const line = block.lines[i];
      const cols = split(line);
      if (header && !cols[0].startsWith('urn:')) {
        if (i === 0 || cols[0].toLowerCase() === header.toLowerCase()) continue;
      }
      result.push({ cols, line: nums[i] });
    }
    return result;
  }

  function context(line, fn) {
    try {
      return fn();
    } catch (e) {
      if (e.message.startsWith('Invalid CEX')) throw e;
      fail(e.message, line);
    }
  }

  const config = new Map();
  for (const block of of('citelibrary')) {
    const nums = lineNumbers.get(block);
    block.lines.forEach((text, i) => {
      const cols = split(text);
      if (cols.length === 2) {
        config.set(cols[0], cols[1]);
      } else if (cols.length === 3) {
        lib.namespaces.push({ abbreviation: cols[1], uri: cols[2] });
      } else {
        fail(`invalid citelibrary entry: ${text}`, nums[i]);
      }
    });
  }
  if (of('citelibrary').length) {
    for (const key of ['name', 'urn', 'license']) {
      if (!config.has(key)) fail(`citelibrary block must include ${key}`);
      lib[key] = config.get(key);
    }
    const libraryUrn = context(0, () => parseCite(lib.urn));
    if (!libraryUrn.version) fail('library URN must include a version identifier');
  }

  for (const block of of('ctscatalog')) {
    for (const { cols, line } of rows(block, 'urn')) {
      context(line, () => {
        if (cols.length < 7) fail(`text catalog row has too few columns (${cols.length})`, line);
        if (cols.length > 8) fail(`text catalog row has too many columns (${cols.length})`, line);
        const u = parseCts(cols[0]);
        if (u.passage || !u.textGroup) fail(`invalid catalog text URN: ${cols[0]}`, line);
        if (lib.catalog.has(u.text)) fail(`duplicate catalog URN: ${u.text}`, line);
        if (!cols[1] || !cols[2] || !cols[3]) {
          fail(`catalog entry ${cols[0]} requires a citation scheme, group name, and work title`, line);
        }
        const lang = cols[7] || '';
        if (cols.length === 8 && lang.length !== 3) {
          fail(`catalog language must be a three-letter code: ${lang}`, line);
        }
        lib.catalog.set(u.text, {
          urn: u.text,
          citationScheme: cols[1],
          groupName: cols[2],
          workTitle: cols[3],
          versionLabel: cols[4],
          exemplarLabel: cols[5],
          online: cols[6].toLowerCase() === 'true',
          lang
        });
      });
    }
  }

  const textCache = new Map();
  for (const block of of('ctsdata')) {
    const nums = lineNumbers.get(block);
    for (let i = 0; i < block.lines.length; i++) {
      const line = block.lines[i];
      context(nums[i], () => {
        let urn, content;
        if (line.indexOf('\\') === -1) {
          const sep = line.indexOf(delimiter);
          if (sep === -1) {
            urn = line;
            content = '';
          } else {
            if (line.indexOf(delimiter, sep + 1) !== -1) {
              fail('text data row has too many columns', nums[i]);
            }
            urn = line.slice(0, sep);
            content = line.slice(sep + 1);
          }
        } else {
          const cols = split(line);
          if (cols.length > 2) fail('text data row has too many columns', nums[i]);
          urn = cols[0];
          content = cols[1] || '';
        }

        const colon = urn.lastIndexOf(':');
        let text = '';
        let passage = '';
        if (colon >= 0) {
          const prefix = urn.slice(0, colon + 1);
          text = textCache.get(prefix) || '';
        }
        if (text) {
          passage = urn.slice(colon + 1);
          if (!passage || passage.startsWith('.') || passage.endsWith('.') ||
              passage.includes('..') || /[\s#]/.test(passage)) {
            parseCts(urn);
            fail(`invalid text node URN: ${urn}`, nums[i]);
          }
          if (passage.includes('-') || passage.includes('@')) {
            const p = parseCts(urn);
            if (p.subref) fail(`subreferences cannot identify stored text nodes: ${urn}`, nums[i]);
            // Preserve legacy leaf identifiers containing literal hyphens.
          }
        } else {
          const p = parseCts(urn);
          if (!p.passage) fail(`text node URN must include a passage: ${urn}`, nums[i]);
          if (p.subref) fail(`subreferences cannot identify stored text nodes: ${urn}`, nums[i]);
          text = p.text;
          passage = p.isRange ? urn.slice(urn.lastIndexOf(':') + 1) : p.passage;
          textCache.set(urn.slice(0, colon + 1), text);
        }

        let group = lib.byText.get(text);
        if (!group) {
          group = [];
          lib.byText.set(text, group);
        }
        const node = {
          urn,
          text,
          passage,
          content,
          index: group.length,
          language: lib.catalog.get(text)?.lang || ''
        };
        group.push(node);
        lib.nodes.push(node);
        if (!lib.nodeMap.has(urn)) lib.nodeMap.set(urn, node);
      });
    }
  }

  for (const block of of('citecollections')) {
    for (const { cols, line } of rows(block, 'URN')) {
      context(line, () => {
        if (cols.length < 4 || cols.length > 5) {
          fail(`collection row must have 5 columns, found ${cols.length}`, line);
        }
        const u = parseCite(cols[0]);
        if (u.object || u.property) fail(`invalid collection URN: ${cols[0]}`, line);
        if (lib.collections.has(u.collectionUrn)) fail(`duplicate collection: ${u.collectionUrn}`, line);
        const propertyRef = (ref, role) => {
          if (!ref) return '';
          try {
            const p = parseCite(ref);
            if (!p.property || p.collectionUrn !== u.collectionUrn || p.object) {
              throw new Error('mismatch');
            }
            return ref;
          } catch {
            warn(lib, `Ignored invalid ${role} property ${ref} for collection ${u.collectionUrn}`);
            return '';
          }
        };
        lib.collections.set(u.collectionUrn, {
          urn: u.collectionUrn,
          description: cols[1],
          labelProperty: propertyRef(cols[2], 'labelling') || `${u.collectionUrn.slice(0, -1)}.label:`,
          orderingProperty: propertyRef(cols[3], 'ordering'),
          license: cols[4] || '',
          properties: [],
          objects: []
        });
      });
    }
  }

  for (const block of of('citeproperties')) {
    for (const { cols, line } of rows(block, 'Property')) {
      context(line, () => {
        if (cols.length < 3 || cols.length > 4) {
          fail(`property row must have 3 or 4 columns, found ${cols.length}`, line);
        }
        const u = parseCite(cols[0]);
        if (!u.property || u.object) fail(`invalid property URN: ${cols[0]}`, line);
        const collection = lib.collections.get(u.collectionUrn);
        if (!collection) fail(`property refers to unknown collection: ${cols[0]}`, line);
        if (collection.properties.some(p => p.name === u.property)) {
          fail(`duplicate property: ${cols[0]}`, line);
        }
        const type = PROPERTY_TYPES.get(cols[2].toLowerCase());
        if (!type) fail(`unrecognized property type: ${cols[2]}`, line);
        const authority = cols[3]
          ? split(cols[3], ',').map(item => item.trim()).filter(Boolean)
          : [];
        if (authority.length && type !== 'String') {
          fail(`controlled vocabulary is only allowed for String properties: ${cols[0]}`, line);
        }
        collection.properties.push({
          name: u.property,
          urn: cols[0],
          label: cols[1],
          type,
          authority
        });
      });
    }
  }

  if (of('citedata').some(b => b.lines.length)) {
    if (!of('citecollections').length) fail('citedata requires a citecollections block');
    if (!of('citeproperties').length) fail('citedata requires a citeproperties block');
  }

  function ensureCollection(collectionUrn, header, line) {
    let collection = lib.collections.get(collectionUrn);
    if (collection) return collection;
    warn(lib, `Created undeclared collection ${collectionUrn} from citedata`);
    collection = {
      urn: collectionUrn,
      description: collectionUrn,
      labelProperty: `${collectionUrn.slice(0, -1)}.label:`,
      orderingProperty: '',
      license: '',
      properties: header.map(name => ({
        name,
        urn: `${collectionUrn.slice(0, -1)}.${name}:`,
        label: name,
        type: 'String',
        authority: []
      })),
      objects: []
    };
    lib.collections.set(collectionUrn, collection);
    return collection;
  }

  function citedataDefinitions(collection, header, urnIndex, line) {
    return header.map((h, idx) => {
      if (idx === urnIndex) {
        return collection.properties.find(p => p.name === 'urn') ||
          collection.properties.find(p => p.name.toLowerCase() === 'urn') ||
          collection.properties.find(p => p.name === h) ||
          collection.properties.find(p => p.name.toLowerCase() === h.toLowerCase()) ||
          null;
      }
      const def = collection.properties.find(p => p.name === h) ||
        collection.properties.find(p => p.name.toLowerCase() === h.toLowerCase());
      if (!def) fail(`undefined property '${h}' in collection ${collection.urn}`, line);
      return def;
    });
  }

  for (const block of of('citedata')) {
    if (!block.lines.length) continue;
    const nums = lineNumbers.get(block);
    const header = split(block.lines[0]).map(h => h.trim());
    if (new Set(header.map(h => h.toLowerCase())).size !== header.length) {
      fail('citedata header contains duplicate columns', nums[0]);
    }

    let urnIndex = header.findIndex(h => h.toLowerCase() === 'urn');
    if (urnIndex === -1) {
      const sample = block.lines.slice(1).map(line => dropTrailingEmpty(split(line), header.length));
      urnIndex = sample[0] ? sample[0].findIndex(value => {
        if (!looksLikeUrn(value)) return false;
        try {
          const parsed = parseCite(value);
          return Boolean(parsed.object) && !parsed.isRange;
        } catch {
          return false;
        }
      }) : -1;
      if (urnIndex === -1) fail('citedata header is missing the urn column', nums[0]);
      warn(lib, `citedata header has no urn column; using column ${header[urnIndex]}`);
    }

    const definitionsByCollection = new Map();
    let skippedColumns = 0;
    let skippedInvalid = 0;
    let skippedDuplicate = 0;
    for (let i = 1; i < block.lines.length; i++) {
      const line = nums[i];
      context(line, () => {
        const cols = dropTrailingEmpty(split(block.lines[i]), header.length);
        if (cols.length !== header.length) {
          skippedColumns += 1;
          return;
        }
        let u;
        try {
          u = parseCite(cols[urnIndex]);
        } catch {
          skippedInvalid += 1;
          return;
        }
        if (!u.object || u.isRange) {
          skippedInvalid += 1;
          return;
        }
        const collection = ensureCollection(u.collectionUrn, header, line);
        let definitions = definitionsByCollection.get(collection.urn);
        if (!definitions) {
          definitions = citedataDefinitions(collection, header, urnIndex, nums[0]);
          definitionsByCollection.set(collection.urn, definitions);
        }
        if (lib.objects.has(u.objectUrn)) {
          skippedDuplicate += 1;
          return;
        }

        const values = {};
        for (let j = 0; j < header.length; j++) {
          const def = definitions[j];
          const key = j === urnIndex ? 'urn' : (def?.name || header[j]);
          const value = cols[j];
          if (def && j !== urnIndex) validateValue(lib, value, def, line);
          setValue(values, key, value);
        }
        const object = { urn: u.objectUrn, collection: collection.urn, values };
        collection.objects.push(object);
        lib.objects.set(object.urn, object);
      });
    }
    if (skippedColumns) {
      warn(lib, `Skipped ${skippedColumns} citedata row${skippedColumns === 1 ? '' : 's'} with unexpected column counts`);
    }
    if (skippedInvalid) {
      warn(lib, `Skipped ${skippedInvalid} citedata row${skippedInvalid === 1 ? '' : 's'} with invalid object URNs`);
    }
    if (skippedDuplicate) {
      warn(lib, `Skipped ${skippedDuplicate} duplicate citedata object${skippedDuplicate === 1 ? '' : 's'}`);
    }
  }

  let ordered = false;
  for (const collection of lib.collections.values()) {
    if (!collection.orderingProperty) continue;
    const key = propertyName(collection.orderingProperty);
    collection.objects.sort((a, b) => {
      const av = a.values[key], bv = b.values[key];
      const an = av === undefined || av === '' ? NaN : Number(av);
      const bn = bv === undefined || bv === '' ? NaN : Number(bv);
      if (Number.isNaN(an) && Number.isNaN(bn)) return 0;
      if (Number.isNaN(an)) return 1;
      if (Number.isNaN(bn)) return -1;
      return an - bn;
    });
    ordered = true;
  }
  if (ordered) {
    // Keep the global object map consistent with each collection's ordering.
    const queues = new Map();
    for (const collection of lib.collections.values()) {
      queues.set(collection.urn, { index: 0, objects: collection.objects });
    }
    const sorted = new Map();
    for (const object of lib.objects.values()) {
      const q = queues.get(object.collection);
      const next = q.objects[q.index++];
      sorted.set(next.urn, next);
    }
    lib.objects = sorted;
  }

  const seenRelations = new Set();
  for (const block of of('relations')) {
    const nums = lineNumbers.get(block);
    block.lines.forEach((text, i) => {
      context(nums[i], () => {
        const cols = split(text);
        if (i === 0 && cols.length === 3 &&
            ['urn1', 'subject'].includes(cols[0].toLowerCase())) return;
        if (cols.length !== 3) fail(`relation must have 3 columns, found ${cols.length}`, nums[i]);
        parseUrn(cols[0]);
        parseCite(cols[1]);
        parseUrn(cols[2]);
        const key = JSON.stringify(cols);
        if (!seenRelations.has(key)) {
          seenRelations.add(key);
          lib.relations.push({ urn1: cols[0], relation: cols[1], urn2: cols[2] });
        }
      });
    });
  }

  for (const block of of('citerelationset')) {
    const nums = lineNumbers.get(block);
    let setUrn = '';
    let label = '';
    let header = null;
    block.lines.forEach((text, i) => {
      context(nums[i], () => {
        const cols = split(text).map(value => value.trim());
        if (!header) {
          const key = cols[0]?.toLowerCase();
          if (cols.length === 2 && key === 'urn') {
            setUrn = cols[1];
            return;
          }
          if (cols.length === 2 && key === 'label') {
            label = cols[1];
            return;
          }
          header = cols;
          return;
        }
        const urns = [];
        for (const value of cols) {
          if (!value || !looksLikeUrn(value)) continue;
          urns.push(value);
        }
        if (urns.length < 2) return;
        let verb = setUrn;
        if (verb) {
          try { parseCite(verb); } catch {
            warn(lib, `Relation set URN is not a CITE URN: ${verb}`);
          }
        } else {
          verb = label || 'citerelationset';
        }
        for (let k = 1; k < urns.length; k++) {
          const triple = [urns[0], verb, urns[k]];
          const key = JSON.stringify(triple);
          if (!seenRelations.has(key)) {
            seenRelations.add(key);
            lib.relations.push({ urn1: triple[0], relation: triple[1], urn2: triple[2] });
          }
        }
      });
    });
  }

  for (const block of of('datamodels')) {
    for (const { cols, line } of rows(block, 'Collection')) {
      context(line, () => {
        if (cols.length < 2 || cols.length > 4) {
          fail(`data model row must have 4 columns, found ${cols.length}`, line);
        }
        parseCite(cols[0]);
        parseCite(cols[1]);
        lib.dataModels.push({
          collection: cols[0],
          model: cols[1],
          label: cols[2] || '',
          description: cols[3] || ''
        });
      });
    }
  }

  const ignored = [];
  for (const block of blocks) {
    if (!KNOWN_BLOCKS.has(block.name) && !ignored.includes(block.name)) ignored.push(block.name);
  }
  for (const name of ignored) {
    warn(lib, `Ignored unknown CEX block: #!${name}`);
  }

  return lib;
}

function validateValue(lib, value, def, line) {
  if (value === '') return;
  switch (def.type) {
    case 'CtsUrn':
      try { parseCts(value); } catch {
        warn(lib, `Invalid CTS URN '${value}' for property ${def.name} at line ${line}`);
      }
      break;
    case 'Cite2Urn':
      try { parseCite(value); } catch {
        warn(lib, `Invalid CITE URN '${value}' for property ${def.name} at line ${line}`);
      }
      break;
    case 'Number':
      if (!/^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:[eE][+-]?\d+)?[fFdD]?$/.test(value.trim()) &&
          !['NaN', 'Infinity', '-Infinity', '+Infinity'].includes(value)) {
        fail(`invalid number '${value}' for property ${def.name}`, line);
      }
      break;
    case 'Boolean':
      if (value !== 'true' && value !== 'false') {
        fail(`invalid boolean '${value}' for property ${def.name}`, line);
      }
      break;
    case 'String':
      if (def.authority.length && !def.authority.includes(value)) {
        warn(lib, `Value '${value}' is not in the controlled vocabulary for ${def.name}`);
      }
      break;
  }
}

const indexes = new WeakMap();

function passageIndex(lib, text) {
  let byText = indexes.get(lib);
  if (!byText) {
    byText = new Map();
    indexes.set(lib, byText);
  }
  const nodes = lib.byText.get(text) || [];
  const existing = byText.get(text);
  if (existing && existing.nodes === nodes && existing.length === nodes.length) return existing;

  const passages = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i].passage;
    let list = passages.get(p);
    if (!list) passages.set(p, list = []);
    list.push(i);
    let dot = p.indexOf('.');
    while (dot !== -1) {
      const parent = p.slice(0, dot);
      list = passages.get(parent);
      if (!list) passages.set(parent, list = []);
      list.push(i);
      dot = p.indexOf('.', dot + 1);
    }
  }
  const index = { nodes, length: nodes.length, passages };
  byText.set(text, index);
  return index;
}

function matchingTexts(lib, q) {
  // As in Corpus.containedNodes, a concrete version or exemplar selects only itself.
  if (q.version) {
    return lib.byText.has(q.text) ? [q.text] : [];
  }
  const result = [];
  for (const text of lib.byText.keys()) {
    if (text === q.text || ctsWorkContains(q, cachedText(lib, text))) result.push(text);
  }
  return result;
}

const textParses = new WeakMap();
function cachedText(lib, text) {
  let cache = textParses.get(lib);
  if (!cache) textParses.set(lib, cache = new Map());
  let p = cache.get(text);
  if (!p) cache.set(text, p = parseCts(text));
  return p;
}

function selectText(lib, text, q) {
  const nodes = lib.byText.get(text);
  if (!nodes) return [];
  if (!q.passage) return nodes.slice();

  const index = passageIndex(lib, text);
  const exactLiteral = index.passages.get(q.passage);
  if (!q.isRange) {
    return exactLiteral ? exactLiteral.map(i => nodes[i]) : [];
  }

  // A legacy stored citation may contain a literal hyphen.
  if (exactLiteral && !q.startSubref && !q.endSubref) {
    return exactLiteral.map(i => nodes[i]);
  }

  const starts = index.passages.get(q.rangeStart);
  const ends = index.passages.get(q.rangeEnd);
  if (starts?.length && ends?.length) {
    const first = starts[0];
    const last = ends[ends.length - 1];
    return first <= last ? nodes.slice(first, last + 1) : [];
  }

  // If an endpoint is absent, select citations that fall within the range.
  const localQuery = { ...q, ...cachedText(lib, text), passage: q.passage,
    isRange: true, rangeStart: q.rangeStart, rangeEnd: q.rangeEnd,
    raw: q.raw, subref: q.subref };
  const base = cachedText(lib, text);
  const result = [];
  for (const node of nodes) {
    const n = {
      ...base,
      raw: node.urn,
      passage: node.passage,
      subref: '',
      isRange: false,
      rangeStart: '',
      rangeEnd: ''
    };
    if (ctsContains(localQuery, n)) result.push(node);
  }
  return result;
}

function select(lib, q) {
  const texts = matchingTexts(lib, q);
  if (texts.length === 1) return selectText(lib, texts[0], q);
  const result = [];
  for (const text of texts) {
    for (const node of selectText(lib, text, q)) result.push(node);
  }
  return result;
}

export function getPassages(lib, urn, { filter } = {}) {
  const q = parseCts(urn);
  let result = select(lib, q);
  if (filter) result = result.filter(filter);

  if (!q.startSubref && !q.endSubref && !q.subref) return result;

  if (!q.isRange) {
    return result.map(node => ({ ...node, content: extractSubref(node.content, q.subref) }));
  }

  // Apply range boundaries independently within each text.
  const bounds = new Map();
  result.forEach((node, i) => {
    const b = bounds.get(node.text);
    if (b) b.last = i;
    else bounds.set(node.text, { first: i, last: i });
  });

  return result.map((node, i) => {
    const b = bounds.get(node.text);
    let content = node.content;
    let start = 0;
    let end = content.length;

    if (i === b.first && q.startSubref) {
      const sb = subrefBounds(content, q.startSubref);
      if (!sb) return { ...node, content: '' };
      start = sb.start;
    }
    if (i === b.last && q.endSubref) {
      const eb = subrefBounds(content, q.endSubref);
      if (!eb) return { ...node, content: '' };
      end = eb.end;
    }
    if (start !== 0 || end !== content.length) {
      content = start <= end ? content.slice(start, end) : '';
    }
    return { ...node, content };
  });
}

export function textLabel(lib, urn) {
  const q = parseCts(urn);
  let entry = lib.catalog.get(q.text);
  if (!entry) {
    for (const candidate of lib.catalog.values()) {
      if (ctsWorkContains(q.text, candidate.urn)) {
        entry = candidate;
        break;
      }
    }
  }
  if (!entry) return q.raw;

  let label;
  if (!q.textGroup) {
    label = q.namespace;
  } else if (!q.work) {
    label = entry.groupName;
  } else {
    label = `${entry.groupName}, ${entry.workTitle}`;
    if (q.version && entry.versionLabel) {
      label += q.exemplar && entry.exemplarLabel
        ? ` (${entry.versionLabel}: ${entry.exemplarLabel})`
        : ` (${entry.versionLabel})`;
    }
  }
  if (q.passage) {
    const suffix = q.raw.split(':')[4] || q.passage;
    label += ` ${suffix}`;
  }
  return label;
}

export function objectLabel(lib, objectOrUrn) {
  if (!objectOrUrn) return '';
  let object = typeof objectOrUrn === 'object' ? objectOrUrn : null;
  let parsed;
  if (!object) {
    parsed = parseCite(objectOrUrn);
    object = lib.objects.get(parsed.objectUrn);
    if (!object) {
      if (!parsed.object) {
        const collection = lib.collections.get(parsed.collectionUrn);
        if (collection) return collection.description;
      }
      return objectOrUrn;
    }
  }
  const collection = lib.collections.get(object.collection);
  const key = collection ? propertyName(collection.labelProperty) : 'label';
  const value = object.values?.[key || 'label'];
  return value !== undefined && value !== '' ? String(value) : object.urn;
}

export function adjacentPassage(lib, urn, direction) {
  if (direction !== -1 && direction !== 1) {
    throw new Error('Direction must be -1 (previous) or 1 (next)');
  }
  const q = parseCts(urn);
  if (!q.version) {
    throw new Error(`Adjacent passages require a version- or exemplar-level URN: ${q.raw}`);
  }
  const nodes = lib.byText.get(q.text);
  if (!nodes || !nodes.length) return null;
  const selected = selectText(lib, q.text, q);
  if (!selected.length) return null;

  const size = selected.length;
  let adjacent;
  if (direction === 1) {
    const start = selected[selected.length - 1].index + 1;
    adjacent = nodes.slice(start, Math.min(nodes.length, start + size));
  } else {
    const end = selected[0].index;
    adjacent = nodes.slice(Math.max(0, end - size), end);
  }
  if (!adjacent.length) return null;
  if (adjacent.length === 1) return adjacent[0].urn;
  return `${adjacent[0].urn}-${adjacent[adjacent.length - 1].passage}`;
}

function modelMatches(modelUrn, modelName) {
  if (!modelName) return false;
  const model = parseCite(modelUrn);
  let wanted = String(modelName);
  if (wanted.startsWith('urn:cite2:')) {
    const p = parseCite(wanted);
    wanted = p.object;
  }
  if (model.object === wanted) return true;
  // The original application uses extensions_text for extended text properties.
  return (wanted === 'extendedtextmodel' && model.object === 'extensions_text') ||
         (wanted === 'extensions_text' && model.object === 'extendedtextmodel');
}

export function collectionsForModel(lib, modelName) {
  const result = [];
  const seen = new Set();
  for (const dm of lib.dataModels || []) {
    if (!modelMatches(dm.model, modelName)) continue;
    const target = parseCite(dm.collection);
    for (const collection of lib.collections.values()) {
      if (seen.has(collection.urn)) continue;
      const c = parseCite(collection.urn);
      if (c.namespace === target.namespace && c.collection === target.collection &&
          (!target.version || c.version === target.version)) {
        seen.add(collection.urn);
        result.push(collection);
      }
    }
  }
  return result;
}

export function hasModel(lib, collectionOrObjectUrn, modelName) {
  const value = collectionOrObjectUrn && typeof collectionOrObjectUrn === 'object'
    ? collectionOrObjectUrn.urn
    : collectionOrObjectUrn;
  const u = parseCite(value);
  return (lib.dataModels || []).some(dm => {
    if (!modelMatches(dm.model, modelName)) return false;
    const c = parseCite(dm.collection);
    if (c.namespace !== u.namespace || c.collection !== u.collection) return false;
    if (c.version && u.version && c.version !== u.version) return false;
    if (c.property && u.property && c.property !== u.property) return false;
    return true;
  });
}

export function getObjects(lib, urn) {
  const q = parseCite(urn);
  const result = [];
  for (const collection of lib.collections.values()) {
    const c = parseCite(collection.urn);
    if (c.namespace !== q.namespace || c.collection !== q.collection) continue;
    if (q.version && c.version !== q.version) continue;
    if (!q.object) {
      for (const obj of collection.objects) result.push(obj);
    } else if (q.isRange) {
      const a = collection.objects.findIndex(o => o.urn === c.collectionUrn + q.rangeStart);
      const b = collection.objects.findIndex(o => o.urn === c.collectionUrn + q.rangeEnd);
      if (a !== -1 && b !== -1 && a <= b) {
        for (let i = a; i <= b; i++) result.push(collection.objects[i]);
      }
    } else {
      const obj = lib.objects.get(c.collectionUrn + q.object);
      if (obj) result.push(obj);
    }
  }
  return result;
}

export function getObject(lib, urn) {
  return lib.objects.get(baseCite(urn)) || null;
}

export function getRelations(lib, urn, relation = null) {
  const q = parseUrn(urn);
  const matches = value => {
    if (value === urn) return true;
    let p;
    try { p = parseUrn(value); } catch { return false; }
    if (p.kind !== q.kind) return false;
    if (q.kind === 'cts') return ctsContains(q, p) || ctsContains(p, q);
    return p.namespace === q.namespace && p.collection === q.collection &&
      (!p.version || !q.version || p.version === q.version) &&
      (!p.object || !q.object || p.object === q.object);
  };
  return lib.relations.filter(r =>
    (!relation || r.relation === relation) && (matches(r.urn1) || matches(r.urn2))
  );
}

export function serializeCex(lib) {
  const out = [];
  const block = (name, lines) => {
    out.push(`#!${name}`, ...lines, '');
  };

  block('cexversion', [lib.version || '3.0.1']);
  const metadata = [
    encodeRow(['name', lib.name]),
    encodeRow(['urn', lib.urn]),
    encodeRow(['license', lib.license])
  ];
  for (const ns of lib.namespaces || []) {
    metadata.push(encodeRow(['namespace', ns.abbreviation, ns.uri]));
  }
  block('citelibrary', metadata);

  if (lib.dataModels?.length) {
    block('datamodels', [
      'Collection#Model#Label#Description',
      ...lib.dataModels.map(d => encodeRow([d.collection, d.model, d.label, d.description]))
    ]);
  }

  if (lib.catalog?.size) {
    block('ctscatalog', [
      'urn#citationScheme#groupName#workTitle#versionLabel#exemplarLabel#online#lang',
      ...[...lib.catalog.values()].map(c => {
        const row = [
          c.urn, c.citationScheme, c.groupName, c.workTitle,
          c.versionLabel, c.exemplarLabel, String(Boolean(c.online))
        ];
        if (c.lang) row.push(c.lang);
        return encodeRow(row);
      })
    ]);
  }

  if (lib.nodes?.length) {
    let chunk = [];
    let text = null;
    for (const node of lib.nodes) {
      if (chunk.length && node.text !== text) {
        block('ctsdata', chunk);
        chunk = [];
      }
      text = node.text;
      chunk.push(encodeRow([node.urn, node.content]));
    }
    if (chunk.length) block('ctsdata', chunk);
  }

  if (lib.collections?.size) {
    block('citecollections', [
      'URN#Description#Labelling property#Ordering property#License',
      ...[...lib.collections.values()].map(c =>
        encodeRow([c.urn, c.description, c.labelProperty, c.orderingProperty, c.license]))
    ]);

    for (const c of lib.collections.values()) {
      if (c.properties.length) {
        block('citeproperties', [
          'Property#Label#Type#Authority list',
          ...c.properties.map(p => {
            const authority = Array.isArray(p.authority)
              ? p.authority.map((a, i, arr) => encodeField(a, ',', i === arr.length - 1)).join(',')
              : (p.authority || '');
            return encodeRow([p.urn, p.label, p.type, authority]);
          })
        ]);
      }
      if (c.objects.length) {
        const headers = ['urn'];
        const seen = new Set(headers);
        for (const p of c.properties) {
          if (!seen.has(p.name)) {
            seen.add(p.name);
            headers.push(p.name);
          }
        }
        for (const o of c.objects) {
          for (const key of Object.keys(o.values)) {
            if (!seen.has(key)) {
              seen.add(key);
              headers.push(key);
            }
          }
        }
        block('citedata', [
          encodeRow(headers),
          ...c.objects.map(o => encodeRow(headers.map(h =>
            h === 'urn' ? o.urn : (o.values[h] ?? ''))))
        ]);
      }
    }
  }

  if (lib.relations?.length) {
    block('relations', lib.relations.map(r => encodeRow([r.urn1, r.relation, r.urn2])));
  }

  for (const b of lib.blocks || []) {
    if (!KNOWN_BLOCKS.has(b.name)) block(b.name, b.lines);
  }

  return out.join('\n');
}
