// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseCts, parseCite, parseUrn, isUrn, ctsContains, ctsOverlaps,
  citeMatches, baseCite, extractSubref
} from '../src/urn.js';
import {
  parseCex, getPassages, textLabel, objectLabel, adjacentPassage,
  serializeCex, collectionsForModel, hasModel, getObjects
} from '../src/cex.js';

const T = 'urn:cts:greekLit:tlg0016.tlg001.grc:';
const C = 'urn:cite2:demo:items.v1:';

const fixture = `#!cexversion
3.0
#!citelibrary
name#Test library
urn#urn:cite2:demo:library.v1:test
license#CC0
namespace#demo#https://example.org/demo

// comment
#!ctscatalog
urn#citationScheme#groupName#workTitle#versionLabel#exemplarLabel#online#lang
${T}#book/section/line#Herodotus#Histories#Greek##true#grc
#!ctscatalog
urn#citationScheme#groupName#workTitle#versionLabel#exemplarLabel#online#lang
urn:cts:greekLit:tlg0016.tlg001.grc.tokens:#book/section/line#Herodotus#Histories#Greek#Tokens#true#grc
urn:cts:greekLit:tlg0016.tlg001.eng:#book/section/line#Herodotus#Histories#English##false#eng

#!ctsdata
${T}1.1.1#The sea and the sea
${T}1.1.2#second passage
${T}1.2.1#third passage
${T}2.1.1#fourth passage
${T}2.1.2#fifth \\# passage
urn:cts:greekLit:tlg0016.tlg001.grc.tokens:1.1.1#The
urn:cts:greekLit:tlg0016.tlg001.eng:1.1.1#English text

#!citecollections
URN#Description#Labelling property#Ordering property#License
${C}#Items#urn:cite2:demo:items.v1.title:#urn:cite2:demo:items.v1.seq:#CC0
#!citeproperties
Property#Label#Type#Authority list
urn:cite2:demo:items.v1.urn:#URN#Cite2Urn#
urn:cite2:demo:items.v1.title:#Title#String#
urn:cite2:demo:items.v1.seq:#Sequence#Number#
urn:cite2:demo:items.v1.kind:#Kind#String#image,text
#!citedata
seq#urn#title#kind
10#${C}b#Second#image
2#${C}a#First#text
20#${C}c#Third#image

#!relations
${T}1.1.1#urn:cite2:demo:verbs.v1:illustrates#${C}a

#!datamodels
Collection#Model#Label#Description
${C}#urn:cite2:cite:datamodels.v1:imagemodel#Images#Image model

#!custom
anything#preserved
`;

test('parse CTS URNs at every level', () => {
  const p = parseCts(`${T}1.2@3`);
  assert.deepEqual(
    [p.kind, p.namespace, p.textGroup, p.work, p.version, p.exemplar, p.passage, p.subref],
    ['cts', 'greekLit', 'tlg0016', 'tlg001', 'grc', '', '1.2', '3']
  );
  assert.equal(p.text, T);
  assert.equal(p.workUrn, 'urn:cts:greekLit:tlg0016.tlg001:');
  assert.equal(p.isRange, false);
  assert.equal(parseCts('urn:cts:greekLit:tlg0016:').work, '');
  assert.equal(parseCts('urn:cts:greekLit::').textGroup, '');
  assert.equal(parseCts('urn:cts:greekLit:g.w.v.e:').exemplar, 'e');

  const r = parseCts(`${T}1.1@sea-1.2@second`);
  assert.equal(r.isRange, true);
  assert.equal(r.passage, '1.1-1.2');
  assert.equal(r.startSubref, 'sea');
  assert.equal(r.endSubref, 'second');
  assert.equal(parseCts(`${T}1.1@1-3`).subref, '1-3');
  assert.equal(parseCts(`${T}1.1@1-3`).isRange, false);
});

