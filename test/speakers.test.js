// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCex } from '../src/cex.js';
import { AnalysisRegistry, analyses } from '../src/analysis.js';
import { findNgram } from '../src/text-analysis.js';
import { getSpeaker, isDrama, speakersIn } from '../src/speakers.js';

const FROGS = 'urn:cts:greekLit:test.frogs.fu:';
const KING = 'urn:cts:greekLit:test.king.fu:';
const TOKENS = 'urn:cts:greekLit:test.frogs.fu.tok:';
const PROSE = 'urn:cts:greekLit:test.prose.fu:';

const library = (...rows) => parseCex(`#!citelibrary
name#Test library
urn#urn:cite2:demo:library.v1:test
license#CC0

#!ctsdata
${rows.join('\n')}`);

const everyLine = [
  `${FROGS}1.1.speaker#A`, `${FROGS}1.1.text#red fish`,
  `${FROGS}1.2.speaker#B`, `${FROGS}1.2.text#red fish`,
  `${FROGS}1stage.1.stage#A red fish enters`,
  `${FROGS}2.1.speaker# B `, `${FROGS}2.1.text#blue fish`,
  `${FROGS}3.1.speaker#A`, `${FROGS}3.1.text#red bird`
];
const onChange = [
  `${KING}1.speaker#A`, `${KING}1.text#one fish`, `${KING}2.text#two fish`,
  `${KING}3.speaker#C`, `${KING}3.text#red fish`
];
const tokenized = [
  `${TOKENS}1.1.speaker.token1#Woman`, `${TOKENS}1.1.speaker.token2#B`,
  `${TOKENS}1.1.text.token1#"`, `${TOKENS}1.1.text.token2#red`, `${TOKENS}1.1.text.token3#,`,
  `${TOKENS}1.1.text.token4#fish`, `${TOKENS}1.1.text.token5#"`,
  `${TOKENS}1.2.speaker.token1#A`, `${TOKENS}1.2.text.token1#blue`, `${TOKENS}1.2.text.token2#fish`
];
const urns = result => result.items.map(item => item.urn.split(':')[4]);
const cast = lib => speakersIn(lib, analyses.select({ lib, nodes: lib.nodes }).units);
const run = (lib, id, options, speakers = []) =>
  analyses.run(id, { lib, nodes: lib.nodes, options, speakers });

test('drama is recognized by .speaker and .text citations, with or without tokens', () => {
  assert.equal(isDrama(['1.1.speaker', '1.1.text']), true);
  assert.equal(isDrama(['1.speaker.token1', '1.text.token1']), true);
  assert.equal(isDrama(['1.speaker.1', '1.text.1']), true);
  assert.equal(isDrama(['1.1.text', '1.2.text']), false);
  assert.equal(isDrama(['1.speaker', '1.2']), false);
  assert.equal(isDrama(['1.speaker.2.3', '1.text']), false);
});

test('speakers are attributed under both labelling conventions and kept distinct per text', () => {
  const lib = library(...everyLine, ...onChange);
  assert.deepEqual(cast(lib).map(s => [s.text, s.name, s.count]), [
    [FROGS, 'A', 2], [FROGS, 'B', 2], [KING, 'A', 2], [KING, 'C', 1]
  ]);
  assert.equal(getSpeaker(lib, `${KING}#C`).name, 'C');
  assert.equal(getSpeaker(lib, `${FROGS}#C`), null);
});

test('decomposed and padded speaker labels are the same speaker', () => {
  const lib = library(
    `${FROGS}1.speaker#Χορός`, `${FROGS}1.text#a`,
    `${FROGS}2.speaker#${'Χορός'.normalize('NFD')}  `, `${FROGS}2.text#b`);
  assert.deepEqual(cast(lib).map(s => s.count), [2]);
});

test('every built-in analysis honours the speaker filter', async () => {
  const lib = library(...everyLine, ...onChange);
  const a = [`${FROGS}#A`];
  assert.deepEqual(urns(await run(lib, 'string-search', { query: 'fish' }, a)), ['1.1.text']);
  assert.deepEqual(urns(await run(lib, 'token-search', { query: 'red' }, a)), ['1.1.text', '3.1.text']);
  assert.deepEqual(urns(await run(lib, 'string-search', { query: 'fish' }, [`${KING}#A`])), ['1.text', '2.text']);
  const { items } = await run(lib, 'ngrams', { n: 1, threshold: 0 }, [...a, `${KING}#C`]);
  assert.deepEqual(items.map(i => [i.label, i.count]), [['red', 3], ['fish', 2], ['bird', 1]]);
});

