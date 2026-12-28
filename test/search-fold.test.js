// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCex } from '../src/cex.js';
import { analyses } from '../src/analysis.js';
import { speakersIn } from '../src/speakers.js';
import {
  findNgram, kwic, ngramHistogram, searchString, searchTokens
} from '../src/text-analysis.js';
import { foldForSearch, foldedEqual, foldedFind } from '../src/search-fold.js';

const make = contents => contents.map((content, index) => ({
  urn: `urn:cts:test:group.work.v1:${index + 1}`,
  text: 'urn:cts:test:group.work.v1:',
  passage: String(index + 1),
  content,
  index,
  language: 'grc'
}));

/** Every Greek letter that has both a tonos form and an oxia form. */
const ACUTE_LETTERS = [
  ['alpha', '\u03AC', '\u1F71', '\u03B1'],
  ['epsilon', '\u03AD', '\u1F73', '\u03B5'],
  ['eta', '\u03AE', '\u1F75', '\u03B7'],
  ['iota', '\u03AF', '\u1F77', '\u03B9'],
  ['omicron', '\u03CC', '\u1F79', '\u03BF'],
  ['upsilon', '\u03CD', '\u1F7B', '\u03C5'],
  ['omega', '\u03CE', '\u1F7D', '\u03C9'],
  ['Alpha', '\u0386', '\u1FBB', '\u0391'],
  ['Epsilon', '\u0388', '\u1FC9', '\u0395'],
  ['Eta', '\u0389', '\u1FCB', '\u0397'],
  ['Iota', '\u038A', '\u1FDB', '\u0399'],
  ['Omicron', '\u038C', '\u1FF9', '\u039F'],
  ['Upsilon', '\u038E', '\u1FEB', '\u03A5'],
  ['Omega', '\u038F', '\u1FFB', '\u03A9'],
  ['iota dialytika', '\u0390', '\u1FD3', '\u03CA'],
  ['upsilon dialytika', '\u03B0', '\u1FE3', '\u03CB']
];

const FROGS = 'urn:cts:greekLit:tlg0019.tlg009.fu-sp:';
const frogsExcerpt = parseCex(`#!citelibrary
name#Aristophanes, Frogs
urn#urn:cite2:furman:cex.2026:aristophanes_project
license#Creative Commons Attribution Share Alike

#!ctsdata
${FROGS}22.1.speaker#Δι\u1F79νυσος
${FROGS}22.1.text#ὅτ' ἐγὼ μὲν ὢν Δι\u1F79νυσος υἱὸς Σταμν\u1F77ου
${FROGS}631.1.speaker#Αἰακ\u1F79ς
${FROGS}631.1.text#ἀθ\u1F71νατος εἶνα\u1F77 φημι Δι\u1F79νυσος Δι\u1F79ς,
${FROGS}1211.1.speaker#Αἰσχ\u1F7Bλος
${FROGS}1211.1.text#“Δι\u1F79νυσος, ὃς θ\u1F7Bρσοισι καὶ νεβρῶν δοραῖς
`);

const run = (lib, id, options, speakers = []) =>
  analyses.run(id, { lib, nodes: lib.nodes, options, speakers });

test('tonos, oxia, and combining acute forms of each letter fold together', () => {
  for (const [name, tonos, oxia, base] of ACUTE_LETTERS) {
    const combining = base + '\u0301';
    assert.equal(foldForSearch(tonos), tonos, name);
    assert.equal(foldForSearch(oxia), tonos, name);
    assert.equal(foldForSearch(combining), tonos, name);
    assert.equal(foldedEqual(tonos, oxia), true, name);
    assert.equal(foldedEqual(tonos, combining), true, name);
    assert.equal(foldedEqual(oxia, combining), true, name);
  }
  assert.equal(foldForSearch('\u03B9\u0308\u0301'), '\u0390');
  assert.equal(foldForSearch('\u03C5\u0308\u0301'), '\u03B0');
});

test('grave, circumflex, breathing, iota subscript, and case stay distinct', () => {
  assert.equal(foldedEqual('\u03CC', '\u1F78'), false); // tonos vs varia
  assert.equal(foldedEqual('\u1F79', '\u1F78'), false); // oxia vs varia
  assert.equal(foldedEqual('\u03CE', '\u1FF6'), false); // oxia/tonos vs perispomeni
  assert.equal(foldedEqual('\u03AC', '\u1F70'), false); // acute vs grave
  assert.equal(foldedEqual('\u03B1', '\u1F00'), false); // bare vs psili
  assert.equal(foldedEqual('\u03AC', '\u1F04'), false); // acute vs psili oxia
  assert.equal(foldedEqual('\u03B1', '\u1FB3'), false); // bare vs iota subscript
  assert.equal(foldedEqual('\u03AC', '\u0386'), false); // case
  assert.equal(foldForSearch('\u1F78'), '\u1F78');
  assert.equal(foldForSearch('\u1FF6'), '\u1FF6');
});

