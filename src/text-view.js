// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { h, render, button, clickable, dropdown, richText, urnLink, paged } from './dom.js';
import { parseCts, parseCite, parseUrn, ctsContains, citeMatches } from './urn.js';
import { getPassages, textLabel, objectLabel, adjacentPassage, collectionsForModel } from './cex.js';
import { analyses } from './analysis.js';
import { isRtl } from './text-analysis.js';

const PLACEHOLDER = 'urn:cts:ns:group.work.version.exemplar:passage';
const PAGE_SIZE = 500;

function safeLabel(lib, urn) {
  try {
    return textLabel(lib, urn) || urn;
  } catch {
    return urn;
  }
}

function passageComponent(parsed) {
  const raw = parsed.raw || '';
  return raw.split(':')[4] ?? parsed.passage;
}

function tryParse(value) {
  try {
    return parseUrn(value);
  } catch {
    return null;
  }
}

function addTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function buildAnnotations(lib) {
  const dse = new Map();
  if (!lib) return { dse, comments: [] };
  for (const collection of collectionsForModel(lib, 'dsemodel') || []) {
    for (const object of collection.objects || []) {
      const values = object.values || {};
      const passage = values.passage ?? Object.entries(values).find(([key]) =>
        key.startsWith('urn:cite2:') && key.endsWith('.passage:'))?.[1];
      if (passage) addTo(dse, passage, object);
    }
  }
  const hasCommentary = (lib.dataModels || []).some(d =>
    String(d.model || '').split(':').pop() === 'commentarymodel');
  const comments = [];
  if (hasCommentary) {
    for (const relation of lib.relations || []) {
      if (relation.relation !== 'urn:cite2:cite:verbs.v1:commentsOn') continue;
      const comment = tryParse(relation.urn1);
      const target = tryParse(relation.urn2);
      if (!comment || !target) continue;
      let sources = [relation.urn1];
      if (comment.kind === 'cite' && !comment.version) {
        sources = [];
        for (const object of lib.objects.values()) {
          if (citeMatches(relation.urn1, object.urn) && parseCite(object.urn).version) {
            sources.push(object.urn);
          }
        }
      }
      for (const source of sources) {
        comments.push({ comment: source, text: relation.urn2, target });
      }
    }
  }
  return { dse, comments };
}

/** All CTS references that contain the given node. */
function ancestors(urn) {
  const p = parseCts(urn);
  const parts = [p.textGroup, p.work, p.version, p.exemplar].filter(Boolean);
  const texts = [`urn:cts:${p.namespace}::`];
  for (let i = 1; i <= parts.length; i++) {
    texts.push(`urn:cts:${p.namespace}:${parts.slice(0, i).join('.')}:`);
  }
  const citation = p.passage ? p.passage.split('.') : [];
  const passages = [''];
  for (let i = 1; i <= citation.length; i++) passages.push(citation.slice(0, i).join('.'));
  const result = [];
  for (const text of texts) for (const passage of passages) result.push(text + passage);
  return result;
}

function sidebarList(items, renderItem, size = 100) {
  if (items.length <= size) return h('ul', {}, items.map(renderItem));
  return paged(items, renderItem, { tag: 'ul', size });
}

function plainLink(app, urn, label = urn) {
  return h('a', {
    href: `?urn=${encodeURIComponent(urn)}`,
    title: urn,
    onclick: e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      app.open(urn);
    }
  }, label);
}

