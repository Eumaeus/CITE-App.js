// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyses } from '../src/analysis.js';
import {
  BUILTIN_ANALYSIS_IDS as IDS, filterNodes, findNgram, isRtl, kwic,
  ngramHistogram, nodeNgrams, runAnalysis, searchString, searchTokens,
  stripPunctuation, tokenize, tokensWithin
} from '../src/text-analysis.js';

const make = contents => contents.map((content, index) => ({
  urn: `urn:cts:test:group.work.v1:${index + 1}`,
  text: 'urn:cts:test:group.work.v1:',
  passage: String(index + 1),
  content,
  index,
  language: 'eng'
}));

const proem = 'This is the Showing forth of the Inquiry of Herodotus of Halicarnassos , to the end that neither the deeds of men may be forgotten by lapse of time , nor the works great and marvellous , which have been produced some by Hellenes and some by Barbarians , may lose their renown ; and especially that the causes may be remembered for which these waged war with one another .';

test('punctuation removal and tokenization follow ohco2', () => {
  assert.equal(stripPunctuation('Hello, world; (yes)! — ‡ ·'), 'Hello world (yes)   ');
  assert.deepEqual(tokenize('  one,\ttwo\n three. , '), ['one', 'two', 'three']);
  assert.deepEqual(tokenize('one, two.', { ignorePunctuation: false }), ['one,', 'two.']);
  assert.deepEqual(tokenize(''), []);
});

test('string search is literal and case-sensitive', () => {
  const nodes = make(['Alpha beta.', 'alpha beta', 'a (b) [c] * d', '']);
  assert.deepEqual(searchString(nodes, 'Alpha').items.map(i => i.urn), [nodes[0].urn]);
  assert.deepEqual(searchString(nodes, '(b)').items.map(i => i.urn), [nodes[2].urn]);
  assert.equal(searchString(nodes, '.').items.length, 1);
  assert.equal(searchString(nodes, '').items.length, nodes.length);
  assert.deepEqual(searchString(nodes, 'missing').items, []);
});

test('KWIC displays surrounding characters and truncation markers', () => {
  assert.equal(kwic(proem, 'This is'), '**This is** the Showing forth o...');
  assert.equal(kwic(proem, 'This is', 3), '**This is** th...');
  assert.equal(kwic(proem, ' is', 18), 'This** is** the Showing forth...');
  assert.equal(kwic(proem, 'with one another .'), '...ich these waged war **with one another .**');
  assert.equal(kwic('whole', 'whole'), 'whole');
  assert.equal(kwic('before (x) after', '(x)'), 'before **(x)** after');
  assert.equal(kwic('abcdefghij', '', 4), 'abcd...');
});

test('token search matches whole tokens and ignores punctuation', () => {
  const nodes = make(['The Hellenes, came.', 'Hellenic people', ',', 'one\ttwo', 'Hellenes']);
  assert.deepEqual(searchTokens(nodes, 'Hellenes').items.map(i => i.urn), [nodes[0].urn, nodes[4].urn]);
  assert.deepEqual(searchTokens(nodes, 'Hellene').items, []);
  assert.deepEqual(searchTokens(nodes, 'Hellenes', { omitPunctuation: false }).items.map(i => i.urn), [nodes[4].urn]);
  assert.equal(searchTokens(nodes, 'Hellenes').items[0].context, 'The** Hellenes **came');
  assert.equal(searchTokens(nodes, 'came').items[0].context, 'The Hellenes **came**');
  assert.throws(() => searchTokens(nodes, '   '), /No token entered/);
});

test('multi-token search respects proximity and any order', () => {
  const nodes = make([
    'This is the Showing forth of the Inquiry of Herodotus of Halicarnassos',
    'red one two three four five six seven blue',
    'blue red',
    'red only'
  ]);
  assert.equal(tokensWithin(nodes[0].content, ['Showing', 'Inquiry'], 5), true);
  assert.equal(tokensWithin(nodes[0].content, ['Showing', 'Herodotus'], 3), false);
  assert.equal(tokensWithin(nodes[0].content, ['Showing', 'Thucydides'], 5), false);
  assert.deepEqual(searchTokens(nodes, 'red blue', { proximity: 2 }).items.map(i => i.urn), [nodes[2].urn]);
  assert.deepEqual(searchTokens(nodes, 'red blue', { proximity: 9 }).items.map(i => i.urn), [nodes[1].urn, nodes[2].urn]);
  assert.throws(() => searchTokens(nodes, 'red blue', { proximity: -1 }), /Proximity/);
});

