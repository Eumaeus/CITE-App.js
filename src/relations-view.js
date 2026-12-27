// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { h, render, button, dropdown, select, urnLink, paged } from './dom.js';
import { objectLabel } from './cex.js';
import { parseCts, ctsWorkContains } from './urn.js';
import { tryParse, citeParts, matchingCollections, resolveObjects, findRelations } from './object-query.js';

export function createRelationsView(app) {
  let state = initialState();

  function initialState() {
    return { urn: '', filter: '', found: [], history: [], searched: false, error: '' };
  }

  const historyBox = h('div');
  const filterBox = h('span');
  const report = h('p', { id: 'relations_reportingCurrentSearch', class: 'app_reportingCurrentUrn' });
  const results = h('div', { id: 'relations_relationsContainer' });

  const input = h('input', {
    id: 'relations_urnInput', type: 'text', size: 50,
    'aria-label': 'CTS or CITE URN',
    oninput: updateButton,
    onkeydown: e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        open(input.value);
      }
    }
  });
  const findButton = button('Invalid URN', () => open(input.value), {
    id: 'relations_findRelationsButton', disabled: true
  });
  const allButton = button('Show All Relations', () => showAll());

  const element = h('div', { id: 'relations_Container' },
    h('div', { id: 'relations_sidebar', class: 'app_sidebarDiv' },
      historyBox,
      h('h2', {}, 'Find URNs in Relations'),
      h('p', { id: 'relations_urnInputP' },
        h('label', { for: 'nrelations_verbFilterSelect' }, 'Filter by Relation'),
        filterBox, h('br'), input, findButton, h('br'), allButton)),
    app.messageElement('relations'),
    report,
    results);

  function updateButton() {
    const valid = Boolean(app.lib && tryParse(input.value.trim()));
    input.className = String(valid);
    findButton.disabled = !valid;
    findButton.textContent = valid ? 'Find Relations' : 'Invalid URN';
  }

  function verbLabel(verb) {
    const lib = app.lib;
    if (!verb) return '< nothing specified >';
    if (lib) {
      try {
        const resolved = resolveObjects(lib, verb);
        if (resolved.mode === 'object' && resolved.objects[0]) {
          return objectLabel(lib, resolved.objects[0]);
        }
      } catch { /* Use the verb identifier when it is not cataloged. */ }
    }
    const p = tryParse(verb);
    return p?.kind === 'cite' && p.object ? p.object : verb;
  }

  function hasText(urn) {
    const lib = app.lib;
    if (!lib) return false;
    const p = parseCts(urn);
    const work = p.textGroup ? `urn:cts:${p.namespace}:${[p.textGroup, p.work].filter(Boolean).join('.')}:` : p.text;
    for (const key of [...(lib.catalog?.keys() || []), ...(lib.byText?.keys() || [])]) {
      try {
        if (ctsWorkContains(work, key)) return true;
      } catch { /* Ignore invalid catalog entries. */ }
    }
    return false;
  }

  function resource(urn) {
    const p = tryParse(urn);
    if (!p) return h('li', {}, urn || '');
    let content;
    if (p.kind === 'cts') {
      content = hasText(urn)
        ? urnLink(app, urn, urn)
        : [h('span', {}, urn), h('br'), '[text not in this library]'];
    } else {
      const c = citeParts(urn);
      let resolved = null;
      try { resolved = resolveObjects(app.lib, urn); } catch { /* Report missing resource below. */ }
      if (resolved) {
        let label;
        if (c.mode === 'object' && resolved.mode === 'object') label = objectLabel(app.lib, resolved.objects[0]);
        else if (c.mode === 'collection') label = resolved.collection.description;
        else label = c.base;
        content = urnLink(app, c.base, label);
      } else if (c.mode === 'object') {
        content = `Object ${c.base} not in Library`;
      } else {
        content = matchingCollections(app.lib, urn).length ? `Range ${c.base} not in Library` : 'Collection not in library.';
      }
    }
    return h('li', { class: 'citeLinks_linkItem' }, content, ' ',
      h('a', {
        href: '#',
        class: 'app_clickable',
        title: `Find relations for ${urn}`,
        onclick: e => {
          e.preventDefault();
          open(urn);
        }
      }, '[Find in Relations]'));
  }

  function drawFilter() {
    const verbs = [...new Set((app.lib?.relations || []).map(r => r.relation))];
    render(filterBox, select({
      id: 'nrelations_verbFilterSelect',
      onchange: e => {
        state.filter = e.target.value === 'None' ? '' : e.target.value;
        if (state.searched) search(false);
        else drawResults();
      }
    }, [['None', 'All Relations'], ...verbs.map(v => [v, verbLabel(v)])], state.filter || 'None'));
  }

  function drawHistory() {
    const items = state.history.slice(0, 100).map(item => {
      const text = item.filter
        ? `${item.urn || 'All relations'} filtered by “${verbLabel(item.filter)}”.`
        : `${item.urn || 'All relations'}.`;
      const restore = () => {
        state.filter = item.filter;
        state.urn = item.urn;
        input.value = item.urn;
        drawFilter();
        updateButton();
        search(true);
      };
      return h('p', {
        class: 'app_clickable', role: 'link', tabindex: '0',
        onclick: restore,
        onkeydown: e => {
          if (e.key === 'Enter') { e.preventDefault(); restore(); }
        }
      }, text);
    });
    const menu = dropdown('relations_previousMenu', 'History', items);
    const content = menu.querySelector('.dropdown-content');
    content.style.maxHeight = '400px';
    content.style.overflowY = 'auto';
    render(historyBox, menu);
  }

  function drawResults() {
    const description = state.searched ? (state.urn || 'All relations') : '[ no URN requested ]';
    render(report, description,
      state.filter ? ` filtered by ${state.filter}` : '',
      ` (${state.found.length} relations.)`);

    let message = null;
    if (state.error) message = h('p', { role: 'alert' }, state.error);
    else if (!app.lib) message = h('p', {}, 'No library loaded.');
    else if (!app.lib.relations?.length) message = h('p', {}, 'This library contains no relations.');
    else if (!state.searched) message = h('p', {}, 'Enter a CTS or CITE URN to find relations.');
    else if (!state.found.length) message = h('p', {}, 'No matching relations found.');

    const list = paged(state.found, r => {
      const verb = tryParse(r.relation);
      let verbContent = verbLabel(r.relation);
      if (verb?.kind === 'cite') {
        try {
          const resolved = resolveObjects(app.lib, r.relation);
          if (resolved.mode === 'object') verbContent = urnLink(app, resolved.urn, verbContent);
        } catch { /* Keep the plain verb label. */ }
      }
      return h('li', { class: 'relations_listItem' },
        h('ul', { class: 'relation_listItemList' },
          resource(r.urn1),
          h('li', {}, verbContent),
          resource(r.urn2)));
    }, { tag: 'ul', attrs: { id: 'relations_relationsList' }, size: 100 });

    render(results, message, list);
    results.scrollTop = 0;
    app.resize?.();
  }

  function search(record = true) {
    try {
      if (!app.lib) throw new Error('No library loaded.');
      if (state.urn) {
        state.found = findRelations(app.lib, state.urn, state.filter);
      } else {
        const relations = app.lib.relations || [];
        state.found = relations
          .filter(r => !state.filter || r.relation === state.filter)
          .sort((a, b) => a.urn1 < b.urn1 ? -1 : a.urn1 > b.urn1 ? 1 : 0);
      }
      state.error = '';
      state.searched = true;
      const item = { urn: state.urn, filter: state.filter };
      state.history = [item, ...state.history.filter(old => old.urn !== item.urn || old.filter !== item.filter)];
      drawHistory();
      drawResults();
      return true;
    } catch (e) {
      state.error = e.message || String(e);
      state.found = [];
      app.message(state.error, 2, 'relations');
      drawResults();
      return false;
    }
  }

  function open(urn, options = {}) {
    const value = String(urn ?? '').trim();
    input.value = value;
    updateButton();
    if (options && typeof options === 'object') {
      const filter = options.filter ?? options.relation;
      if (filter !== undefined) {
        state.filter = filter === 'None' ? '' : (filter || '');
        drawFilter();
      }
    }
    if (!tryParse(value)) {
      state.urn = '';
      state.searched = false;
      state.found = [];
      state.error = `Invalid URN: ${value}. Enter a CTS or CITE2 URN.`;
      app.message(state.error, 2, 'relations');
      drawResults();
      return false;
    }
    state.urn = value;
    return search(true);
  }

  function showAll() {
    state.urn = '';
    input.value = '';
    updateButton();
    search(true);
  }

  function reset() {
    state = initialState();
    input.value = '';
    allButton.disabled = !app.lib?.relations?.length;
    drawFilter();
    drawHistory();
    updateButton();
    drawResults();
  }

  reset();
  return { element, reset, open, show() { /* Preserve the current search between tabs. */ } };
}