test('speaker labels and stage directions are never analyzed in dramatic texts', async () => {
  const lib = library(...everyLine);
  assert.deepEqual(urns(await run(lib, 'string-search', { query: 'enters' })), []);
  assert.deepEqual(urns(await run(lib, 'token-search', { query: 'B' })), []);
  const { items } = await run(lib, 'ngrams', { n: 2, threshold: 0 });
  assert.deepEqual(items.map(i => [i.label, i.count]), [['red fish', 2], ['blue fish', 1], ['red bird', 1]]);
});

test('an analysis can ask for the paratext', async () => {
  const registry = new AnalysisRegistry();
  registry.register({ id: 'all', label: 'All', includeParatext: true, run: ({ nodes }) => nodes.length });
  registry.register({ id: 'spoken', label: 'Spoken', run: ({ nodes }) => nodes.length });
  const lib = library(...everyLine);
  assert.equal(await registry.run('all', { lib, nodes: lib.nodes }), 9);
  assert.equal(await registry.run('spoken', { lib, nodes: lib.nodes }), 4);
});

test('segments break on a change of speaker or an omitted passage, not on stage directions', () => {
  const segments = (lib, options = {}) => {
    const { units } = analyses.select({ lib, nodes: lib.nodes, ...options });
    return units.map(u => [u.passage, u.segment]);
  };
  const lib = library(...everyLine);
  assert.deepEqual(segments(lib), [['1.1.text', 1], ['1.2.text', 2], ['2.1.text', 2], ['3.1.text', 3]]);
  assert.deepEqual(segments(lib, { speakers: [`${FROGS}#A`] }), [['1.1.text', 1], ['3.1.text', 2]]);

  const king = library(`${KING}1.speaker#A`, ...[1, 2, 3].map(n => `${KING}${n}.text#fish ${n}`));
  assert.deepEqual(segments(king), [['1.text', 1], ['2.text', 1], ['3.text', 1]]);
  assert.deepEqual(segments(king, { filters: [n => n.passage !== '2.text'] }), [['1.text', 1], ['3.text', 2]]);
});

test('tokenized lines are searched as lines and cite the line', async () => {
  const lib = library(...tokenized);
  assert.deepEqual(cast(lib).map(s => [s.name, s.count]), [['Woman B', 1], ['A', 1]]);
  const { units } = analyses.select({ lib, nodes: lib.nodes });
  assert.deepEqual(units.map(u => [u.urn, u.content, u.nodes.length]),
    [[`${TOKENS}1.1.text`, '"red, fish"', 5], [`${TOKENS}1.2.text`, 'blue fish', 2]]);

  const woman = [`${TOKENS}#Woman B`];
  const { items } = await run(lib, 'ngrams', { n: 2, threshold: 0 }, woman);
  assert.deepEqual(items, [{ label: 'red fish', count: 1, urns: [`${TOKENS}1.1.text`] }]);
  assert.deepEqual(urns(findNgram(units, 'red fish')), ['1.1.text']);
  assert.deepEqual(urns(await run(lib, 'token-search', { query: 'red fish', proximity: 2 }, woman)), ['1.1.text']);
  assert.deepEqual(urns(await run(lib, 'token-search', { query: 'red blue', proximity: 50 })), []);
});

test('a label recorded twice in a tokenized edition is one name', () => {
  const lib = library(
    `${TOKENS}1.speaker.token1#A`, `${TOKENS}1.speaker.token1#A`, `${TOKENS}1.text.token1#fish`);
  assert.deepEqual(cast(lib).map(s => s.name), ['A']);
});

test('texts without speaker data are left untouched', async () => {
  const lib = library(`${PROSE}1.1#red fish`, `${PROSE}1.speaker#a passage merely named speaker`);
  const { nodes, units } = analyses.select({ lib, nodes: lib.nodes });
  assert.equal(nodes, lib.nodes);
  assert.equal(units, lib.nodes);
  assert.deepEqual(cast(lib), []);
  assert.deepEqual(urns(await run(lib, 'string-search', { query: 'speaker' })), ['1.speaker']);

  const mixed = library(`${PROSE}1.1#red fish`, `${PROSE}1.speaker#named`, ...everyLine);
  assert.deepEqual(urns(await run(mixed, 'string-search', { query: 'named' })), ['1.speaker']);
});