test('n-grams are counted within passages and use a strict threshold', () => {
  const nodes = make([
    'one two, one two',
    'one two three',
    'One two'
  ]);
  assert.deepEqual(nodeNgrams('a b c', 2), ['a b', 'b c']);
  assert.deepEqual(nodeNgrams('a b', 3), []);
  const result = ngramHistogram(nodes, { n: 2, threshold: 2 });
  assert.deepEqual(result, {
    kind: 'groups',
    items: [{ label: 'one two', count: 3, urns: [nodes[0].urn, nodes[1].urn] }]
  });
  assert.deepEqual(ngramHistogram(nodes, { n: 2, threshold: 3 }).items, []);
  assert.deepEqual(ngramHistogram(nodes, { n: 2, threshold: 2, ignorePunctuation: false }).items, []);
  assert.deepEqual(ngramHistogram(make(['end', 'start']), { n: 2, threshold: 0 }).items, []);
  assert.throws(() => ngramHistogram(nodes, { n: 0 }), /positive integer/);
});

test('n-gram filtering and drill-down', () => {
  const nodes = make(['sea, shore', 'sea shore', 'land shore', 'sea shore']);
  const result = ngramHistogram(nodes, { n: 1, threshold: 0, filterString: 'sea' });
  assert.deepEqual(result.items.map(i => [i.label, i.count]), [['sea', 3]]);

  const spaced = ngramHistogram(nodes, { n: 2, threshold: 0, filterString: 'shore' });
  assert.deepEqual(spaced.items.map(i => i.label), ['sea shore', 'land shore']);

  const drill = findNgram(nodes, 'sea shore');
  assert.deepEqual(drill.items.map(i => i.urn), [nodes[0].urn, nodes[1].urn, nodes[3].urn]);
  assert.equal(drill.items[0].context, 'sea shore');
  assert.deepEqual(findNgram(nodes, 'sea shore', { ignorePunctuation: false }).items.map(i => i.urn),
    [nodes[1].urn, nodes[3].urn]);
});

test('all searches apply every supplied filter', async () => {
  const nodes = make(['cat dog', 'cat dog', 'cat dog', 'cat bird']);
  const lib = { allowed: new Set([nodes[0].urn, nodes[1].urn, nodes[3].urn]) };
  const filters = [
    (node, library) => library.allowed.has(node.urn),
    node => node.index !== 1
  ];
  assert.deepEqual(filterNodes(nodes, { lib, filters }), [nodes[0], nodes[3]]);
  const expected = [nodes[0].urn];
  assert.deepEqual(searchString(nodes, 'dog', { lib, filters }).items.map(i => i.urn), expected);
  assert.deepEqual(searchTokens(nodes, 'cat dog', { lib, filters }).items.map(i => i.urn), expected);
  assert.deepEqual(findNgram(nodes, 'cat dog', { lib, filters }).items.map(i => i.urn), expected);
  assert.deepEqual(ngramHistogram(nodes, { lib, filters, n: 1, threshold: 0 }).items.map(i => [i.label, i.count]),
    [['cat', 2], ['dog', 1], ['bird', 1]]);

  const custom = analyses.register({
    id: 'test-custom',
    label: 'Custom',
    options: [{ name: 'limit', label: 'Limit', type: 'number', default: 5 }],
    run: ({ nodes: selected, options }) => ({ selected: selected.map(n => n.urn), options })
  });
  try {
    assert.deepEqual(await runAnalysis('test-custom', { lib, nodes, filters }), {
      selected: [nodes[0].urn, nodes[3].urn],
      options: { limit: 5 }
    });
  } finally {
    custom();
  }
});

test('built-in analyses are registered and work through the registry', async () => {
  const nodes = make(['alpha beta', 'alpha beta', 'gamma']);
  for (const id of Object.values(IDS)) assert.equal(analyses.get(id).id, id);
  assert.equal((await analyses.run(IDS.string, { lib: null, nodes, options: { query: 'alpha' } })).items.length, 2);
  assert.equal((await analyses.run(IDS.token, { lib: null, nodes, options: { query: 'alpha beta' } })).items.length, 2);
  const grams = await analyses.run(IDS.ngrams, { lib: null, nodes, options: { n: '2', threshold: 1 } });
  assert.deepEqual(grams.items.map(i => i.label), ['alpha beta']);
});

test('right-to-left detection checks the beginning of a passage', () => {
  assert.equal(isRtl('שלום עולם'), true);
  assert.equal(isRtl('  مرحبا'), true);
  assert.equal(isRtl('Μῆνιν ἄειδε θεὰ'), false);
  assert.equal(isRtl('abcdefghijkl שלום'), false);
  assert.equal(isRtl(''), false);
});
