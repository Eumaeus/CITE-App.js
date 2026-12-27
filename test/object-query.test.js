// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCex } from '../src/cex.js';
import {
  resolveObjects, queryObjects, controlledVocabulary, describeQuery,
  textExtension, roiFromUrn, roisForImage, findRelations, imageImplementations
} from '../src/object-query.js';

const C = 'urn:cite2:test:items.v1:';
const IMG = 'urn:cite2:test:images.v1:img1';
const T = 'urn:cts:test:author.work.v1:';

const cex = `#!cexversion
3.0
#!citelibrary
name#Test library
urn#urn:cite2:test:library.v1:one
license#Public domain
#!datamodels
Collection#Model#Label#Description
urn:cite2:test:images.v1:#urn:cite2:cite:datamodels.v1:imagemodel#Images#
urn:cite2:test:binary.v1:#urn:cite2:cite:datamodels.v1:binaryimg#Binary#
urn:cite2:test:dse.v1:#urn:cite2:cite:datamodels.v1:dsemodel#DSE#
urn:cite2:test:ext.v1:#urn:cite2:cite:datamodels.v1:extensions_text#Extensions#
#!citecollections
URN#Description#Labelling property#Ordering property#License
${C}#Items#urn:cite2:test:items.v1.label:#urn:cite2:test:items.v1.seq:#Public domain
urn:cite2:test:images.v1:#Images#urn:cite2:test:images.v1.label:##Public domain
urn:cite2:test:binary.v1:#Binary#urn:cite2:test:binary.v1.label:##Public domain
urn:cite2:test:dse.v1:#DSE#urn:cite2:test:dse.v1.label:##Public domain
urn:cite2:test:ext.v1:#Extensions#urn:cite2:test:ext.v1.label:##Public domain
#!citeproperties
Property#Label#Type#Authority list
urn:cite2:test:items.v1.urn:#URN#Cite2Urn#
urn:cite2:test:items.v1.label:#Label#String#
urn:cite2:test:items.v1.seq:#Sequence#Number#
urn:cite2:test:items.v1.text:#Text#String#
urn:cite2:test:items.v1.kind:#Kind#String#recto,verso
urn:cite2:test:items.v1.flag:#Flag#Boolean#
urn:cite2:test:items.v1.passage:#Passage#CtsUrn#
urn:cite2:test:items.v1.image:#Image#Cite2Urn#
#!citedata
urn#label#seq#text#kind#flag#passage#image
${C}c#Gamma#3#Third entry#recto#false#${T}2.1#${IMG}
${C}a#Alpha#1#First entry#recto#true#${T}1.1#${IMG}@0.1,0.2,0.3,0.4
${C}b#Beta#2#Second (literal) entry#verso#false#${T}1.2#
#!citeproperties
Property#Label#Type#Authority list
urn:cite2:test:images.v1.urn:#URN#Cite2Urn#
urn:cite2:test:images.v1.label:#Label#String#
#!citedata
urn#label
${IMG}#Image
#!citeproperties
Property#Label#Type#Authority list
urn:cite2:test:binary.v1.urn:#URN#Cite2Urn#
urn:cite2:test:binary.v1.label:#Label#String#
urn:cite2:test:binary.v1.collection:#Collection#Cite2Urn#
urn:cite2:test:binary.v1.protocol:#Protocol#String#
#!citedata
urn#label#collection#protocol
urn:cite2:test:binary.v1:b1#Binary#urn:cite2:test:images.v1:#localDeepZoom
#!citeproperties
Property#Label#Type#Authority list
urn:cite2:test:dse.v1.urn:#URN#Cite2Urn#
urn:cite2:test:dse.v1.label:#Label#String#
urn:cite2:test:dse.v1.passage:#Passage#CtsUrn#
urn:cite2:test:dse.v1.imageroi:#Image#Cite2Urn#
urn:cite2:test:dse.v1.surface:#Surface#Cite2Urn#
#!citedata
urn#label#passage#imageroi#surface
urn:cite2:test:dse.v1:d1#DSE#${T}1.1#${IMG}@0.1,0.2,0.3,0.4#${C}a
#!citeproperties
Property#Label#Type#Authority list
urn:cite2:test:ext.v1.urn:#URN#Cite2Urn#
urn:cite2:test:ext.v1.label:#Label#String#
urn:cite2:test:ext.v1.propertyurn:#Property#Cite2Urn#
urn:cite2:test:ext.v1.extendedtype:#Type#String#
#!citedata
urn#label#propertyurn#extendedtype
urn:cite2:test:ext.v1:e1#Markdown#urn:cite2:test:items.v1.text:a#markdown
urn:cite2:test:ext.v1:e2#TEI#urn:cite2:test:images.v1.label:#teixml
#!relations
${C}c#urn:cite2:cite:verbs.v1:commentsOn#${T}1.1
${C}a#urn:cite2:cite:verbs.v1:illustrates#${IMG}@0.1,0.2,0.3,0.4
${C}b#urn:cite2:cite:verbs.v1:commentsOn#${C}a
`;