test('apostrophe and right single quotation mark fold together', () => {
  assert.equal(foldForSearch("ὅτ'"), foldForSearch('ὅτ\u2019'));
  assert.equal(foldedEqual("ἐφ'", 'ἐφ\u2019'), true);
  const nodes = make(["ὅτ' ἐγὼ", 'ὅτ\u2019 ἐγὼ', 'ὅτε ἐγὼ']);
  assert.deepEqual(searchString(nodes, "ὅτ'").items.map(i => i.urn), [nodes[0].urn, nodes[1].urn]);
  assert.deepEqual(searchString(nodes, 'ὅτ\u2019').items.map(i => i.urn), [nodes[0].urn, nodes[1].urn]);
  assert.deepEqual(searchTokens(nodes, "ὅτ'").items.map(i => i.urn), [nodes[0].urn, nodes[1].urn]);
  assert.deepEqual(searchTokens(nodes, 'ὅτ\u2019').items.map(i => i.urn), [nodes[0].urn, nodes[1].urn]);
  const grams = ngramHistogram(nodes, { n: 1, threshold: 0 });
  const mixed = grams.items.find(item => foldedEqual(item.label, "ὅτ'"));
  assert.equal(mixed.count, 2);
});

test('string, token, and n-gram search match either acute spelling', () => {
  const oxia = 'Δι\u1F79νυσος';
  const tonos = 'Δι\u03CCνυσος';
  const combining = 'Διο\u0301νυσος';
  const nodes = make([`${oxia} υἱὸς`, `${tonos} Διός`, `${combining} ἦλθεν`, 'Ξανθίας']);
  const expected = [nodes[0].urn, nodes[1].urn, nodes[2].urn];
  assert.deepEqual(searchString(nodes, tonos).items.map(i => i.urn), expected);
  assert.deepEqual(searchString(nodes, oxia).items.map(i => i.urn), expected);
  assert.deepEqual(searchString(nodes, combining).items.map(i => i.urn), expected);
  assert.deepEqual(searchTokens(nodes, tonos).items.map(i => i.urn), expected);
  assert.equal(searchString(nodes, tonos).items[0].context.includes(oxia), true);
  assert.equal(nodes[0].content, `${oxia} υἱὸς`);

  const grams = ngramHistogram(nodes, { n: 1, threshold: 0 });
  const dionysus = grams.items.find(item => foldedEqual(item.label, tonos));
  assert.equal(dionysus.count, 3);
  assert.equal(dionysus.label, oxia);
  assert.deepEqual(findNgram(nodes, tonos).items.map(i => i.urn), expected);
  assert.deepEqual(
    ngramHistogram(nodes, { n: 1, threshold: 0, filterString: tonos }).items.map(i => i.count),
    [3]
  );
});

test('KWIC highlights the original spelling', () => {
  const text = 'ὢν Δι\u1F79νυσος υἱὸς';
  assert.equal(kwic(text, 'Δι\u03CCνυσος', 4), 'ὢν **Δι\u1F79νυσος** υἱὸ...');
  assert.deepEqual(foldedFind(text, 'Δι\u03CCνυσος'), [3, 3 + 'Δι\u1F79νυσος'.length]);
});

test('Frogs excerpt finds Διόνυσος typed with tonos', async () => {
  const tonos = 'Δι\u03CCνυσος';
  const oxia = 'Δι\u1F79νυσος';
  const stored = frogsExcerpt.nodes.find(n => n.passage === '22.1.text');
  assert.equal(stored.content.includes(oxia), true);
  assert.equal(stored.content.includes(tonos), false);

  const stringHits = await run(frogsExcerpt, 'string-search', { query: tonos });
  assert.deepEqual(stringHits.items.map(i => i.urn.split(':')[4]),
    ['22.1.text', '631.1.text', '1211.1.text']);
  assert.equal(stringHits.items[0].context.includes(oxia), true);
  assert.equal(frogsExcerpt.nodes.find(n => n.passage === '22.1.text').content, stored.content);

  const tokenHits = await run(frogsExcerpt, 'token-search', { query: tonos });
  assert.deepEqual(tokenHits.items.map(i => i.urn.split(':')[4]),
    ['22.1.text', '631.1.text']);

  const speaker = [speakersIn(frogsExcerpt, analyses.select({
    lib: frogsExcerpt, nodes: frogsExcerpt.nodes
  }).units).find(s => s.name.startsWith('Δι')).key];
  assert.deepEqual(
    (await run(frogsExcerpt, 'string-search', { query: tonos }, speaker)).items.map(i => i.urn.split(':')[4]),
    ['22.1.text']
  );
  assert.deepEqual(
    (await run(frogsExcerpt, 'token-search', { query: tonos }, speaker)).items.map(i => i.urn.split(':')[4]),
    ['22.1.text']
  );

  const grams = await run(frogsExcerpt, 'ngrams', { n: 1, threshold: 0, filterString: tonos });
  assert.equal(grams.items.some(item => foldedEqual(item.label, tonos) && item.count === 2), true);
  const speakerGrams = await run(frogsExcerpt, 'ngrams', { n: 1, threshold: 0 }, speaker);
  assert.equal(speakerGrams.items.some(item => foldedEqual(item.label, tonos) && item.count === 1), true);
});