test('parse CITE URNs and dispatch', () => {
  const raw = 'urn:cite2:demo:items.v1.title:a@0.1,0.2,0.3,0.4';
  const p = parseCite(raw);
  assert.deepEqual(
    [p.kind, p.namespace, p.collection, p.version, p.property, p.object, p.extension],
    ['cite', 'demo', 'items', 'v1', 'title', 'a', '0.1,0.2,0.3,0.4']
  );
  assert.equal(p.collectionUrn, C);
  assert.equal(p.objectUrn, `${C}a`);
  assert.equal(baseCite(raw), `${C}a`);
  assert.equal(baseCite('urn:cite2:demo:items.v1.title:'), C);
  assert.equal(parseCite('urn:cite2:demo:items:').version, '');
  assert.equal(parseCite(`${C}a-c`).isRange, true);
  assert.equal(parseUrn(T).kind, 'cts');
  assert.equal(parseUrn(C).kind, 'cite');
  assert.equal(isUrn(C), true);
  assert.equal(isUrn('hello'), false);
  assert.equal(isUrn(null), false);
});

test('reject invalid URNs', () => {
  for (const value of [
    '', null, 3, 'urn:cts:', 'urn:cts:ns:g', 'urn:cts:ns:g..w:',
    'urn:cts:ns:a.b.c.d.e:', `${T}.1`, `${T}1.`, `${T}1-2-3`,
    `${T}1-`, `${T}1@`, `${T}1:2`
  ]) {
    assert.throws(() => parseCts(value), /Invalid/, String(value));
  }
  for (const value of [
    '', 'urn:cite2:demo:items', 'urn:cite2::items:', 'urn:cite2:demo:a.b.c.d:',
    'urn:cite2:demo:a..b:', `${C}a@`, `${C}a-b-c`, `${C}a-`
  ]) {
    assert.throws(() => parseCite(value), /Invalid/, value);
  }
  assert.throws(() => parseUrn('urn:isbn:123'), /Invalid URN/);
});

test('CTS containment and overlap', () => {
  const node = 'urn:cts:greekLit:tlg0016.tlg001.grc.tokens:2.1.1';
  for (const q of [
    'urn:cts:greekLit::', 'urn:cts:greekLit:tlg0016:',
    'urn:cts:greekLit:tlg0016.tlg001:', T,
    'urn:cts:greekLit:tlg0016.tlg001.grc.tokens:',
    `${T}2`, `${T}2.1`, `${T}1.2-2.1`, `${T}2.1.1@1`
  ]) assert.equal(ctsContains(q, node), true, q);

  assert.equal(ctsContains(`${T}2.1`, `${T}2`), false);
  assert.equal(ctsContains(`${T}2`, `${T}20`), false);
  assert.equal(ctsContains(node, `${T}2.1.1`), false);
  assert.equal(ctsContains('urn:cts:latinLit:tlg0016:', node), false);
  assert.equal(ctsContains(`${T}1.2-2.1`, `${T}2.2`), false);
  assert.equal(ctsContains(`${T}1.2-2.1`, `${T}2`), false);
  assert.equal(ctsContains(`${T}2-10`, `${T}9`), true);
  assert.equal(ctsContains(`${T}3-1`, `${T}2`), false);

  assert.equal(ctsOverlaps(`${T}1-3`, `${T}3-4`), true);
  assert.equal(ctsOverlaps(`${T}1-3`, `${T}4-5`), false);
  assert.equal(ctsOverlaps(`${T}1`, `${T}1.1`), true);
  assert.equal(ctsOverlaps(`${T}1.1`, `${T}1`), true);
  assert.equal(ctsOverlaps(`${T}1-3`, 'urn:cts:greekLit:tlg0016.tlg001.eng:2'), false);
  assert.equal(ctsOverlaps(`${T}1-3`, 'urn:cts:greekLit:tlg0016.tlg001:2'), true);
});

test('CITE matching', () => {
  assert.equal(citeMatches(C, `${C}a`), true);
  assert.equal(citeMatches('urn:cite2:demo:items:', `${C}a`), true);
  assert.equal(citeMatches('urn:cite2:demo:items.v1.title:a@1,2', `${C}a`), true);
  assert.equal(citeMatches(`${C}a`, `${C}b`), false);
  assert.equal(citeMatches(`${C}a`, C), false);
  assert.equal(citeMatches(C, 'urn:cite2:other:items.v1:a'), false);
  assert.equal(citeMatches(C, 'urn:cite2:demo:items.v2:a'), false);
});