const lib = parseCex(cex);
const ids = objects => objects.map(o => o.urn.split(':').pop());
const search = q => ids(queryObjects(lib, { collection: C, ...q }));

test('resolves collections, ordered ranges, objects, properties, and extensions', () => {
  assert.deepEqual(ids(resolveObjects(lib, C).objects), ['a', 'b', 'c']);
  assert.deepEqual(ids(resolveObjects(lib, `${C}a-b`).objects), ['a', 'b']);
  assert.deepEqual(ids(resolveObjects(lib, 'urn:cite2:test:items.v1.text:b').objects), ['b']);
  assert.deepEqual(ids(resolveObjects(lib, 'urn:cite2:test:items:c').objects), ['c']);
  assert.equal(resolveObjects(lib, `${IMG}@0.1,0.2,0.3,0.4`).objects[0].urn, IMG);
  assert.equal(resolveObjects(lib, C).mode, 'collection');
});

test('reports missing objects and invalid ranges', () => {
  assert.throws(() => resolveObjects(lib, `${C}missing`), /not in Library/);
  assert.throws(() => resolveObjects(lib, `${C}c-a`), /Unable to retrieve a range/);
  assert.throws(() => resolveObjects(lib, `${C}a-z`), /Unable to retrieve a range/);
  assert.throws(() => resolveObjects(lib, 'urn:cite2:test:images.v1:img1-img2'), /not an ordered collection/);
  assert.throws(() => resolveObjects(lib, 'invalid'), /Invalid CITE2 URN/);
  assert.throws(() => resolveObjects(null, C), /No library loaded/);
});

test('searches strings, labels, case, and regular expressions', () => {
  assert.deepEqual(search({ type: 'StringType', value: 'FIRST' }), ['a']);
  assert.deepEqual(search({ type: 'StringType', value: 'FIRST', caseSensitive: true }), []);
  assert.deepEqual(search({ type: 'StringType', value: 'First', caseSensitive: true }), ['a']);
  assert.deepEqual(search({ type: 'StringType', value: 'beta' }), ['b']);
  assert.deepEqual(search({ type: 'StringType', property: 'label', value: 'Gamma' }), ['c']);
  assert.deepEqual(search({ type: 'StringType', value: '(literal)' }), ['b']);
  assert.deepEqual(search({ type: 'StringType', value: '^(First|Third)', regex: true }), ['a', 'c']);
  assert.throws(() => search({ type: 'StringType', value: '[', regex: true }), /Invalid regular expression/);
});

