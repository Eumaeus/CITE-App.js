// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { getPassages, parseCex } from '../src/cex.js';
import { analyses } from '../src/analysis.js';
import { runAnalysis } from '../src/text-analysis.js';
import { copiedEdition, examineTokenization, isTokenized, joinTokens } from '../src/tokenization.js';

const EDITION = 'urn:cts:greekLit:test.poem.ed:';
const WORDS = 'urn:cts:greekLit:test.poem.ed.words:';
const library = (...rows) => parseCex(`#!citelibrary
name#Test library
urn#urn:cite2:demo:library.v1:test
license#CC0

#!ctsdata
${rows.join('\n')}`);
const tokens = (text, line, words, label = '') =>
  words.split(' ').map((word, i) => `${text}${line}.${label}${i + 1}#${word}`);
const edition = [`${EDITION}1.1#sing, goddess, the wrath`, `${EDITION}1.2#the wrath of Achilles`];
const words = [...tokens(WORDS, '1.1', 'sing , goddess , the wrath'), ...tokens(WORDS, '1.2', 'the wrath of Achilles')];
const run = (lib, id, options, nodes = lib.nodes) => runAnalysis(id, { lib, nodes, options });

test('tokenized texts are recognized whatever their names', () => {
  for (const label of ['', 'token', 'w']) {
    const lib = library(...tokens(WORDS, '1.1', 'sing goddess', label), ...tokens(WORDS, '1.2', 'the wrath', label));
    assert.equal(isTokenized(lib, WORDS), true, label);
  }
  const VERSION = 'urn:cts:greekLit:test.poem.split:';
  assert.equal(isTokenized(library(...tokens(VERSION, '1.1', 'sing , goddess')), VERSION), true);
  assert.deepEqual(
    examineTokenization(library(...edition, ...tokens(VERSION, '1.1', 'a b c'), ...tokens(VERSION, '1.2', 'd e')), VERSION).evidence.at(-1),
    'one citation level below another edition');
});

test('ordinary texts are not mistaken for tokenized ones', () => {
  const not = (text, ...rows) => assert.equal(isTokenized(library(...rows), text), false, rows[0]);
  not(EDITION, ...edition);
  not(EDITION, ...tokens(EDITION, '1', 'one word lines here'));
  not(EDITION, ...tokens(EDITION, '1', 'token names alone', 'token'));
  not(EDITION, `${EDITION}1.speaker#A`, `${EDITION}1.text#Yes`, `${EDITION}2.speaker#B`, `${EDITION}2.text#No`);
  not(WORDS, `${WORDS}1.1#a phrase here`, `${WORDS}1.2#another phrase`);
  not(WORDS, `${WORDS}1#one`, `${WORDS}2#two`);
});

test('an exemplar that is not one level below its edition is not tokenized', () => {
  const lines = tokens(WORDS, '1', 'A B C');
  assert.equal(isTokenized(library(...edition, ...lines), WORDS), false);

  const SYLLABLES = 'urn:cts:greekLit:test.poem.ed.syll:';
  const syllables = [...tokens(SYLLABLES, '1.1.1', 'a b'), ...tokens(SYLLABLES, '1.1.2', 'c d')];
  assert.equal(isTokenized(library(...edition, ...syllables), SYLLABLES), false);
  const alone = library(...words, ...syllables);
  assert.equal(isTokenized(alone, WORDS), true);
  assert.equal(isTokenized(alone, SYLLABLES), false);
});

test('n-grams and searches of a tokenized text match its edition', async () => {
  const plain = library(...edition);
  const split = library(...words);
  for (const n of [1, 2, 3, 4]) {
    const options = { n, threshold: 0 };
    const counts = async lib => (await run(lib, 'ngrams', options)).items.map(i => [i.label, i.count]);
    assert.deepEqual(await counts(split), await counts(plain), `n=${n}`);
  }
  const { items } = await run(split, 'string-search', { query: 'the wrath' });
  assert.deepEqual(items, [
    { urn: `${WORDS}1.1`, context: 'sing, goddess, **the wrath**', tokens: [`${WORDS}1.1.5-1.1.6`] },
    { urn: `${WORDS}1.2`, context: '**the wrath** of Achilles', tokens: [`${WORDS}1.2.1-1.2.2`] }
  ]);
  assert.deepEqual(getPassages(split, items[0].tokens[0]).map(n => n.content), ['the', 'wrath']);
  const near = await run(split, 'token-search', { query: 'the of', proximity: 3, omitPunctuation: true });
  assert.deepEqual(near.items.map(i => [i.urn, i.tokens]), [[`${WORDS}1.2`, [`${WORDS}1.2.1`, `${WORDS}1.2.3`]]]);
  assert.deepEqual((await run(split, 'string-search', { query: 'wrath the' })).items, []);
});