test('extract CTS subreferences', () => {
  const text = '  The sea and the sea. ';
  assert.equal(extractSubref(text, '1'), 'The');
  assert.equal(extractSubref(text, '@2-4'), 'sea and the');
  assert.equal(extractSubref(text, 'sea'), 'sea');
  assert.equal(extractSubref(text, 'sea[2]'), 'sea');
  assert.equal(extractSubref('one two one two', 'two[2]'), 'two');
  assert.equal(extractSubref('alpha beta gamma', 'beta'), 'beta');
  assert.equal(extractSubref(text, 'missing'), '');
  assert.equal(extractSubref(text, '99'), '');
  assert.equal(extractSubref(text, ''), text);
  assert.throws(() => extractSubref(text, '0'), /Invalid/);
  assert.throws(() => extractSubref(text, '3-1'), /Invalid/);
});

test('parse CEX metadata, catalogs, collections, and relations', () => {
  const lib = parseCex('\uFEFF' + fixture.replace(/\n/g, '\r\n'));
  assert.equal(lib.name, 'Test library');
  assert.equal(lib.license, 'CC0');
  assert.deepEqual(lib.namespaces, [{ abbreviation: 'demo', uri: 'https://example.org/demo' }]);
  assert.equal(lib.catalog.size, 3);
  assert.equal(lib.catalog.get('urn:cts:greekLit:tlg0016.tlg001.eng:').online, false);
  assert.equal(lib.nodes.length, 7);
  assert.equal(lib.byText.get(T).length, 5);
  assert.deepEqual(lib.nodeMap.get(`${T}1.1.2`), {
    urn: `${T}1.1.2`, text: T, passage: '1.1.2', content: 'second passage',
    index: 1, language: 'grc'
  });
  assert.equal(lib.nodeMap.get(`${T}2.1.2`).content, 'fifth # passage');

  const collection = lib.collections.get(C);
  assert.deepEqual(collection.properties[3].authority, ['image', 'text']);
  assert.deepEqual(collection.objects.map(o => o.urn), [`${C}a`, `${C}b`, `${C}c`]);
  assert.equal(lib.objects.get(`${C}a`).collection, C);
  assert.equal(lib.objects.get(`${C}a`).values.seq, '2');
  assert.deepEqual(getObjects(lib, `${C}a-b`).map(o => o.urn), [`${C}a`, `${C}b`]);
  assert.deepEqual(lib.relations, [{
    urn1: `${T}1.1.1`,
    relation: 'urn:cite2:demo:verbs.v1:illustrates',
    urn2: `${C}a`
  }]);
  assert.deepEqual(lib.blocks.find(b => b.name === 'custom'), {
    name: 'custom', lines: ['anything#preserved']
  });
});

test('query passages, filters, and subreferences', () => {
  const lib = parseCex(fixture);
  const refs = urn => getPassages(lib, urn).map(n => n.passage);
  assert.deepEqual(refs(`${T}1`), ['1.1.1', '1.1.2', '1.2.1']);
  assert.deepEqual(refs(`${T}1.1.2-2.1`), ['1.1.2', '1.2.1', '2.1.1', '2.1.2']);
  assert.deepEqual(refs(`${T}2-1`), []);
  assert.deepEqual(refs(`${T}9`), []);
  assert.equal(getPassages(lib, 'urn:cts:greekLit:tlg0016.tlg001:1.1.1').length, 3);
  assert.equal(getPassages(lib, 'urn:cts:greekLit::').length, 7);
  assert.deepEqual(
    getPassages(lib, `${T}1`, { filter: n => n.content.includes('third') }).map(n => n.passage),
    ['1.2.1']
  );

  const sub = getPassages(lib, `${T}1.1.1@2-3`);
  assert.equal(sub[0].content, 'sea and');
  assert.notEqual(sub[0], lib.nodeMap.get(`${T}1.1.1`));
  assert.equal(lib.nodeMap.get(`${T}1.1.1`).content, 'The sea and the sea');

  assert.deepEqual(
    getPassages(lib, `${T}1.1.1@and-1.2.1@third`).map(n => n.content),
    ['and the sea', 'second passage', 'third']
  );
});

