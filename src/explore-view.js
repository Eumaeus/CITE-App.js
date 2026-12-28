// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { h, render, button, clickable, select, urnLink, paged } from './dom.js';
import { ctsWorkContains, parseCts, parseUrn, isUrn } from './urn.js';
import { getPassages, textLabel } from './cex.js';
import { analyses } from './analysis.js';
import {
  BUILTIN_ANALYSIS_IDS as IDS, findNgram, parseTokenQuery, runAnalysis
} from './text-analysis.js';
import { getSpeaker, hasDrama, speakersIn } from './speakers.js';

const PLACEHOLDER = 'urn:cts:ns:group.work.version.exemplar:passage';
const builtinIds = new Set(Object.values(IDS));

function label(lib, urn) {
  try {
    return textLabel(lib, urn) || urn;
  } catch {
    return urn;
  }
}

function integer(value) {
  const s = String(value ?? '').trim();
  if (!/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** List speakers by name, adding the play where the scope could include several. */
function speakerNames(lib, speakers, scope) {
  const byText = new Map();
  for (const key of speakers) {
    const { text, name } = getSpeaker(lib, key);
    byText.set(text, [...(byText.get(text) || []), name]);
  }
  const single = byText.size === 1 && scope && byText.has(parseCts(scope).text);
  return [...byText].map(([text, names]) =>
    names.join(', ') + (single ? '' : ` in ${label(lib, text)}`)).join('; ');
}

function describe(lib, query) {
  const o = query.options;
  const speakers = query.speakers?.length
    ? `; speakers=${speakerNames(lib, query.speakers, query.scope)}` : '';
  const scope = `${query.scope || 'whole corpus'}${speakers}`;
  switch (query.id) {
    case IDS.ngrams:
      return `NGram Query: n=${o.n}; threshold = ${o.threshold}; ignore-punctuation=${o.ignorePunctuation}; filtered by "${o.filterString}"; scope=${scope}.`;
    case IDS.string:
      return `String Search: "${o.query}"; scope=${scope}.`;
    case IDS.token:
      return `Token Search: "${parseTokenQuery(o.query).join(', ')}"; proximity=${o.proximity}; scope=${scope}.`;
    default:
      return `${query.label || query.id}; scope=${scope}.`;
  }
}

function choiceEntries(choices = []) {
  return choices.map(c => {
    if (Array.isArray(c)) return { value: c[0], label: c[1] };
    if (c && typeof c === 'object') return { value: c.value, label: c.label ?? c.value };
    return { value: c, label: c };
  });
}

export function createExploreView(app) {
  const element = h('div', { id: 'ngram_Container' });
  let scope = null;
  let reported = PLACEHOLDER;
  let history = [];
  let sequence = 0;
  let customSequence = 0;
  let lastNgram = null;
  let filters = [];
  let speakers = [];

  const previousHolder = h('div');
  const scopeHolder = h('div');
  const speakerHolder = h('div');
  const report = h('p', { id: 'ngram_reportingCurrentUrn', class: 'app_reportingCurrentUrn' });
  const ngramReport = h('p', { id: 'ngram_query' });
  const ngramResults = h('div', { id: 'ngram_ngrams' }, h('p'));
  const ngramContainer = h('div', { id: 'ngram_container', class: 'app_hidden' },
    h('h2', {}, 'N-Grams'), ngramReport, ngramResults);
  const citationReport = h('p', { id: 'ngram_urn_query' });
  const citationResults = h('div', { id: 'ngram_urns' }, h('ol'));
  const additional = h('div', { id: 'ngram_additionalAnalyses' });

  function activeFilters() {
    const shared = Array.isArray(app.filters) ? app.filters : [];
    return shared.length || filters.length ? [...shared, ...filters] : [];
  }

  function scopedNodes(selected, lib = app.lib) {
    if (!lib) throw new Error('No library loaded.');
    return selected ? getPassages(lib, selected) : lib.nodes;
  }

  function validateInteger(input, fallback, name, minimum = -Infinity) {
    const value = integer(input.value);
    if (value === null || value < minimum) {
      const bad = input.value;
      input.value = String(fallback);
      const message = value === null
        ? `${name} value must be an integer. '${bad}' is not an integer.`
        : `${name} value must be at least ${minimum}. '${bad}' is invalid.`;
      app.message(message, 2, 'explore');
      return fallback;
    }
    return value;
  }

  const nSelect = select({ id: 'ngram_nlist' },
    Array.from({ length: 15 }, (_, i) => String(i + 1)), '1');
  const threshold = h('input', {
    id: 'ngram_minOccurrances', type: 'text', size: 4, value: '3',
    onchange: () => validateInteger(threshold, 3, 'Minimum Occurrances')
  });
  const filterString = h('input', {
    id: 'ngram_filterStringField', type: 'text',
    placeholder: 'String to filter results', size: 20
  });
  const ignorePunctuation = h('input', { id: 'ngram_ignorePuncBox', type: 'checkbox', checked: true });
  const stringInput = h('input', {
    id: 'stringSearch_Input', type: 'text', size: 20, placeholder: 'String to find'
  });
  const tokenInput = h('input', {
    id: 'tokenSearch_Input', type: 'text', size: 40, placeholder: 'word1 word2 word3'
  });
  const proximity = h('input', {
    id: 'tokenSearch_proximityInput', type: 'text', size: 4, value: '20',
    onchange: () => validateInteger(proximity, 3, 'Proximity', 0)
  });

  function submit(id) {
    app.attempt('explore', () => {
      if (!app.lib) {
        app.message('No library loaded.', 2, 'explore');
        return;
      }
      let options;
      if (id === IDS.ngrams) {
        options = {
          n: Number(nSelect.value),
          threshold: validateInteger(threshold, 3, 'Minimum Occurrances'),
          filterString: filterString.value,
          ignorePunctuation: ignorePunctuation.checked
        };
      } else if (id === IDS.string) {
        options = { query: stringInput.value, context: scope ? 20 : 30 };
      } else {
        const tokens = parseTokenQuery(tokenInput.value);
        if (!tokens.length) {
          app.message('No token entered.', 2, 'explore');
          return;
        }
        options = {
          query: tokens.join(' '),
          proximity: validateInteger(proximity, 3, 'Proximity', 0)
        };
      }
      const query = { id, options, scope, speakers: [...speakers] };
      history.push(query);
      drawHistory();
      return execute(query);
    });
  }

  for (const [inputs, id] of [
    [[filterString, threshold], IDS.ngrams],
    [[stringInput], IDS.string],
    [[tokenInput, proximity], IDS.token]
  ]) {
    for (const input of inputs) {
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit(id);
        }
      });
    }
  }

  const tools = h('div', { id: 'ngram_toolsContainer' },
    h('br'),
    h('h2', {}, 'N-Gram Tools'),
    h('label', { for: 'ngram_nlist' }, 'N-Gram'), nSelect,
    h('label', { for: 'ngram_minOccurrances' }, ' Occurs > '), threshold,
    ' ', h('span', {}, 'times'), h('br'),
    h('label', { for: 'ngram_filterStringField' }, 'Filter String'), filterString, h('br'),
    h('label', { for: 'ngram_ignorePuncBox' }, 'Ignore Punctuation'), ignorePunctuation, h('br'),
    button('Query for N-Grams', () => submit(IDS.ngrams), { id: 'ngram_Submit' }),

    h('h2', {}, 'String Search'),
    h('label', { for: 'stringSearch_Input' }, 'String Search:'), stringInput,
    button('Search', () => submit(IDS.string), { id: 'stringSearch_Submit' }),

    h('h2', {}, 'Token Search'),
    h('p', {}, 'Enter one or more word-tokens, separated by a space:'),
    h('label', { for: 'tokenSearch_Input' }, 'Token Search:'), tokenInput, h('br'),
    h('label', { for: 'tokenSearch_proximityInput' }, 'Proximity:'), proximity,
    button('Search', () => submit(IDS.token), { id: 'tokenSearch_Submit' }));

  render(element,
    h('div', { id: 'ngram_sidebar', class: 'app_sidebarDiv' }, previousHolder, scopeHolder, speakerHolder, tools),
    app.messageElement('explore'),
    report,
    ngramContainer,
    h('div', { id: 'ngram_urns_container' },
      h('h2', {}, 'Citation Results'), citationReport, citationResults),
    additional);

  function historyItem(query) {
    const load = () => {
      app.attempt('explore', () => {
        scope = query.scope;
        speakers = [...query.speakers];
        if (scope) reported = parseCts(scope).text;
        drawScope();
        drawSpeakers();
        clearCustomResults();
        drawAdditional();
        if (query.id === IDS.string) {
          stringInput.value = query.options.query;
        } else if (query.id === IDS.token) {
          tokenInput.value = query.options.query;
          proximity.value = String(query.options.proximity);
        } else if (query.id === IDS.ngrams) {
          nSelect.value = String(query.options.n);
          threshold.value = String(query.options.threshold);
          ignorePunctuation.checked = Boolean(query.options.ignorePunctuation);
          filterString.value = query.options.filterString;
        }
        return execute(query);
      });
    };
    return h('p', {
      role: 'link', tabindex: '0', onclick: load,
      onkeydown: e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          load();
        }
      }
    }, describe(app.lib, query));
  }

  function drawHistory() {
    const items = history.length <= 100
      ? history.map(historyItem)
      : [paged(history, historyItem, { tag: 'div', size: 100 })];
    render(previousHolder,
      h('div', { id: 'ngram_previousSearchMenu', class: history.length ? 'dropdown' : 'dropdown empty' },
        h('span', {}, 'Previous Searches'),
        h('div', { class: 'dropdown-content' }, items)));
  }

  function setScope(value) {
    scope = value || null;
    if (scope) reported = parseCts(scope).text;
    clearResults();
    clearCustomResults();
    drawScope();
    pruneSpeakers();
    drawSpeakers();
    drawAdditional();
  }

  /** A version or exemplar scope selects only itself, as in `getPassages`. */
  function inScope(text) {
    const selected = parseCts(scope);
    return selected.version ? selected.text === text : ctsWorkContains(scope, text);
  }

  /** Forget speakers whose play is no longer in scope; they could never match. */
  function pruneSpeakers() {
    if (!speakers.length || !scope) return;
    const kept = speakers.filter(key => inScope(getSpeaker(app.lib, key).text));
    if (kept.length === speakers.length) return;
    speakers = kept;
    app.message(kept.length
      ? 'Speakers outside the new scope were removed from the speaker filter.'
      : 'Speaker filter cleared: the selected speakers are not in the new scope.', 0, 'explore');
  }

  function setSpeakers(next) {
    speakers = next;
    clearResults();
    clearCustomResults();
  }

  function drawSpeakers() {
    const lib = app.lib;
    const available = lib && hasDrama(lib)
      ? speakersIn(lib, analyses.select({ lib, nodes: scopedNodes(scope, lib) }).units) : [];
    const listed = new Set(available.map(s => s.key));
    // Keep a selection usable when a narrower scope has no passages by that speaker.
    for (const key of speakers) {
      if (!listed.has(key)) available.push({ ...getSpeaker(lib, key), count: 0 });
    }
    if (!available.length) {
      render(speakerHolder);
      return;
    }
    const summary = h('span', { id: 'ngram_currentSpeakers' });
    const active = h('p', { id: 'ngram_activeSpeakers' });
    const boxes = [];
    const update = () => {
      summary.textContent = speakers.length
        ? `${speakers.length} selected` : 'All Speakers';
      render(active, speakers.length ? [
        h('strong', {}, 'Only: '), speakerNames(lib, speakers, scope), ' ',
        button('Show All Speakers', () => {
          setSpeakers([]);
          for (const box of boxes) box.checked = false;
          update();
        }, { id: 'ngram_clearSpeakers' })
      ] : null);
      active.className = speakers.length ? 'app_visible' : 'app_hidden';
      app.resize?.();
    };
    const row = speaker => {
      const box = h('input', {
        type: 'checkbox', checked: speakers.includes(speaker.key),
        onchange: () => {
          setSpeakers(box.checked
            ? [...speakers, speaker.key] : speakers.filter(key => key !== speaker.key));
          update();
        }
      });
      boxes.push(box);
      return h('label', { class: 'ngram_speaker' }, box, ` ${speaker.name} (${speaker.count})`);
    };
    const byText = new Map();
    for (const speaker of available) {
      if (!byText.has(speaker.text)) byText.set(speaker.text, []);
      byText.get(speaker.text).push(speaker);
    }
    const groups = [...byText].map(([text, cast]) => h('div', { role: 'group', 'aria-label': label(lib, text) },
      byText.size > 1 ? h('div', { class: 'ngram_speakerPlay' }, label(lib, text)) : null,
      cast.map(row)));
    // The list must stay displayed while keyboard focus moves from the title into it.
    const menu = h('div', {
      id: 'ngram_speakerMenu', class: 'dropdown',
      onfocusin: e => { if (e.target.matches(':focus-visible')) menu.classList.add('ngram_menuOpen'); },
      onfocusout: e => { if (!menu.contains(e.relatedTarget)) menu.classList.remove('ngram_menuOpen'); }
    },
    h('span', { id: 'ngram_speakerMenuTitle', tabindex: '0' }, 'Speaker'),
    h('br'), summary,
    h('div', { class: 'dropdown-content' }, groups));
    render(speakerHolder, menu, active);
    update();
  }

  function drawScope() {
    const lib = app.lib;
    const works = lib
      ? [...lib.byText.entries()].filter(([, nodes]) => nodes.length).map(([urn]) => urn)
      : [];
    const item = work => h('p', {},
      clickable(label(lib, work), () => setScope(work)),
      h('br'), `( ${lib.catalog.get(work)?.citationScheme || ''} )`);
    let scopeLabel = 'Whole Corpus';
    if (scope && lib) {
      const p = parseCts(scope);
      scopeLabel = label(lib, p.text);
      if (p.passage) scopeLabel += ` ${scope.split(':')[4] || p.passage}`;
    }
    render(scopeHolder,
      h('div', { id: 'ngram_citedWorksMenu', class: works.length ? 'dropdown' : 'dropdown empty' },
        h('span', { id: 'ngram_citedWorksMenuTitle' }, 'Scope for Exploration'),
        h('br'),
        h('span', { id: 'ngram_currentScope' }, scopeLabel),
        h('div', { class: 'dropdown-content' },
          h('p', {}, clickable('Whole Corpus', () => setScope(null))),
          works.length <= 200 ? works.map(item) : paged(works, item, { tag: 'div', size: 200 }))));
    report.textContent = reported;
  }

  /** Say how texts loaded both as an edition and as tokens were counted. */
  function countingNote({ copies = [], variants = [] } = {}) {
    const once = copies.map(({ text, edition, passages }) => {
      const count = passages === 1 ? '1 passage' : `${passages.toLocaleString('en-US')} passages`;
      return ` Counted once: ${count} loaded both in ${label(app.lib, edition)} and as tokens in ` +
        `${label(app.lib, text)}.`;
    });
    if (once.length) once.push(' To search the tokens, set the scope to a tokenized text.');
    const separately = variants.map(({ text, edition }) =>
      ` Counted separately: ${label(app.lib, text)} and ${label(app.lib, edition)}, because their words differ.`);
    return [...once, ...separately].join('');
  }

  function tokenLinks(item) {
    const urns = item.tokens || [];
    if (!urns.length) return null;
    const name = urn => {
      const [from, to] = (urn.split(':')[4] || urn).split('-').map(part => part.slice(part.lastIndexOf('.') + 1));
      return to ? `${from}–${to}` : from;
    };
    const links = () => urns.map((urn, i) => [i ? ', ' : ' ', urnLink(app, urn, name(urn))]);
    if (urns.length <= 8) return h('span', { class: 'ngram_tokens' }, 'Tokens:', links());
    const details = h('details', { class: 'ngram_tokens' }, h('summary', {}, `Tokens: ${urns.length} matches`));
    details.addEventListener('toggle', () => {
      if (details.open && details.childElementCount === 1) details.append(h('span', {}, links()));
      app.resize?.();
    });
    return details;
  }

  function citationItem(item) {
    const lib = app.lib;
    let text = item.urn;
    try {
      const p = parseCts(item.urn);
      text = `${label(lib, p.text)}, ${item.urn.split(':')[4] || ''}`;
    } catch {
      // Display the identifier as provided.
    }
    const link = urnLink(app, item.urn, text);
    if (link instanceof Element) link.classList.add('app_urn');
    return h('li', {}, link, `  “${item.context ?? ''}”`, tokenLinks(item));
  }

  function citationList(items) {
    const attrs = { class: items.length > 10 ? 'cols' : '' };
    if (items.length <= 100) return h('ol', attrs, items.map(citationItem));
    return paged(items, citationItem, { tag: 'ol', attrs, size: 100 });
  }

  function showNgrams(items, query) {
    ngramContainer.className = items.length ? 'app_visible' : 'app_hidden';
    let page = 0;
    const size = 200;
    const draw = () => {
      const start = page * size;
      const content = h('p', {}, items.slice(start, start + size).map(item => [
        h('span', { class: 'ngram_ngram' },
          `(${item.count})`,
          clickable(item.label, () => drillDown(item, query), { class: 'ngram_string' })),
        ' '
      ]));
      const controls = items.length > size ? h('p', {},
        button('Previous', () => { page--; draw(); }, { disabled: page === 0 }),
        ` ${start + 1}–${Math.min(start + size, items.length)} of ${items.length} `,
        button('Next', () => { page++; draw(); }, { disabled: start + size >= items.length })) : null;
      render(ngramResults, content, controls);
      app.resize?.();
    };
    draw();
  }

  function clearResults() {
    sequence++;
    lastNgram = null;
    ngramContainer.className = 'app_hidden';
    render(ngramResults, h('p'));
    ngramReport.textContent = '';
    citationReport.textContent = '';
    render(citationResults, h('ol', { class: '' }));
  }

  async function execute(query) {
    clearResults();
    const token = sequence;
    const lib = app.lib;
    const started = Date.now();
    try {
      if (!lib) throw new Error('No library loaded.');
      if (query.id === IDS.ngrams) {
        app.message('Getting N-Grams. Please be patient…', 1, 'explore');
      } else if (query.id === IDS.string) {
        app.message(`Searching for string "${query.options.query}". Please be patient…`, 1, 'explore');
      } else {
        app.message(`Searching for tokens "${query.options.query}". Please be patient…`, 1, 'explore');
      }
      let selected;
      const result = await runAnalysis(query.id, {
        lib, nodes: scopedNodes(query.scope, lib), scope: query.scope,
        options: query.options, filters: activeFilters(), speakers: query.speakers,
        onSelect: selection => { selected = selection; }
      });
      if (token !== sequence || lib !== app.lib) return;
      const elapsed = Math.floor((Date.now() - started) / 1000);
      const items = result?.items || [];
      if (query.id === IDS.ngrams) {
        lastNgram = query;
        ngramReport.textContent = `${describe(lib, query)} Time: ${elapsed} seconds. Results: ${items.length}.${countingNote(selected)}`;
        showNgrams(items, query);
        app.message(`Fetched ${items.length} NGrams in ${elapsed} seconds.`, 0, 'explore');
      } else {
        render(citationResults, citationList(items));
        citationReport.textContent = (query.id === IDS.string
          ? `${describe(lib, query)} Time: ${elapsed} seconds. Results: ${items.length}.`
          : `${describe(lib, query)} Time: ${elapsed}. Found: ${items.length}.`) + countingNote(selected);
        app.message(`Found ${items.length} passages in ${elapsed} seconds.`, 0, 'explore');
      }
      app.resize?.();
    } catch (error) {
      if (token === sequence) app.message(error.message || String(error), 2, 'explore');
    }
  }

  function drillDown(item, query = lastNgram) {
    app.attempt('explore', () => {
      if (!app.lib) throw new Error('No library loaded.');
      if (!query) return;
      const started = Date.now();
      const lib = app.lib;
      const wanted = new Set(item.urns || []);
      const { units } = analyses.select({
        lib, nodes: scopedNodes(query.scope, lib), filters: activeFilters(), speakers: query.speakers
      });
      const result = findNgram(units.filter(unit => wanted.has(unit.urn)), item.label, {
        ignorePunctuation: query.options.ignorePunctuation
      });
      const spokenBy = query.speakers.length
        ? `; speakers = ${speakerNames(lib, query.speakers, query.scope)}` : '';
      render(citationResults, citationList(result.items));
      const elapsed = Math.floor((Date.now() - started) / 1000);
      citationReport.textContent =
        `Fetched ${result.items.length} passages in ${elapsed} seconds: threshold = ${query.options.threshold}; ` +
        `ignore-punctuation = ${query.options.ignorePunctuation}; queried on '${query.scope || 'Whole Corpus'}'${spokenBy}.`;
      app.message(`Fetched ${result.items.length} passages  in ${elapsed} seconds.`, 0, 'explore');
      app.resize?.();
    });
  }

  function valueContent(value) {
    if (value instanceof Node) return value;
    if (typeof value === 'string' && isUrn(value)) return urnLink(app, value);
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  function passageLink(urn) {
    let text = urn;
    try {
      const p = parseUrn(urn);
      if (p.kind === 'cts') text = label(app.lib, urn);
    } catch {
      // Keep the supplied identifier.
    }
    return urnLink(app, urn, text);
  }

  function renderCustomResult(result) {
    if (!result) return h('p', {}, 'No results.');
    if (result.kind === 'passages') {
      const items = result.items || [];
      if (!items.length) return h('p', {}, 'No results.');
      const item = entry => h('li', {}, passageLink(entry.urn),
        entry.context ? [' ', valueContent(entry.context)] : null, tokenLinks(entry));
      return items.length <= 100 ? h('ol', {}, items.map(item)) : paged(items, item, { size: 100 });
    }
    if (result.kind === 'groups') {
      const items = result.items || [];
      if (!items.length) return h('p', {}, 'No results.');
      const item = group => {
        const urns = group.urns || [];
        const details = h('details', {},
          h('summary', {}, `${group.label} (${group.count ?? urns.length})`));
        let loaded = false;
        details.addEventListener('toggle', () => {
          if (details.open && !loaded) {
            loaded = true;
            const link = urn => h('li', {}, passageLink(urn));
            details.append(urns.length <= 100 ? h('ul', {}, urns.map(link)) : paged(urns, link, { tag: 'ul', size: 100 }));
          }
          app.resize?.();
        });
        return h('li', {}, details);
      };
      return items.length <= 100 ? h('ul', {}, items.map(item)) : paged(items, item, { tag: 'ul', size: 100 });
    }
    if (result.kind === 'table') {
      const columns = result.columns || [];
      const rows = result.rows || [];
      if (!rows.length) return h('p', {}, 'No results.');
      const hasUrns = Array.isArray(result.rowUrns);
      const row = (values, index) => h('tr', {},
        columns.map((_, i) => h('td', {}, valueContent(values[i]))),
        hasUrns ? h('td', {}, result.rowUrns[index] ? passageLink(result.rowUrns[index]) : '') : null);
      const body = h('tbody');
      const table = h('table', {},
        h('thead', {}, h('tr', {}, columns.map(c => h('th', {}, c)), hasUrns ? h('th', {}, 'Passage') : null)),
        body);
      if (rows.length <= 100) {
        render(body, rows.map(row));
        return table;
      }
      let page = 0;
      const controls = h('p');
      const draw = () => {
        const start = page * 100;
        render(body, rows.slice(start, start + 100).map((r, i) => row(r, start + i)));
        render(controls,
          button('Previous', () => { page--; draw(); }, { disabled: page === 0 }),
          ` ${start + 1}–${Math.min(start + 100, rows.length)} of ${rows.length} `,
          button('Next', () => { page++; draw(); }, { disabled: start + 100 >= rows.length }));
        app.resize?.();
      };
      draw();
      return h('div', {}, table, controls);
    }
    return h('p', {}, 'The analysis returned an unsupported result.');
  }

  let customPanels = new Map();

  function clearCustomResults() {
    customSequence++;
    for (const panel of customPanels.values()) render(panel.output);
  }

  function customPanel(analysis) {
    const fields = [];
    const output = h('div', { class: 'ngram_analysisResults' });
    const form = h('form', {
      onsubmit: async e => {
        e.preventDefault();
        const lib = app.lib;
        if (!lib) {
          app.message('No library loaded.', 2, 'explore');
          return;
        }
        const token = customSequence;
        const run = ++panel.run;
        try {
          const options = {};
          for (const field of fields) options[field.name] = field.read();
          render(output, h('p', {}, 'Running analysis…'));
          let selected;
          const result = await runAnalysis(analysis.id, {
            lib, nodes: scopedNodes(scope, lib), scope, options, filters: activeFilters(), speakers,
            onSelect: selection => { selected = selection; }
          });
          if (token !== customSequence || run !== panel.run || lib !== app.lib) return;
          render(output, renderCustomResult(result), h('p', {}, countingNote(selected)));
        } catch (error) {
          if (token !== customSequence || run !== panel.run) return;
          render(output, h('p', {}, error.message || String(error)));
          app.message(error.message || String(error), 2, 'explore');
        }
        app.resize?.();
      }
    });
    const panel = { analysis, output, element: null, run: 0 };

    (analysis.options || []).forEach((option, index) => {
      const id = `ngram_analysis_${encodeURIComponent(analysis.id)}_${index}`;
      let input;
      let read;
      if (option.type === 'checkbox') {
        input = h('input', { id, type: 'checkbox', checked: Boolean(option.default) });
        read = () => input.checked;
      } else if (option.type === 'select') {
        const choices = choiceEntries(option.choices);
        input = select({ id }, choices.map((c, i) => [String(i), String(c.label)]));
        const initial = choices.findIndex(c => String(c.value) === String(option.default));
        if (initial >= 0) input.value = String(initial);
        read = () => choices[Number(input.value)]?.value;
      } else if (option.type === 'number') {
        input = h('input', {
          id, type: 'number', step: option.step ?? 'any',
          min: option.min, max: option.max,
          value: option.default ?? ''
        });
        read = () => {
          if (input.value === '') {
            if (option.default !== undefined && option.default !== null) return option.default;
            throw new Error(`${option.label || option.name} requires a number.`);
          }
          const value = Number(input.value);
          if (!Number.isFinite(value)) throw new Error(`${option.label || option.name} requires a number.`);
          return value;
        };
      } else {
        input = h('input', { id, type: 'text', value: option.default ?? '' });
        read = () => input.value;
      }
      fields.push({ name: option.name, read });
      form.append(h('p', {}, h('label', { for: id }, `${option.label || option.name} `), input));
    });
    form.append(h('button', { type: 'submit' }, 'Run'));
    panel.element = h('div', { class: 'ngram_additionalAnalysis', style: { marginBottom: '1em' } },
      h('h3', {}, analysis.label), form, output);
    return panel;
  }

  function drawAdditional() {
    let available = [];
    try {
      available = [...analyses.analyses.values()].filter(a => {
        if (builtinIds.has(a.id)) return false;
        if (!a.appliesTo) return true;
        if (!app.lib) return false;
        try {
          return Boolean(a.appliesTo(app.lib, scope));
        } catch {
          return false;
        }
      });
    } catch {
      available = [];
    }
    const nextPanels = new Map();
    for (const analysis of available) {
      const existing = customPanels.get(analysis.id);
      nextPanels.set(analysis.id, existing && existing.analysis === analysis ? existing : customPanel(analysis));
    }
    customPanels = nextPanels;
    if (!available.length) {
      render(additional);
      additional.style.display = 'none';
      return;
    }
    additional.style.display = 'block';
    render(additional, h('h2', {}, 'Additional Analyses'), [...nextPanels.values()].map(p => p.element));
  }

  const changeScope = setScope;

  function reset() {
    scope = null;
    history = [];
    filters = [];
    speakers = [];
    const lib = app.lib;
    const first = lib?.nodes?.[0];
    reported = first ? first.urn : (lib ? '' : PLACEHOLDER);
    nSelect.value = '1';
    threshold.value = '3';
    filterString.value = '';
    ignorePunctuation.checked = true;
    stringInput.value = '';
    tokenInput.value = '';
    proximity.value = '20';
    clearResults();
    customPanels = new Map();
    customSequence++;
    drawHistory();
    drawScope();
    drawSpeakers();
    drawAdditional();
  }

  function open(urn) {
    return app.attempt('explore', () => {
      if (!app.lib) throw new Error('No library loaded.');
      if (urn === null || urn === undefined || urn === '') {
        changeScope(null);
        return true;
      }
      const parsed = parseCts(urn);
      changeScope(parsed.raw || urn);
      return true;
    });
  }

  analyses.subscribe(() => {
    drawAdditional();
    app.resize?.();
  });

  reset();
  return {
    element,
    reset,
    open,
    setScope: changeScope,
    setFilters(nextFilters = []) {
      filters = [...nextFilters];
      clearResults();
      clearCustomResults();
    }
  };
}
