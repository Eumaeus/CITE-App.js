// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCex, getPassages, getRelations } from '../src/cex.js';

const TEXT = 'urn:cts:greekLit:tlg0012.tlg001.allen:';

test('accept a file whose only block is ctsdata', () => {
  const lib = parseCex(`#!ctsdata
${TEXT}1.1#μῆνιν ἄειδε θεὰ Πηληϊάδεω Ἀχιλῆος
${TEXT}1.2#ἄνδρα μοι ἔννεπε, μοῦσα, πολύτροπον
`);
  assert.equal(lib.nodes.length, 2);
  assert.equal(lib.byText.get(TEXT).length, 2);
  assert.equal(getPassages(lib, `${TEXT}1.1`)[0].content, 'μῆνιν ἄειδε θεὰ Πηληϊάδεω Ἀχιλῆος');
  assert.equal(lib.name, '');
  assert.equal(lib.collections.size, 0);
});

test('read citerelationset blocks as relations', () => {
  const lib = parseCex(`#!citelibrary
name#Genre demonstration
urn#urn:cite2:demo:cex.v1:genre
license#Demonstration data

#!ctsdata
${TEXT}1.1#μῆνιν ἄειδε θεὰ

#!citerelationset
urn#urn:cite2:demo:textgenres.v1:all
label#Genres of texts
text#genre
urn:cts:greekLit:tlg0012.tlg001:#urn:cite2:demo:genres.v1:epic
`);
  assert.deepEqual(lib.relations, [{
    urn1: 'urn:cts:greekLit:tlg0012.tlg001:',
    relation: 'urn:cite2:demo:textgenres.v1:all',
    urn2: 'urn:cite2:demo:genres.v1:epic'
  }]);
  assert.equal(getRelations(lib, `${TEXT}1.1`).length, 1);
  assert.equal(lib.warnings.some(w => w.includes('citerelationset')), false);
});

test('read pipe-delimited citerelationset blocks', () => {
  const lib = parseCex(`#!citelibrary
name|HMT relations
urn|urn:cite2:hmt:cex.v1:rels
license|CC0

#!citerelationset
urn|urn:cite2:hmt:iliadindex.v1:msB
label|Index of Iliad lines to pages
iliad|page
urn:cts:greekLit:tlg0012.tlg001.msB:1.1|urn:cite2:hmt:msB.v1:1r
`);
  assert.equal(lib.relations.length, 1);
  assert.equal(lib.relations[0].relation, 'urn:cite2:hmt:iliadindex.v1:msB');
  assert.equal(lib.relations[0].urn2, 'urn:cite2:hmt:msB.v1:1r');
});

test('still read #!relations blocks', () => {
  const lib = parseCex(`#!citelibrary
name#Relations
urn#urn:cite2:demo:cex.v1:rels
license#CC0

#!relations
${TEXT}1.1#urn:cite2:cite:verbs.v1:hasGenre#urn:cite2:demo:genres.v1:epic
`);
  assert.equal(lib.relations.length, 1);
  assert.equal(lib.relations[0].relation, 'urn:cite2:cite:verbs.v1:hasGenre');
});

test('load pipe-delimited CEX without treating Beta Code iota as a delimiter', () => {
  const piped = parseCex(`#!citelibrary
name|Homer Multitext sample
urn|urn:cite2:hmt:cex.v1:sample
license|CC BY-NC

#!ctscatalog
urn|citationScheme|groupName|workTitle|versionLabel|exemplarLabel|online|language
${TEXT}|book/line|Homer|Iliad|Allen||true|grc

#!ctsdata
${TEXT}1.1|μῆνιν ἄειδε θεὰ
`);
  assert.equal(piped.name, 'Homer Multitext sample');
  assert.equal(piped.delimiter, '|');
  assert.equal(piped.catalog.get(TEXT).citationScheme, 'book/line');
  assert.equal(getPassages(piped, `${TEXT}1.1`)[0].content, 'μῆνιν ἄειδε θεὰ');

  const beta = parseCex(`#!citelibrary
name#Beta Code sample
urn#urn:cite2:demo:cex.v1:beta
license#CC0

#!ctsdata
${TEXT}1.1#mh=nin |aeide qea|
`);
  assert.equal(beta.delimiter, '#');
  assert.equal(getPassages(beta, `${TEXT}1.1`)[0].content, 'mh=nin |aeide qea|');
});

test('warn when an unknown block is ignored', () => {
  const lib = parseCex(`#!citelibrary
name#Warnings
urn#urn:cite2:demo:cex.v1:warn
license#CC0

#!ctsdata
${TEXT}1.1#μῆνιν

#!notablock
ignored#content
`);
  assert.equal(lib.nodes.length, 1);
  assert.deepEqual(lib.warnings, ['Ignored unknown CEX block: #!notablock']);
  assert.deepEqual(lib.blocks.find(b => b.name === 'notablock'), {
    name: 'notablock', lines: ['ignored#content']
  });
});

const hmtPath = '/tmp/hmt/hmt-current.cex';
test('load the Homer Multitext December 25 release', { skip: !fs.existsSync(hmtPath) }, () => {
  const start = performance.now();
  const lib = parseCex(fs.readFileSync(hmtPath, 'utf8'));
  assert.equal(lib.delimiter, '|');
  assert.match(lib.name, /Homer Multitext/);
  assert.ok(lib.nodes.length > 1000, `expected HMT texts, found ${lib.nodes.length}`);
  assert.ok(lib.collections.size > 0);
  assert.ok(lib.relations.length > 0, 'HMT citerelationset blocks should become relations');
  assert.ok(getPassages(lib, 'urn:cts:greekLit:tlg0012.tlg001.msA.normalized:1.1').length > 0);
  assert.ok(performance.now() - start < 20000, 'HMT release should parse efficiently');
});