export function createTextView(app) {
  const element = h('div', { id: 'o2_Container' });
  let annotations = buildAnnotations(null);
  let current = '';
  let displayed = '';
  let nodes = [];
  let history = [];
  let previous = null;
  let next = null;
  let versions = 0;
  let page = 0;
  let generation = 0;
  const enabledViews = new Set();

  const worksHolder = h('div', { style: { display: 'contents' } });
  const dseContainer = h('div', { id: 'o2_mappedDseContainer', class: 'app_hidden' });
  const commentContainer = h('div', { id: 'o2_mappedCommentContainer', class: 'app_hidden' });
  const mappingHolder = h('div', { style: { display: 'contents' } });
  const currentReport = h('p', { id: 'o2_reportingCurrentUrn', class: 'app_reportingCurrentUrn' });
  const historyHolder = h('div', { style: { display: 'contents' } });
  const passages = h('div', { id: 'o2_xmlPassageContainer' });
  const extensionControls = h('div', { class: 'o2_passageViewControls', style: { display: 'none' } });
  const topNav = h('div', { id: 'o2_navButtonContainer_top' });
  const bottomNav = h('div', { id: 'o2_navButtonContainer_bottom' });

  const input = h('input', {
    id: 'o2_urnInput', type: 'text', size: 50, class: 'false',
    'aria-label': 'CTS URN',
    oninput: () => validate(),
    onkeyup: e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        open(input.value);
      } else {
        validate();
      }
    }
  });
  const retrieve = button('Invalid URN', () => open(input.value), { disabled: true });
  const allVersions = button('See All Versions of Passage', () => {
    app.attempt('text', () => {
      if (!app.lib || !current) return;
      const p = parseCts(current);
      const work = p.workUrn + passageComponent(p);
      const found = getPassages(app.lib, work);
      displayed = work;
      nodes = found;
      page = 0;
      drawPassages();
      drawMappings();
      if (!found.length) app.message(`No passages found for ${work}.`, 2, 'text');
    });
  }, { disabled: true });

  render(element,
    h('div', { id: '02_sidebar', class: 'app_sidebarDiv' }, worksHolder, mappingHolder),
    app.messageElement('text'),
    currentReport,
    h('p', { id: 'o2_urnInputP' }, input, retrieve, allVersions, h('br')),
    h('div', { id: 'o2_passageContainer' },
      historyHolder, topNav, extensionControls, passages, bottomNav));

  function valid(value) {
    try {
      parseCts(value);
      return true;
    } catch {
      return false;
    }
  }

  function validate() {
    const ok = valid(input.value);
    input.className = String(ok);
    retrieve.disabled = !ok;
    retrieve.textContent = ok ? 'Retrieve Passage' : 'Invalid URN';
    input.setAttribute('aria-invalid', String(!ok));
  }

  function citedWorks() {
    if (!app.lib) return [];
    return [...app.lib.byText.entries()].filter(([, list]) => list.length).map(([urn]) => urn);
  }

  function firstNode(work) {
    return app.lib?.byText.get(work)?.[0] || null;
  }

  function drawWorks() {
    const lib = app.lib;
    const works = citedWorks();
    const item = work => {
      const entry = lib.catalog.get(work);
      return h('p', {},
        clickable(safeLabel(lib, work), () => {
          const first = firstNode(work);
          if (!first) return;
          input.value = first.urn;
          validate();
          clearPassage();
        }),
        h('br'), `( ${entry?.citationScheme || ''} )`);
    };
    let items;
    if (works.length <= 200) {
      items = works.map(item);
    } else {
      items = [paged(works, item, { tag: 'div', size: 200 })];
    }
    render(worksHolder, dropdown('o2_citedWorksMenu', 'Cited Works', items, { id: 'o2_citedWorksMenuTitle' }));
  }

  function drawHistory() {
    const item = entry => h('p', {
      style: { cursor: 'pointer' },
      role: 'link',
      tabindex: '0',
      title: entry.urn,
      onclick: () => open(entry.urn),
      onkeydown: e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          open(entry.urn);
        }
      }
    }, `${entry.index}: ${entry.label}`);
    const reversed = history.slice().reverse();
    const items = reversed.length <= 100
      ? reversed.map(item)
      : [paged(reversed, item, { tag: 'div', size: 100 })];
    render(historyHolder, dropdown('o2_urnHistoryMenu', 'Text Passage History', items));
  }

  function drawNavigation() {
    for (const container of [topNav, bottomNav]) {
      render(container,
        button('←', () => { if (previous) open(previous); }, {
          class: 'navButton', disabled: !previous, title: previous || 'Previous passage',
          'aria-label': 'Previous passage'
        }),
        button('→', () => { if (next) open(next); }, {
          class: 'navButton', disabled: !next, title: next || 'Next passage',
          'aria-label': 'Next passage'
        }));
    }
    allVersions.disabled = !(versions > 0);
  }

  function commentsForDisplayed() {
    const lib = app.lib;
    const all = [];
    const markers = new Map();
    if (!lib || !nodes.length || !annotations.comments.length) return { all, markers };

    const exact = new Set(nodes.map(n => n.urn));
    const containing = new Set();
    for (const node of nodes) {
      try {
        for (const ancestor of ancestors(node.urn)) containing.add(ancestor);
      } catch {
        containing.add(node.urn);
      }
    }
    const seen = new Set();
    const add = (comment, text) => {
      const key = `${comment}\n${text}`;
      if (seen.has(key)) return;
      seen.add(key);
      all.push({ comment, text });
      if (exact.has(text)) addTo(markers, text, comment);
    };

    for (const c of annotations.comments) {
      if (c.target.kind !== 'cts') continue;
      const targetKey = c.target.text + c.target.passage;
      if (c.target.isRange && !exact.has(c.text)) {
        let ranged = [];
        try {
          ranged = getPassages(lib, c.text);
        } catch {
          ranged = [];
        }
        const rangeSet = new Set(ranged.map(n => n.urn));
        let matched = false;
        for (const node of nodes) {
          if (rangeSet.has(node.urn)) {
            add(c.comment, node.urn);
            matched = true;
          }
        }
        if (!matched && exact.has(c.comment)) add(c.comment, c.text);
        continue;
      }
      let matches = exact.has(c.text) || containing.has(targetKey) || exact.has(c.comment);
      if (!matches && c.target.passage && c.target.subref) {
        matches = nodes.some(n => ctsContains(c.text, n.urn));
      }
      if (matches) add(c.comment, c.text);
    }
    return { all, markers };
  }

  let displayedComments = { all: [], markers: new Map() };

  function drawMappings() {
    const lib = app.lib;
    displayedComments = commentsForDisplayed();
    const dseObjects = [];
    const seen = new Set();
    // Preserve the order of DSE records in the library.
    const displayedUrns = new Set(nodes.map(n => n.urn));
    for (const [passage, objects] of annotations.dse) {
      if (displayedUrns.has(passage)) {
        for (const object of objects) {
          if (!seen.has(object.urn)) {
            seen.add(object.urn);
            dseObjects.push(object);
          }
        }
      }
    }
    dseContainer.className = dseObjects.length ? 'app_visible' : 'app_hidden';
    render(dseContainer, h('h2', {}, 'DSE Mapped Passages'),
      nodes.length
        ? sidebarList(dseObjects, object => h('li', { class: 'citeLinks_linkItem' },
          plainLink(app, object.urn, objectLabel(lib, object))))
        : h('p', {}, 'None'));

    const groups = new Map();
    const seenComments = new Set();
    for (const c of displayedComments.all) {
      if (seenComments.has(c.comment)) continue;
      seenComments.add(c.comment);
      const p = parseUrn(c.comment);
      const group = p.kind === 'cts' ? p.text : p.collectionUrn;
      addTo(groups, group, c);
    }
    const distinct = [...groups.values()].flat();
    commentContainer.className = displayedComments.all.length ? 'app_visible' : 'app_hidden';
    render(commentContainer, h('h2', {}, 'Commentaries'),
      nodes.length
        ? sidebarList(distinct, c => h('li', {},
          plainLink(app, c.comment), ' comments on ', plainLink(app, c.text)))
        : h('p', {}, 'None'));
    render(mappingHolder, lib ? h('div', {}, dseContainer, commentContainer) : null);
  }

  function applies(view, lib, node) {
    try {
      return !view.appliesTo || Boolean(view.appliesTo(lib, node));
    } catch {
      return false;
    }
  }

  function marker(className, symbol, urn) {
    return h('span', {
      class: className,
      role: 'link',
      tabindex: '0',
      title: urn,
      onclick: () => app.open(urn),
      onkeydown: e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          app.open(urn);
        }
      }
    }, symbol);
  }

  function renderExtension(view, lib, node) {
    const container = h('div', { class: 'o2_passageView', 'data-passage-view': view.id });
    const token = generation;
    const setContent = value => {
      if (token !== generation || !enabledViews.has(view.id)) return;
      if (value === null || value === undefined) {
        render(container);
      } else if (value instanceof Node) {
        render(container, value);
      } else {
        render(container, String(value));
      }
      app.resize?.();
    };
    const fail = error => {
      if (token !== generation) return;
      render(container, h('p', {}, `Unable to display ${view.label}: ${error?.message || error}`));
    };
    try {
      const result = view.render({ lib, node });
      if (result && typeof result.then === 'function') result.then(setContent, fail);
      else setContent(result);
    } catch (error) {
      fail(error);
    }
    return container;
  }

  function drawPassages() {
    generation++;
    const lib = app.lib;
    if (!lib) {
      render(passages);
      render(extensionControls);
      extensionControls.style.display = 'none';
      return;
    }

    const registered = [...analyses.passageViews.values()];
    const applicable = registered.filter(view => nodes.some(node => applies(view, lib, node)));
    render(extensionControls, applicable.map(view => h('label', {
      style: { marginRight: '1em', fontSize: '85%' }
    },
      h('input', {
        type: 'checkbox',
        checked: enabledViews.has(view.id),
        onchange: e => {
          if (e.target.checked) enabledViews.add(view.id);
          else enabledViews.delete(view.id);
          drawPassages();
          app.resize?.();
        }
      }),
      ` ${view.label}`)));
    extensionControls.style.display = applicable.length ? 'block' : 'none';

    const active = applicable.filter(view => enabledViews.has(view.id));
    const start = page * PAGE_SIZE;
    const visible = nodes.length > PAGE_SIZE ? nodes.slice(start, start + PAGE_SIZE) : nodes;
    const groups = new Map();
    for (const node of visible) addTo(groups, node.text || parseCts(node.urn).text, node);

    const suffix = displayed ? passageComponent(parseCts(displayed)) : '';
    const containers = [];
    for (const [text, group] of groups) {
      const versionUrn = text + suffix;
      const exemplar = Boolean(parseCts(text).exemplar);
      const blocks = new Map();
      for (const node of group) {
        let key = text;
        if (exemplar) {
          const p = parseCts(node.urn);
          key = p.text + p.passage.split('.').slice(0, -1).join('.');
        }
        addTo(blocks, key, node);
      }
      containers.push(h('div', { class: 'o2_versionContainer' },
        h('p', { class: 'o2_versionDescription ltr' },
          h('span', {}, safeLabel(lib, text)),
          urnLink(app, versionUrn, versionUrn)),
        [...blocks.values()].map(block => h('div', { class: 'o2_citationBlock' },
          block.map(node => {
            const p = parseCts(node.urn);
            const content = String(node.content ?? '');
            const direction = isRtl(content) ? 'rtl' : 'ltr';
            const length = content.length < 20 ? 'short' : 'long';
            const paragraph = h('p', { class: `o2_textPassage ${direction} ${length}`, lang: node.language || null },
              h('span', { class: 'o2_passage', id: `node_${node.urn}` },
                h('span', { class: 'o2_passageUrn' }, passageComponent(p)),
                (annotations.dse.get(node.urn) || []).map(o => marker('o2_passageInDse', '▴', o.urn)),
                (displayedComments.markers.get(node.urn) || []).map(c => marker('o2_commentary', '*', c)),
                richText(app, content)));
            const extensions = active.filter(view => applies(view, lib, node));
            if (!extensions.length) return paragraph;
            return h('div', { class: 'o2_annotatedPassage' },
              paragraph, extensions.map(view => renderExtension(view, lib, node)));
          })))));
    }

    if (!nodes.length && displayed) {
      containers.push(h('div', { class: 'o2_warnNoText' }, `No passages found for ${displayed}.`));
    }
    let pagination = null;
    if (nodes.length > PAGE_SIZE) {
      pagination = h('p', { style: { clear: 'both' } },
        button('Previous page', () => { page--; drawPassages(); }, { disabled: page === 0 }),
        ` ${start + 1}–${Math.min(start + PAGE_SIZE, nodes.length)} of ${nodes.length} `,
        button('Next page', () => { page++; drawPassages(); }, { disabled: start + PAGE_SIZE >= nodes.length }));
    }
    render(passages, containers, pagination);
  }

  function clearPassage() {
    displayed = '';
    nodes = [];
    versions = 0;
    page = 0;
    drawMappings();
    drawPassages();
    drawNavigation();
  }

  function open(value) {
    if (!app.lib) {
      app.message('No library loaded.', 2, 'text');
      return false;
    }
    let parsed;
    try {
      parsed = parseCts(value);
    } catch {
      app.message('Invalid URN. Current URN not changed.', 2, 'text');
      validate();
      return false;
    }
    return app.attempt('text', () => {
      const started = Date.now();
      const lib = app.lib;
      const urn = parsed.raw || value;
      app.message('Retrieving passage…', 1, 'text');
      const found = getPassages(lib, urn);

      current = urn;
      displayed = urn;
      input.value = urn;
      currentReport.textContent = urn;
      validate();

      history.push({ index: history.length + 1, urn, label: safeLabel(lib, urn) });

      versions = [...lib.catalog.keys()].filter(key => {
        try {
          const c = parseCts(key);
          return c.namespace === parsed.namespace && c.textGroup === parsed.textGroup && c.work === parsed.work;
        } catch {
          return false;
        }
      }).length;

      nodes = found;
      page = 0;
      const adjacent = direction => {
        try {
          return adjacentPassage(lib, urn, direction) || null;
        } catch {
          return null;
        }
      };
      previous = adjacent(-1);
      next = adjacent(1);

      drawHistory();
      drawMappings();
      drawPassages();
      drawNavigation();
      app.resize?.();

      const elapsed = (Date.now() - started) / 1000;
      if (found.length) {
        app.message(`Fetched ${found.length} citation objects in ${elapsed} seconds.`, 0, 'text');
      } else {
        app.message(`No passages found for ${urn}.`, 2, 'text');
      }
      return true;
    });
  }

  function reset() {
    const lib = app.lib;
    current = '';
    displayed = '';
    nodes = [];
    history = [];
    previous = null;
    next = null;
    versions = 0;
    page = 0;
    enabledViews.clear();
    try {
      annotations = buildAnnotations(lib);
    } catch (error) {
      annotations = { dse: new Map(), comments: [] };
      app.message(`Unable to load text mappings: ${error.message}`, 2, 'text');
    }
    const works = citedWorks();
    const first = works.length ? firstNode(works[0]) : null;
    current = first ? first.urn : (lib ? '' : PLACEHOLDER);
    input.value = current;
    currentReport.textContent = current;
    validate();
    drawWorks();
    drawHistory();
    drawMappings();
    drawPassages();
    drawNavigation();
    if (!lib) {
      passages.append(h('p', {}, 'No library loaded.'));
    } else if (!works.length) {
      passages.append(h('div', { class: 'o2_warnNoText' }, 'No texts in this library.'));
    }
  }

  analyses.subscribe(() => {
    for (const id of enabledViews) {
      if (!analyses.passageViews.has(id)) enabledViews.delete(id);
    }
    drawPassages();
    app.resize?.();
  });

  reset();
  return { element, reset, open };
}