test('an omitted token divides a line', () => {
  const lib = library(...words);
  const { units } = analyses.select({ lib, nodes: lib.nodes, filters: [n => n.passage !== '1.2.2'] });
  assert.deepEqual(units.map(u => [u.passage, u.content]),
    [['1.1', 'sing, goddess, the wrath'], ['1.2', 'the'], ['1.2', 'of Achilles']]);
});

test('an edition and its tokenization are counted once', async () => {
  const lib = library(...edition, ...words);
  assert.equal(copiedEdition(lib, WORDS), EDITION);
  let selection;
  const { items } = await runAnalysis('ngrams', {
    lib, nodes: lib.nodes, options: { n: 1, threshold: 1 }, onSelect: s => { selection = s; }
  });
  assert.deepEqual(items.map(i => [i.label, i.count]), [['the', 2], ['wrath', 2]]);
  assert.deepEqual(selection.copies, [{ text: WORDS, edition: EDITION, passages: 2 }]);

  const scoped = await run(lib, 'ngrams', { n: 1, threshold: 1 }, getPassages(lib, WORDS));
  assert.deepEqual(scoped.items[0], { label: 'the', count: 2, urns: [`${WORDS}1.1`, `${WORDS}1.2`] });
});

test('tokenized passages that the edition lacks are still searched', () => {
  const lib = library(edition[0], ...words);
  const { units, copies } = analyses.select({ lib, nodes: lib.nodes });
  assert.deepEqual(units.map(u => u.urn), [`${EDITION}1.1`, `${WORDS}1.2`]);
  assert.equal(copies[0].passages, 1);
});

test('an exemplar with different wording is not a copy', () => {
  const LEMMATA = 'urn:cts:greekLit:test.poem.ed.lemmata:';
  const lib = library(...edition, ...tokens(LEMMATA, '1.1', 'singing deity wrath'), ...tokens(LEMMATA, '1.2', 'wrath Achilleus'));
  assert.equal(isTokenized(lib, LEMMATA), true);
  assert.equal(copiedEdition(lib, LEMMATA), null);
  assert.deepEqual(analyses.select({ lib, nodes: lib.nodes }).variants, [{ text: LEMMATA, edition: EDITION }]);
});

test('tokens are written as running text', () => {
  const text = line => joinTokens(line.split(' ')).text;
  assert.equal(text('μυρί’ Ἀχαιοῖς ἄλγε’ ἔθηκε ,'), 'μυρί’ Ἀχαιοῖς ἄλγε’ ἔθηκε,');
  assert.equal(text('ἐν οἴκοις ἢ ’ ν ἀγροῖς'), 'ἐν οἴκοις ἢ ’ν ἀγροῖς');
  assert.equal(text('μυρ ’ Ἀχαιοῖς'), 'μυρ’ Ἀχαιοῖς');
  assert.equal(text('ἔφη · " ὦ παῖδες , ἴτε . "'), 'ἔφη· "ὦ παῖδες, ἴτε."');
  assert.equal(text('" χρόνῳ μὲν ἀγρεῖ "'), '"χρόνῳ μὲν ἀγρεῖ"');
  assert.equal(text('φίλον ( μυγμός . ) — τί ;'), 'φίλον (μυγμός.) — τί;');
  assert.equal(text('κακοῦ [ ... ]'), 'κακοῦ [ ... ]');
  assert.equal(joinTokens(['κατ ̓', 'ἀρχάς']).text, 'κατ̓ ἀρχάς');
});

test('marks for unrecognized characters are not part of words', async () => {
  const lib = library(...tokens(WORDS, '1.1', 'πᾶν ʹ δυσάλγητος γὰρ'));
  const { items } = await run(lib, 'token-search', { query: 'πᾶν', omitPunctuation: true });
  assert.deepEqual(items.map(i => i.tokens), [[`${WORDS}1.1.1`]]);
  const grams = await run(lib, 'ngrams', { n: 2, threshold: 0 });
  assert.deepEqual(grams.items.map(i => i.label), ['πᾶν δυσάλγητος', 'δυσάλγητος γὰρ']);
});