test('searches numeric, boolean, and controlled vocabulary properties', () => {
  const expected = {
    eq: ['b'], lt: ['a'], gt: ['c'], lteq: ['a', 'b'], gteq: ['b', 'c']
  };
  for (const [operator, result] of Object.entries(expected)) {
    assert.deepEqual(search({ type: 'NumericType', property: 'seq', operator, value: '2' }), result);
  }
  assert.deepEqual(search({ type: 'NumericType', operator: 'inRange', value: '1', value2: '2' }), ['a', 'b']);
  assert.deepEqual(search({ type: 'BooleanType', value: 'true' }), ['a']);
  assert.deepEqual(search({ type: 'BooleanType', value: 'false' }), ['b', 'c']);
  assert.deepEqual(search({ type: 'ControlledVocabType', property: 'kind', value: 'verso' }), ['b']);
  assert.deepEqual(controlledVocabulary(lib, C), ['recto', 'verso']);
  assert.throws(() => search({ type: 'NumericType', operator: 'eq', value: '' }), /not a numeric/);
  assert.throws(() => search({ type: 'NumericType', property: 'text', value: '1' }), /cannot be searched/);
});

test('searches CTS and CITE URNs within and across collections', () => {
  assert.deepEqual(search({ type: 'CtsUrnType', value: `${T}1` }), ['a', 'b']);
  assert.deepEqual(search({ type: 'CtsUrnType', value: `${T}1.2-2.1` }), ['b', 'c']);
  assert.deepEqual(search({ type: 'Cite2UrnType', property: 'image', value: IMG }), ['a', 'c']);
  assert.deepEqual(search({ type: 'Cite2UrnType', property: 'urn', value: `${C}b` }), ['b']);
  const all = ids(queryObjects(lib, { type: 'Cite2UrnType', value: IMG }));
  assert.ok(all.includes('a') && all.includes('d1'));
  assert.throws(() => search({ type: 'CtsUrnType', value: IMG }), /not a valid CTS URN/);
  assert.throws(() => search({ type: 'Cite2UrnType', value: T }), /not a valid CITE2 URN/);
  assert.match(describeQuery(lib, { collection: C, property: 'seq', type: 'NumericType', operator: 'inRange', value: '1', value2: '2' }, 2),
    /Property: Sequence.*1–2.*\(2 Objects\)/);
});

test('finds extended text properties and image regions', () => {
  assert.equal(textExtension(lib, `${C}a`, 'text'), 'markdown');
  assert.equal(textExtension(lib, `${C}b`, 'text'), null);
  assert.equal(textExtension(lib, IMG, 'label'), 'teixml');
  assert.deepEqual(roiFromUrn(`${IMG}@0.1,0.2,0.3,0.4`, `${T}1.1`, `${C}a`),
    { l: 0.1, t: 0.2, w: 0.3, h: 0.4, dataUrn: `${T}1.1`, contextUrn: `${C}a` });
  assert.equal(roiFromUrn(IMG), null);
  assert.equal(roiFromUrn(`${IMG}@2,0,0,0`), null);
  assert.equal(roisForImage(lib, IMG).length, 1);
  assert.equal(imageImplementations(lib, IMG).length, 1);
  assert.equal(imageImplementations(lib, `${C}a`).length, 0);
});

test('filters relations on either side and by relation type', () => {
  assert.equal(findRelations(lib, `${C}a`).length, 2);
  assert.equal(findRelations(lib, C).length, 3);
  assert.equal(findRelations(lib, T).length, 1);
  assert.equal(findRelations(lib, C, 'urn:cite2:cite:verbs.v1:commentsOn').length, 2);
  assert.equal(findRelations(lib, IMG).length, 1);
  assert.deepEqual(findRelations(lib, C).map(r => r.urn1), [`${C}a`, `${C}b`, `${C}c`]);
  assert.equal(findRelations(lib, `${C}missing`).length, 0);
  assert.throws(() => findRelations(lib, 'bad'), /Invalid URN/);
});

test('reads the bundled sample library', () => {
  const sample = parseCex(readFileSync(new URL('../samples/herodotus-papyrus.cex', import.meta.url), 'utf8'));
  const result = resolveObjects(sample, 'urn:cite2:fufolio:poxy2099_dse.v1:82369-82371a');
  assert.equal(result.objects.length, 3);
  assert.equal(roisForImage(sample, 'urn:cite2:fufolio:papyri.2018a:POxy0017n2099a01').length, 5);
});