test('labels, navigation, and data models', () => {
  const lib = parseCex(fixture);
  assert.equal(textLabel(lib, T), 'Herodotus, Histories (Greek)');
  assert.equal(
    textLabel(lib, 'urn:cts:greekLit:tlg0016.tlg001.grc.tokens:'),
    'Herodotus, Histories (Greek: Tokens)'
  );
  assert.equal(textLabel(lib, 'urn:cts:greekLit:tlg0016:'), 'Herodotus');
  assert.equal(textLabel(lib, 'urn:cts:greekLit:tlg0016.tlg001:'), 'Herodotus, Histories');
  assert.equal(textLabel(lib, `${T}1.1`), 'Herodotus, Histories (Greek) 1.1');
  assert.equal(textLabel(lib, 'urn:cts:other:g.w:'), 'urn:cts:other:g.w:');

  assert.equal(objectLabel(lib, `${C}a`), 'First');
  assert.equal(objectLabel(lib, lib.objects.get(`${C}b`)), 'Second');
  assert.equal(objectLabel(lib, 'urn:cite2:demo:items.v1.title:c'), 'Third');

  assert.equal(adjacentPassage(lib, `${T}1.1.1`, -1), null);
  assert.equal(adjacentPassage(lib, `${T}1.1.1`, 1), `${T}1.1.2`);
  assert.equal(adjacentPassage(lib, `${T}1.1`, 1), `${T}1.2.1-2.1.1`);
  assert.equal(adjacentPassage(lib, `${T}1.2.1`, -1), `${T}1.1.2`);
  assert.equal(adjacentPassage(lib, `${T}2`, 1), null);
  assert.equal(adjacentPassage(lib, `${T}2.1.1`, -1), `${T}1.2.1`);
  assert.equal(adjacentPassage(lib, `${T}9`, 1), null);
  assert.throws(() => adjacentPassage(lib, T, 0), /Direction/);

  assert.deepEqual(collectionsForModel(lib, 'imagemodel'), [lib.collections.get(C)]);
  assert.deepEqual(collectionsForModel(lib, 'dsemodel'), []);
  assert.equal(hasModel(lib, C, 'imagemodel'), true);
  assert.equal(hasModel(lib, `${C}a`, 'imagemodel'), true);
  assert.equal(hasModel(lib, `${C}a`, 'binaryimg'), false);
});

function snapshot(lib) {
  return {
    name: lib.name,
    urn: lib.urn,
    license: lib.license,
    namespaces: lib.namespaces,
    catalog: [...lib.catalog],
    nodes: lib.nodes,
    collections: [...lib.collections],
    objects: [...lib.objects],
    relations: lib.relations,
    dataModels: lib.dataModels
  };
}

test('serialize and reparse CEX, including escaped characters', () => {
  const lib = parseCex(fixture);
  assert.deepEqual(snapshot(parseCex(serializeCex(lib))), snapshot(lib));
  assert.match(serializeCex(lib), /#!custom\nanything#preserved/);

  lib.nodes[0].content = 'back\\slash \\# and # and trailing\\';
  lib.nodes[1].content = '';
  lib.nodes[2].content = 'trailing\\';
  lib.collections.get(C).properties[3].authority = ['image', 'text', 'a,b'];
  lib.nodes[3].content = 'double\\\\';
  const again = parseCex(serializeCex(lib));
  assert.deepEqual(again.nodes.map(n => n.content), lib.nodes.map(n => n.content));
  assert.deepEqual(again.collections.get(C).properties[3].authority, ['image', 'text', 'a,b']);
});

test('report invalid CEX', () => {
  const meta = `#!citelibrary
name#Test
urn#urn:cite2:demo:library.v1:test
license#CC0
`;
  assert.throws(() => parseCex(''), /Invalid CEX/);
  assert.throws(() => parseCex(null), /Invalid CEX/);
  assert.equal(parseCex('#!ctsdata\n').nodes.length, 0);
  assert.throws(() => parseCex(meta + '#!ctsdata\nbad#text\n'), /Invalid CEX at line/);
  assert.throws(() => parseCex(meta + `#!ctsdata\n${T}1#a#b\n`), /too many columns/);
  assert.throws(() => parseCex(meta + '#!ctscatalog\nurn#citationScheme\n' + T + '#book\n'), /too few columns/);
  assert.throws(() => parseCex(meta + '#!relations\na#b#c\n'), /Invalid CEX/);
  assert.throws(() => parseCex(fixture.replace('2#urn:cite2:demo:items.v1:a', 'x#urn:cite2:demo:items.v1:a')), /invalid number/);
  assert.equal(
    parseCex(fixture.replace('#First#text', '#First#other')).warnings.some(w => /controlled vocabulary/.test(w)),
    true
  );
  assert.equal(
    parseCex(fixture.replace(`${C}c#`, `${C}a#`)).warnings.some(w => /duplicate citedata object/.test(w)),
    true
  );
});

test('read the default sample library', () => {
  const local = new URL('../samples/herodotus-papyrus.cex', import.meta.url);
  const path = fs.existsSync(local) ? local : '/tmp/research/default.cex';
  const lib = parseCex(fs.readFileSync(path, 'utf8'));
  assert.equal(lib.catalog.size, 5);
  assert.equal(lib.nodes.length, 611);
  assert.equal(lib.collections.size, 5);
  assert.equal(lib.objects.size, 14);
  assert.equal(getPassages(lib, `${T}8.22`).length, 1);
  assert.equal(adjacentPassage(lib, `${T}8.22`, 1), `${T}8.23`);
  assert.equal(collectionsForModel(lib, 'dsemodel')[0].urn, 'urn:cite2:fufolio:poxy2099_dse.v1:');
  assert.equal(
    objectLabel(lib, 'urn:cite2:fufolio:papyri.2018a:POxy0017n2099a01'),
    'P.Oxy 2099. A fragment of Herodotus 8 (2nd Century CE).'
  );
  const again = parseCex(serializeCex(lib));
  assert.deepEqual(snapshot({ ...again, objects: lib.objects }), snapshot(lib));
  assert.deepEqual(
    [...again.objects.keys()].sort(),
    [...lib.objects.keys()].sort()
  );
  for (const [urn, object] of lib.objects) {
    assert.deepEqual(again.objects.get(urn), object);
  }
});

const largePath = '/tmp/research/CITE-App/src/main/resources/million.cex';
test('read and query the large legacy corpus', { skip: !fs.existsSync(largePath) }, () => {
  const start = performance.now();
  const lib = parseCex(fs.readFileSync(largePath, 'utf8'));
  assert.equal(lib.nodes.length, 43327);
  assert.equal(lib.catalog.size, 9);
  assert.equal(lib.byText.size, 9);
  assert.equal(lib.catalog.get(T).lang, '');

  const passage = getPassages(lib, `${T}1.1-1.3`);
  assert.deepEqual(passage.map(n => n.passage), ['1.1', '1.2', '1.3']);
  assert.equal(adjacentPassage(lib, `${T}1.1`, 1), `${T}1.2`);

  const latin = 'urn:cts:latinLit:phi0474.phi052.omar:';
  assert.equal(getPassages(lib, `${latin}13.13-14.1`).length, 1);
  assert.equal(getPassages(lib, `${latin}13.13-14`).length, 4);
  assert.equal(getPassages(lib, 'urn:cts:latinLit:phi1038.phi001.omar:1.1(ext)').length, 4);

  for (let i = 0; i < 100; i++) getPassages(lib, `${T}1.${i + 1}`);
  const again = parseCex(serializeCex(lib));
  assert.equal(again.nodes.length, lib.nodes.length);
  assert.equal(again.nodes.at(-1).content, lib.nodes.at(-1).content);
  assert.ok(performance.now() - start < 15000, 'large corpus should process efficiently');
});
