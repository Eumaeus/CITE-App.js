// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { h, render, button, dropdown, select, urnLink, richText, propertyUrn, paged, safeUrl, labelFor } from './dom.js';
import { objectLabel, getPassages, collectionsForModel } from './cex.js';
import { parseCts, ctsWorkContains } from './urn.js';
import {
  tryParse, citeParts, labelPropertyName, isOrdered, propertyType, numeric, valueOf,
  urnSimilar, collectionObjects, matchingCollections, resolveObjects, controlledVocabulary,
  queryObjects, describeQuery, modelCollections, roiFromUrn, findRelations
} from './object-query.js';

const MAX_PAGE = 100;
const COMMENT_VERB = 'urn:cite2:cite:verbs.v1:commentsOn';

function defaultQuery() {
  return {
    collection: '', property: '', type: 'StringType', value: '', value2: '',
    operator: 'eq', regex: false, caseSensitive: false
  };
}

export function createObjectView(app) {
  let state;
  let query = defaultQuery();
  let maps = [];
  let pendingMaps = [];
  let mapTimer = null;
  let index = null;
  let renderedSource = app.useLocalImages;

  const historyBox = h('div');
  const queryBox = h('div', { id: 'object_queryForms' });
  const collectionsBox = h('div', { id: 'object_objectCollectionsContainer' });
  const currentUrn = h('p', { id: 'object_reportingCurrentUrn', class: 'app_reportingCurrentUrn' });
  const searchReport = h('p', { id: 'queryObject_searchReport', class: 'queryObject_formhidden' });
  const breadcrumbs = h('p', { id: 'object_breadcrumbs' });
  const objectContainer = h('div', { id: 'object_objectContainer', 'data-bgtext': 'No Object' });

  const urnInput = h('input', {
    id: 'object_urnInput', type: 'text', size: 40, 'aria-label': 'CITE URN',
    oninput: () => updateInputButtons(),
    onkeydown: e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        open(urnInput.value);
      }
    }
  });
  const retrieveButton = button('Invalid URN', () => open(urnInput.value), { disabled: true });
  const toCollectionButton = button('Browse this Object’s Collection', () => {
    app.attempt('object', () => {
      const p = citeParts(urnInput.value.trim());
      open(p.collectionUrn);
    });
  }, { class: 'app_hidden', disabled: true });

  const offsetInput = h('input', { type: 'text', id: 'object_browseOffset', size: 5, value: '1' });
  const limitInput = h('input', { type: 'text', id: 'object_browseLimit', size: 3, value: '4' });
  const displaySwitch = h('input', {
    type: 'checkbox', name: 'onoffswitch', class: 'onoffswitch-checkbox',
    id: 'object_browseOrListSwitch', 'aria-label': 'Show full objects',
    onchange: e => {
      state.showObjects = e.target.checked;
      drawObjects();
    }
  });

  function changePaging(input, field) {
    const text = input.value.trim();
    const name = field === 'offset' ? 'Offset' : 'Limit';
    let error = '';
    const n = Number(text);
    if (!/^[+-]?\d+$/.test(text)) error = `${name} value must be an integer. '${text}' is not an integer.`;
    else if (n < 1) error = `${name} value must be at least 1.`;
    else if (field === 'offset' && state.objects.length && n > state.objects.length) {
      error = `There are ${state.objects.length} objects in the requested ${state.mode}, so an offset of ${n} is invalid.`;
    } else if (field === 'limit' && n > MAX_PAGE) {
      error = `Show at most ${MAX_PAGE} objects at a time. Use the navigation buttons to see the remaining objects.`;
    }
    if (error) {
      app.message(error, 2, 'object');
      input.value = String(state[field]);
      return;
    }
    state[field] = n;
    drawObjects();
  }
  offsetInput.addEventListener('change', () => changePaging(offsetInput, 'offset'));
  limitInput.addEventListener('change', () => changePaging(limitInput, 'limit'));

  const browseControls = h('div', { id: 'object_browseControls', class: 'app_hidden' },
    h('label', { for: 'object_browseOffset' }, 'Start at'), offsetInput,
    h('label', { for: 'object_browseLimit' }, 'Show'), limitInput,
    h('div', { class: 'onoffswitch' }, displaySwitch,
      h('label', { class: 'onoffswitch-label', for: 'object_browseOrListSwitch', title: 'Switch between listing and showing objects' },
        h('span', { class: 'object_onoffswitch-inner onoffswitch-inner' }),
        h('span', { class: 'object_onoffswitch-switch onoffswitch-switch' }))));

  const element = h('div', { id: 'object_Container' },
    h('div', { id: 'object_sidebar', class: 'app_sidebarDiv' }, queryBox, collectionsBox),
    app.messageElement('object'),
    currentUrn,
    searchReport,
    breadcrumbs,
    h('p', { id: 'object_urnInputP' }, urnInput, retrieveButton, toCollectionButton, browseControls),
    objectContainer);

  function initialState() {
    return {
      mode: 'none', urn: '', collection: null, objects: [], offset: 1, limit: 4,
      showObjects: false, history: [], breadcrumbs: [], queries: [],
      currentQuery: null, error: ''
    };
  }

  function models(name) {
    if (!app.lib) return [];
    const result = collectionsForModel(app.lib, name);
    if (Array.isArray(result)) {
      const collections = result.map(c => typeof c === 'string' ? app.lib.collections.get(c) : c).filter(Boolean);
      // Some CEX tutorials identify the DSE model as "dse".
      if (name === 'dsemodel') {
        for (const c of modelCollections(app.lib, 'dse')) {
          if (!collections.includes(c)) collections.push(c);
        }
      }
      return collections;
    }
    return modelCollections(app.lib, name);
  }

  function getIndex() {
    if (index && index.lib === app.lib) return index;
    const lib = app.lib;
    const objects = name => models(name).flatMap(c => collectionObjects(c));
    const extensions = new Map();
    for (const ext of objects('extensions_text')) {
      const key = valueOf(ext, 'propertyurn');
      if (key && !extensions.has(key)) extensions.set(key, valueOf(ext, 'extendedtype'));
    }
    const dse = objects('dsemodel');
    const dseImages = new Map();
    const dseSurfaces = new Map();
    for (const d of dse) {
      for (const [map, field] of [[dseImages, 'imageroi'], [dseSurfaces, 'surface']]) {
        try {
          const key = citeParts(valueOf(d, field)).base;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(d);
        } catch { /* Ignore malformed references in individual records. */ }
      }
    }
    index = {
      lib, extensions, dse, dseImages, dseSurfaces,
      binary: objects('binaryimg'),
      images: new Set(models('imagemodel').map(c => c.urn)),
      dseCollections: new Set(models('dsemodel').map(c => c.urn)),
      commentary: models('commentarymodel').length > 0 ||
        Boolean(lib?.dataModels?.some(d => String(d.model).endsWith(':commentarymodel')))
    };
    return index;
  }

  function navigate(urn) {
    if (typeof app.open === 'function') app.open(urn);
    else if (tryParse(urn)?.kind === 'cts') {
      app.views.text?.open(urn);
      app.changeTab('text');
    } else {
      open(urn);
      app.changeTab('object');
    }
  }

  function actionLink(label, urn, action, attrs = {}) {
    return h('a', {
      href: `?urn=${encodeURIComponent(urn)}`,
      title: urn,
      ...attrs,
      onclick: e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        app.attempt('object', action);
      }
    }, label);
  }

  function resourceLink(urn, labeled = true) {
    return urnLink(app, urn, labeled ? labelFor(app.lib, urn) : urn);
  }

  function cleanupMaps() {
    clearTimeout(mapTimer);
    mapTimer = null;
    pendingMaps = [];
    for (const entry of maps) {
      try {
        if (entry.fullscreen) {
          const control = entry.fullscreen;
          // The fullscreen plugin also listens on document.
          if (control._handleFullscreenChange && window.L?.DomEvent) {
            for (const event of ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange']) {
              window.L.DomEvent.removeListener(document, event, control._handleFullscreenChange, control);
            }
          }
        }
        // Leaflet 1.3 schedules a zoom callback that must not run after removal.
        entry.map._animatingZoom = false;
        entry.map.stop();
        entry.map.remove();
      } catch (e) {
        console.warn('Unable to remove map.', e);
      }
    }
    maps = [];
  }

  function visible() {
    return element.isConnected && element.getClientRects().length > 0;
  }

  function scheduleMaps() {
    clearTimeout(mapTimer);
    mapTimer = setTimeout(() => {
      mapTimer = null;
      if (!visible()) return;
      const waiting = pendingMaps;
      pendingMaps = [];
      for (const item of waiting) initializeMap(item);
    }, 0);
  }

  function initializeMap({ el, type, data, label }) {
    const L = window.L;
    if (!L) {
      render(el, `Map library is unavailable. ${data.raw}`);
      return;
    }
    let entry = null;
    try {
      const map = L.map(el);
      entry = { map, el, fullscreen: null };
      maps.push(entry);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 18
      }).addTo(map);
      if (type === 'latlong') {
        map.setView([data.lat, data.lon], 13);
        L.marker([data.lat, data.lon]).addTo(map).bindPopup(h('span', {}, label));
      } else {
        const layer = L.geoJSON(data.json);
        layer.addTo(map);
        const bounds = layer.getBounds();
        if (bounds.isValid()) {
          map.fitBounds(bounds, { maxZoom: 18, animate: false });
          map.setZoom(Math.max(map.getMinZoom(), map.getZoom() - 3), { animate: false });
        } else {
          map.setView([0, 0], 2);
        }
      }
      if (L.control?.fullscreen) {
        entry.fullscreen = L.control.fullscreen({
          position: 'topleft',
          title: 'Show me the fullscreen !',
          titleCancel: 'Exit fullscreen mode',
          content: null,
          forceSeparateButton: true,
          forcePseudoFullscreen: true,
          fullscreenElement: false
        });
        entry.fullscreen.addTo(map);
      }
      map.invalidateSize();
    } catch (e) {
      if (entry) {
        try { entry.map.remove(); } catch { /* The map may not have finished initializing. */ }
        maps = maps.filter(m => m !== entry);
      }
      render(el, `Unable to display map: ${e.message}. ${data.raw}`);
    }
  }

  function mapElement(obj, prop, type, value) {
    const id = `propertyField_${propertyUrn(obj.urn, prop.name)}`;
    try {
      let data;
      if (type === 'latlong') {
        const parts = value.split(',');
        const lat = parts.length === 2 ? numeric(parts[0]) : null;
        const lon = parts.length === 2 ? numeric(parts[1]) : null;
        if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
          throw new Error('Expected latitude and longitude coordinates.');
        }
        data = { lat, lon, raw: value };
      } else {
        const json = JSON.parse(value.trim());
        if (!json || typeof json !== 'object' || !json.type) throw new Error('Expected a GeoJSON object.');
        data = { json, raw: value };
      }
      const el = h('div', { class: 'leafletMap', id, style: { minWidth: 'min(360px, 60vw)' }, role: 'region', 'aria-label': `Map: ${objectLabel(app.lib, obj)}` });
      pendingMaps.push({ el, type, data, label: objectLabel(app.lib, obj) });
      return el;
    } catch (e) {
      return h('span', {}, value, h('br'), `Unable to display map: ${e.message}`);
    }
  }

  function extensionFor(obj, prop) {
    const full = propertyUrn(obj.urn, prop.name);
    const general = full.slice(0, full.lastIndexOf(':') + 1);
    const ext = getIndex().extensions;
    return ext.get(full) || ext.get(general) || null;
  }

  function extendedText(obj, prop, value) {
    const type = extensionFor(obj, prop);
    const id = `propertyField_${propertyUrn(obj.urn, prop.name)}`;
    switch (type) {
      case 'markdown':
        return richText(app, value, { markdown: true, tag: 'span', attrs: { id } });
      case 'teixml':
        return richText(app, value, { tag: 'span', attrs: { id } });
      case 'pleiadesuri':
        return h('span', {}, 'Pleiades place resource: ',
          value && safeUrl(value)
            ? h('a', { href: value, target: '_blank', rel: 'noopener noreferrer' }, value)
            : value);
      case 'latlong':
      case 'geojson':
        return value.trim() ? mapElement(obj, prop, type, value) : '';
      default:
        return h('span', {}, value);
    }
  }

  function binaryFor(urn) {
    try {
      const p = citeParts(urn);
      return getIndex().binary.filter(o => urnSimilar(valueOf(o, 'collection'), p.collectionUrn));
    } catch {
      return [];
    }
  }

  function isImage(urn) {
    try {
      const p = citeParts(urn);
      return getIndex().images.has(p.collectionUrn) || binaryFor(urn).length > 0;
    } catch {
      return false;
    }
  }

  function openImage(urn, context, rois) {
    if (!app.views.image) throw new Error('The image view is unavailable.');
    app.views.image.open(urn, { context, rois });
    app.changeTab('image');
  }

  function dseRois(records) {
    return records.map(d => roiFromUrn(valueOf(d, 'imageroi'), valueOf(d, 'passage'), d.urn)).filter(Boolean);
  }

  function imageLabel(implementations) {
    const protocols = implementations.map(o => valueOf(o, 'protocol'));
    if (app.useLocalImages && protocols.some(p => p === 'localDeepZoom' || p === 'JPG')) return 'Local Image';
    if (!app.useLocalImages && protocols.some(p => p === 'iiifApi' || p === 'iipDeepZoom')) return 'Remote Image';
    if (protocols.includes('iiifApi') || protocols.includes('iipDeepZoom')) return 'Remote Image';
    if (protocols.includes('localDeepZoom') || protocols.includes('JPG')) return 'Local Image';
    return 'View Image';
  }

  function hasText(urn) {
    const p = tryParse(urn);
    if (!p || p.kind !== 'cts' || !app.lib) return false;
    const catalog = app.lib.catalog || new Map();
    for (const key of catalog.keys()) {
      try {
        const c = parseCts(key);
        const workOnly = c.textGroup ? `urn:cts:${p.namespace}:${[p.textGroup, p.work].filter(Boolean).join('.')}:` : p.text;
        if (ctsWorkContains(workOnly, key) || ctsWorkContains(key, workOnly)) return true;
      } catch { /* Skip invalid catalog entries. */ }
    }
    for (const key of app.lib.byText?.keys() || []) {
      try {
        if (urnSimilar(key, p.workUrn)) return true;
      } catch { /* Skip invalid text entries. */ }
    }
    return false;
  }

  function textLinks(urn) {
    const p = tryParse(urn);
    if (!p || p.kind !== 'cts') return h('p', {}, urn);
    return h('ul', { class: 'citeLinks_linksList' },
      hasText(urn)
        ? h('li', { class: 'citeLinks_linkItem' }, urnLink(app, urn, urn))
        : h('li', { class: 'citeLinks_linkItem' }, h('span', {}, urn), h('br'), '[text not in this library]'));
  }

  function citeLinks(urn, context) {
    let p;
    try {
      p = citeParts(urn);
    } catch {
      return h('p', {}, urn);
    }
    const lib = app.lib;
    const items = [];
    const image = p.mode === 'object' && isImage(urn);
    const implementations = image ? binaryFor(urn) : [];

    if (image && app.views.image?.preview) {
      try {
        const preview = app.views.image.preview(urn);
        if (preview) items.push(h('li', { class: 'object_imagePreview' }, preview));
      } catch (e) {
        items.push(h('li', {}, `Unable to display image preview: ${e.message}`));
      }
    }

    let resolved = null;
    try { resolved = resolveObjects(lib, urn); } catch { /* Display a missing-resource message below. */ }
    if (resolved) {
      let label;
      if (p.mode === 'collection') label = 'Browse Collection';
      else if (p.mode === 'range') label = 'View Range';
      else label = 'View Item';
      items.push(h('li', { class: 'citeLinks_linkItem' },
        actionLink(label, urn, () => navigate(p.base))));
    } else if (p.mode !== 'object') {
      items.push(h('li', { class: 'citeLinks_linkItem' },
        matchingCollections(lib, urn).length ? 'Range not in Library' : 'Collection not in library.'));
    } else {
      items.push(h('li', {}, h('span', {}, 'Object not in Library')));
    }

    if (image && (implementations.length || lib.objects.has(p.base))) {
      const own = roiFromUrn(urn, context, context);
      const label = imageLabel(implementations);
      items.push(h('li', { class: 'citeLinks_linkItem' },
        h('span', { class: 'citeLinks_linkSpan' },
          actionLink(label, urn, () => openImage(urn, context, own ? [own] : [])))));
      const mapped = getIndex().dseImages.get(p.base) || [];
      if (mapped.length) {
        items.push(h('span', { class: 'citeLinks_linkSpan' }, 'Data Mapped to: ',
          actionLink(label, p.base, () => {
            const rois = dseRois(mapped);
            openImage(p.base, context, own ? [own, ...rois] : rois);
          })));
      }
    }

    if (p.mode !== 'collection') {
      items.push(h('span', { class: 'citeLinks_linkSpan' },
        actionLink('Find in Relations', urn, () => {
          if (!app.views.relations) throw new Error('The relations view is unavailable.');
          app.views.relations.open(urn);
          app.changeTab('relations');
        })));
    }
    return h('ul', { class: 'citeLinks_linksList' }, items);
  }

  function passageText(urn) {
    if (!urn) return null;
    try {
      const nodes = getPassages(app.lib, urn) || [];
      if (!nodes.length) return h('p', {}, '[text not in this library]');
      const shown = nodes.slice(0, 20);
      return h('div', { class: 'o2_citationBlock' },
        shown.map(n => h('p', { class: 'o2_passage o2_textPassage' }, richText(app, n.content))),
        nodes.length > shown.length ? [' ', urnLink(app, urn, `Read all ${nodes.length} passages`)] : null);
    } catch {
      return h('p', {}, '[text not in this library]');
    }
  }

  function dseList(records) {
    return paged(records, d => h('li', {},
      resourceLink(d.urn), ' — ',
      urnLink(app, valueOf(d, 'passage'))), { tag: 'ul', size: 20 });
  }

  function commentContent(urn) {
    const p = tryParse(urn);
    if (!p) return urn;
    if (p.kind === 'cts') return passageText(urn);
    let resolved;
    try { resolved = resolveObjects(app.lib, urn); } catch { return h('p', {}, 'Object not in Library'); }
    const obj = resolved.objects[0];
    if (!obj || resolved.mode !== 'object') return null;
    const c = resolved.collection;
    const label = labelPropertyName(c);
    const props = c.properties.filter(prop =>
      prop.name !== 'urn' && prop.name !== label &&
      ['StringType', 'ControlledVocabType'].includes(propertyType(prop)));
    return props.map(prop => {
      const value = valueOf(obj, prop.name);
      if (!value) return null;
      const type = extensionFor(obj, prop);
      if (type === 'markdown') return richText(app, value, { markdown: true, tag: 'div' });
      if (type === 'teixml') return richText(app, value, { tag: 'div' });
      if (type === 'geojson' || type === 'latlong') return null;
      return h('p', {}, value);
    });
  }

  function specializedDisplay(obj, c) {
    const idx = getIndex();
    const sections = [];
    if (idx.dseCollections.has(c.urn)) {
      const passage = valueOf(obj, 'passage');
      const image = valueOf(obj, 'imageroi');
      const surface = valueOf(obj, 'surface');
      const roi = roiFromUrn(image, passage, obj.urn);
      sections.push(h('div', { class: 'object_dse' },
        h('h3', {}, 'Documented Scholarly Edition'),
        h('p', {}, 'Passage: ', urnLink(app, passage)),
        passageText(passage),
        h('p', {}, 'Surface: ', resourceLink(surface)),
        image && isImage(image)
          ? h('p', {}, actionLink(roi ? 'View image region' : 'View Image', image,
            () => openImage(image, obj.urn, roi ? [roi] : [])))
          : null));
    }

    if (idx.images.has(c.urn)) {
      const caption = valueOf(obj, 'caption') || objectLabel(app.lib, obj);
      const rights = valueOf(obj, 'rights');
      sections.push(h('div', { class: 'object_image' },
        h('h3', {}, 'Citable Image'),
        h('p', {}, `${caption}${rights ? '. ' + rights : ''}`)));
    }

    const mapped = idx.dseImages.get(obj.urn) || [];
    if (mapped.length) {
      sections.push(h('div', { class: 'object_dse' },
        h('h3', {}, 'DSE Mapped Passages'), dseList(mapped)));
    }
    const surfaceRecords = idx.dseSurfaces.get(obj.urn) || [];
    if (surfaceRecords.length) {
      const images = new Map();
      for (const d of surfaceRecords) {
        try {
          const base = citeParts(valueOf(d, 'imageroi')).base;
          if (!images.has(base)) images.set(base, []);
          images.get(base).push(d);
        } catch { /* Ignore malformed image references. */ }
      }
      sections.push(h('div', { class: 'object_dse' },
        h('h3', {}, 'DSE Mapped Passages on this Surface'),
        [...images].filter(([image]) => isImage(image)).map(([image, records]) =>
          h('p', {}, actionLink('View surface image with mapped passages', image,
            () => openImage(image, obj.urn, dseRois(records))))),
        dseList(surfaceRecords)));
    }

    if (idx.commentary) {
      const comments = findRelations(app.lib, obj.urn, COMMENT_VERB);
      if (comments.length) {
        sections.push(h('div', { class: 'object_commentary' },
          h('h3', {}, 'Commentaries'),
          paged(comments, r => {
            const outgoing = urnSimilar(r.urn1, obj.urn);
            return h('li', {},
              resourceLink(r.urn1), ' comments on ', resourceLink(r.urn2),
              outgoing ? null : commentContent(r.urn1));
          }, { tag: 'ul', size: 10 })));
      }
    }
    return sections;
  }

  function fullObject(obj) {
    const lib = app.lib;
    const c = lib.collections.get(obj.collection) || matchingCollections(lib, obj.urn)[0];
    const labelName = labelPropertyName(c);
    const labelProp = c.properties.find(p => p.name === labelName);
    const label = objectLabel(lib, obj);
    const rows = [
      h('tr', {}, h('th', {}, 'Property'), h('th', {}, 'Type'), h('th', {}, 'Value')),
      h('tr', {}, h('td', {}, 'URN'), h('td', {}, 'Cite2UrnType'),
        h('td', {}, h('div', {}, obj.urn, citeLinks(state.mode === 'object' && state.requested ? state.requested : obj.urn, obj.urn)))),
      h('tr', { class: 'object_view_table_value' },
        h('td', {}, 'Label'), h('td', {}, 'StringType'),
        h('td', {}, labelProp && extensionFor(obj, labelProp) ? extendedText(obj, labelProp, label) : label))
    ];

    for (const prop of c.properties) {
      if (prop.name === 'urn' || prop.name === labelName) continue;
      const type = propertyType(prop);
      const value = valueOf(obj, prop.name);
      const context = propertyUrn(obj.urn, prop.name);
      let content;
      switch (type) {
        case 'Cite2UrnType':
          content = value ? h('div', {}, value, citeLinks(value, obj.urn)) : '';
          break;
        case 'CtsUrnType':
          content = value ? textLinks(value) : '';
          break;
        case 'StringType':
          content = extendedText(obj, prop, value);
          break;
        default:
          content = h('p', {}, value);
      }
      rows.push(h('tr', {},
        h('td', { title: context }, prop.label || prop.name),
        h('td', {}, type),
        h('td', {}, content)));
    }
    return h('li', { class: 'tables' }, h('table', {}, h('tbody', {}, rows)), specializedDisplay(obj, c));
  }

  function navigation() {
    if (!state) return { prev: null, next: null };
    if (state.mode === 'object' && state.objects.length) {
      if (!isOrdered(state.collection)) return { prev: null, next: null };
      const objects = collectionObjects(state.collection);
      const i = objects.findIndex(o => o.urn === state.objects[0].urn);
      return {
        prev: i > 0 ? () => open(objects[i - 1].urn) : null,
        next: i >= 0 && i + 1 < objects.length ? () => open(objects[i + 1].urn) : null
      };
    }
    if (['collection', 'range', 'search'].includes(state.mode)) {
      return {
        prev: state.offset > 1 ? () => {
          state.offset = Math.max(1, state.offset - state.limit);
          drawObjects();
        } : null,
        next: state.offset - 1 + state.limit < state.objects.length ? () => {
          state.offset += state.limit;
          drawObjects();
        } : null
      };
    }
    return { prev: null, next: null };
  }

  function drawObjects() {
    cleanupMaps();
    renderedSource = app.useLocalImages;
    const nav = navigation();
    const browsable = state.mode === 'collection' || state.mode === 'range' || state.mode === 'search' ||
      (state.mode === 'object' && isOrdered(state.collection));
    const navBar = position => h('div', {
      id: `object_navButtonContainer_${position}`,
      class: browsable ? 'app_visible' : 'app_hidden'
    },
      button('←', () => nav.prev?.(), { class: 'navButton', disabled: !nav.prev, 'aria-label': 'Previous', title: 'Previous' }),
      button('→', () => nav.next?.(), { class: 'navButton', disabled: !nav.next, 'aria-label': 'Next', title: 'Next' }));

    const shown = state.mode === 'object'
      ? state.objects
      : state.objects.slice(state.offset - 1, state.offset - 1 + state.limit);
    let report = '';
    if (state.mode === 'object' && state.collection) {
      report = `Showing ${shown.length} out of ${state.collection.objects.length} objects in collection: ${state.collection.description} [${state.collection.urn}].`;
    } else if (state.mode === 'search') {
      report = state.objects.length
        ? `Showing ${state.offset}–${state.offset + shown.length - 1} out of ${state.objects.length} matching objects.`
        : 'Search found no matching objects.';
    } else if (state.mode === 'collection' || state.mode === 'range') {
      const total = state.objects.length;
      const range = shown.length ? `${state.offset}–${state.offset + shown.length - 1}` : '0';
      report = `Showing ${range} out of ${total} objects in ${state.mode}: ${state.collection?.description || ''} [${state.urn}].`;
    }

    let empty = null;
    if (state.error) empty = h('p', { role: 'alert' }, state.error);
    else if (!app.lib) empty = h('p', {}, 'No library loaded.');
    else if (!app.lib.collections.size) empty = h('p', {}, 'This library contains no CITE collections.');
    else if (!shown.length && state.mode !== 'none') {
      empty = h('p', {}, state.mode === 'search' ? 'Search found no matching objects.' : 'This collection contains no objects.');
    } else if (!shown.length) {
      empty = h('p', {}, 'Select a collection or enter a CITE URN.');
    }

    objectContainer.className = state.objects.length ? 'object_not_empty' : 'object_empty';
    render(objectContainer,
      navBar('top'),
      h('p', { id: 'objects_objectInfo' }, report),
      empty,
      h('ul', {}, shown.map(obj => {
        if (state.showObjects || state.mode === 'object') {
          try {
            return fullObject(obj);
          } catch (e) {
            return h('li', { class: 'list' }, `${obj.urn}: Unable to display object. ${e.message}`);
          }
        }
        return h('li', { class: 'list' },
          h('strong', {}, actionLink(obj.urn, obj.urn, () => navigate(obj.urn))),
          ' ', objectLabel(app.lib, obj));
      })),
      navBar('bottom'));

    render(currentUrn, state.urn || '');
    browseControls.className = ['collection', 'range', 'search'].includes(state.mode) ? 'app_visible' : 'app_hidden';
    offsetInput.value = String(state.offset);
    limitInput.value = String(state.limit);
    displaySwitch.checked = state.showObjects;
    searchReport.className = state.currentQuery ? 'queryObject_formvisible' : 'queryObject_formhidden';
    render(searchReport, state.currentQuery
      ? describeQuery(app.lib, state.currentQuery, state.objects.length) : '');
    scheduleMaps();
    app.resize?.();
  }

  function updateInputButtons() {
    let mode = 'none';
    try { mode = citeParts(urnInput.value.trim()).mode; } catch { /* Mark invalid input. */ }
    urnInput.className = `object_inputFor_${mode}`;
    retrieveButton.textContent = {
      object: 'Retrieve object', collection: 'Browse collection', range: 'Retrieve range', none: 'Invalid URN'
    }[mode];
    retrieveButton.disabled = mode === 'none' || !app.lib;
    const showCollection = mode === 'object' || mode === 'range';
    toCollectionButton.className = showCollection ? 'app_visible' : 'app_hidden';
    toCollectionButton.disabled = !showCollection;
  }

  function historyItem(text, action) {
    return h('p', {
      class: 'app_clickable', role: 'link', tabindex: '0',
      onclick: action,
      onkeydown: e => {
        if (e.key === 'Enter') { e.preventDefault(); action(); }
      }
    }, text);
  }

  function drawHistory() {
    const items = [
      ...state.queries.map(q => historyItem(describeQuery(app.lib, q.query, q.count), () => {
        query = { ...q.query };
        drawQuery();
        runSearch();
      })),
      ...state.history.map(u => historyItem(u, () => open(u)))
    ];
    const menu = dropdown('queryObject_previousMenu', 'History', items);
    menu.querySelector('.dropdown-content').style.maxHeight = '400px';
    menu.querySelector('.dropdown-content').style.overflowY = 'auto';
    render(historyBox, menu);

    if (!state.breadcrumbs.length) {
      render(breadcrumbs);
      return;
    }
    const crumbs = state.breadcrumbs.slice(-12);
    render(breadcrumbs,
      h('span', { id: 'object_clearCrumbs', class: 'object_breadcrumb' },
        h('a', {
          href: '#',
          onclick: e => {
            e.preventDefault();
            state.breadcrumbs = [];
            drawHistory();
          }
        }, '[ Clear Breadcrumbs ]')),
      crumbs.map(u => h('span', { class: 'object_breadcrumb' },
        actionLink(labelFor(app.lib, u), u, () => open(u)))));
  }

  function open(urn) {
    const requested = String(urn ?? '').trim();
    try {
      const resolved = resolveObjects(app.lib, requested);
      Object.assign(state, {
        mode: resolved.mode,
        urn: resolved.urn,
        requested: requested,
        collection: resolved.collection,
        objects: resolved.objects,
        offset: 1,
        currentQuery: null,
        error: ''
      });
      urnInput.value = requested;
      if (app.messages?.object?.visible) {
        app.messages.object.visible = false;
        app.drawMessage?.('object');
      }
      if (!state.history.includes(resolved.urn)) state.history.push(resolved.urn);
      if (state.breadcrumbs[state.breadcrumbs.length - 1] !== resolved.urn) {
        state.breadcrumbs.push(resolved.urn);
      }
      updateInputButtons();
      drawHistory();
      drawObjects();
      return true;
    } catch (e) {
      app.message(e.message || String(e), 2, 'object');
      Object.assign(state, {
        mode: 'none', urn: requested, requested: '', collection: null,
        objects: [], offset: 1, currentQuery: null, error: e.message || String(e)
      });
      urnInput.value = requested;
      updateInputButtons();
      drawObjects();
      return false;
    }
  }

  function queryValid() {
    const q = query;
    if (!app.lib) return false;
    switch (q.type) {
      case 'StringType':
      case 'ControlledVocabType':
        return Boolean(q.value);
      case 'BooleanType':
        return q.value === 'true' || q.value === 'false';
      case 'NumericType':
        return numeric(q.value) !== null && (q.operator !== 'inRange' || numeric(q.value2) !== null);
      case 'CtsUrnType':
        return tryParse(q.value.trim())?.kind === 'cts';
      case 'Cite2UrnType':
        return tryParse(q.value.trim())?.kind === 'cite';
      default:
        return false;
    }
  }

  function runSearch() {
    try {
      const q = { ...query };
      if (q.type === 'CtsUrnType' || q.type === 'Cite2UrnType') q.value = q.value.trim();
      const results = queryObjects(app.lib, q);
      Object.assign(state, {
        mode: 'search', urn: '', requested: '',
        collection: q.collection ? app.lib.collections.get(q.collection) : null,
        objects: results, offset: 1, currentQuery: q, error: ''
      });
      urnInput.value = '';
      if (results.length) {
        const key = JSON.stringify(q);
        state.queries = state.queries.filter(old => JSON.stringify(old.query) !== key);
        state.queries.push({ query: q, count: results.length });
        app.message(`Search found ${results.length} matching object${results.length === 1 ? '' : 's'}.`, 0, 'object');
      } else {
        app.message('Search found no matching objects.', 1, 'object');
      }
      updateInputButtons();
      drawHistory();
      drawObjects();
    } catch (e) {
      app.message(e.message || String(e), 2, 'object');
    }
  }

  function setQueryType(type) {
    query.type = type;
    query.value = '';
    query.value2 = '';
    if (type === 'BooleanType') query.value = 'true';
    if (type === 'ControlledVocabType') {
      query.value = controlledVocabulary(app.lib, query.collection, query.property)[0] || '';
    }
  }

  function drawQuery() {
    const lib = app.lib;
    const collections = lib ? [...lib.collections.values()] : [];
    const c = lib && query.collection ? lib.collections.get(query.collection) : null;

    const submit = button('', runSearch, { id: 'queryObject_Submit' });
    const updateSubmit = () => {
      const valid = queryValid();
      submit.disabled = !valid;
      submit.textContent = valid ? 'Search Collections' : 'Enter Search Terms';
    };
    const enter = e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (queryValid()) runSearch();
        else validateField();
      }
    };
    const validateField = () => {
      const v = query.value.trim();
      if (query.type === 'CtsUrnType' && v && tryParse(v)?.kind !== 'cts') {
        app.message(`${v} is not a valid CTS URN.`, 2, 'object');
      } else if (query.type === 'Cite2UrnType' && v && tryParse(v)?.kind !== 'cite') {
        app.message(`${v} is not a valid CITE2 URN.`, 2, 'object');
      }
    };

    const collectionSelect = select({
      id: 'objectQuery_collectionList',
      onchange: e => {
        query = defaultQuery();
        query.collection = e.target.value === 'all' ? '' : e.target.value;
        drawQuery();
        queryBox.querySelector('#objectQuery_collectionList')?.focus();
      }
    }, [['all', 'All Collections'], ...collections.map(col => [col.urn, col.description])], query.collection || 'all');

    const propertySelect = select({
      id: 'objectQuery_propertyList',
      class: c ? 'queryObject_fieldvisible' : 'queryObject_formhidden',
      onchange: e => {
        query.property = e.target.value === 'all' ? '' : e.target.value;
        const p = c?.properties.find(prop => prop.name === query.property);
        setQueryType(p ? propertyType(p) : 'StringType');
        drawQuery();
        queryBox.querySelector('#objectQuery_propertyList')?.focus();
      }
    }, [['all', '-All Properties-'], ...(c?.properties || []).map(p => [p.name, `${p.label || p.name} [${propertyType(p)}]`])],
      query.property || 'all');

    let fields = [];
    const textInput = (id, placeholder, field = 'value') => h('input', {
      id, type: 'text', size: query.type === 'NumericType' ? 8 : 30, placeholder,
      value: query[field],
      oninput: e => { query[field] = e.target.value; updateSubmit(); },
      onchange: e => {
        query[field] = e.target.value;
        if (query.type === 'NumericType') {
          if (e.target.value.trim() && numeric(e.target.value) === null) {
            app.message(`"${e.target.value}" is not a numeric value.`, 2, 'object');
          }
        } else validateField();
        updateSubmit();
      },
      onkeydown: enter
    });

    switch (query.type) {
      case 'StringType': {
        const caseBox = h('input', {
          type: 'checkbox', id: 'queryObject_caseSensitiveSelect', checked: query.caseSensitive,
          class: query.regex ? 'queryObject_formhidden' : 'queryObject_fieldvisible',
          onchange: e => { query.caseSensitive = e.target.checked; }
        });
        const caseLabel = h('label', {
          for: 'queryObject_caseSensitiveSelect',
          class: query.regex ? 'queryObject_formhidden' : 'queryObject_fieldvisible'
        }, 'Case Sensitive');
        const textarea = h('textarea', {
          id: 'queryObject_stringField', cols: 40, rows: 3, placeholder: 'Query Text',
          'aria-label': 'Query Text',
          oninput: e => { query.value = e.target.value; updateSubmit(); },
          onkeydown: e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (queryValid()) runSearch();
            }
          }
        });
        textarea.value = query.value;
        fields = [h('div', { id: 'queryObject_stringSearchDiv', class: 'queryObject_formvisible' },
          textarea, h('br'), caseBox, caseLabel,
          h('input', {
            type: 'checkbox', id: 'queryObject_regexSelect', checked: query.regex,
            onchange: e => {
              query.regex = e.target.checked;
              const cls = query.regex ? 'queryObject_formhidden' : 'queryObject_fieldvisible';
              caseBox.className = cls;
              caseLabel.className = cls;
            }
          }),
          h('label', { for: 'queryObject_regexSelect' }, 'Regular Expression'))];
        break;
      }
      case 'BooleanType':
        fields = [h('div', { id: 'queryObject_booleanDiv', class: 'queryObject_formvisible' },
          h('label', { for: 'queryObject_booleanSelect' }, 'Value is '),
          select({
            id: 'queryObject_booleanSelect',
            onchange: e => { query.value = e.target.value; updateSubmit(); }
          }, ['true', 'false'], query.value))];
        break;
      case 'NumericType': {
        const range = query.operator === 'inRange';
        const rangeLabel = h('label', {
          for: 'queryObject_numeric2',
          class: range ? 'queryObject_fieldvisible' : 'queryObject_fieldhidden'
        }, ' – ');
        const second = textInput('queryObject_numeric2', '2.0', 'value2');
        second.className = range ? 'queryObject_fieldvisible' : 'queryObject_fieldhidden';
        fields = [h('div', { id: 'queryObject_numericDiv', class: 'queryObject_formvisible' },
          h('label', { for: 'queryObject_numericOperatorSelect' }, 'Value is '),
          select({
            id: 'queryObject_numericOperatorSelect',
            onchange: e => {
              query.operator = e.target.value;
              const cls = query.operator === 'inRange' ? 'queryObject_fieldvisible' : 'queryObject_fieldhidden';
              rangeLabel.className = cls;
              second.className = cls;
              updateSubmit();
            }
          }, [['eq', '='], ['lt', '<'], ['gt', '>'], ['lteq', '<='], ['gteq', '>='], ['inRange', 'in range']], query.operator),
          textInput('queryObject_numeric1', '1.0'), rangeLabel, second)];
        break;
      }
      case 'ControlledVocabType': {
        const vocab = controlledVocabulary(lib, query.collection, query.property);
        fields = [h('div', { id: 'queryObject_controlledVocabSelectorDiv', class: 'queryObject_formvisible' },
          vocab.length
            ? [h('label', { for: 'queryObject_vocabularySelector' }, 'Controlled Vocabulary'),
              select({
                id: 'queryObject_vocabularySelector',
                onchange: e => { query.value = e.target.value; updateSubmit(); }
              }, vocab, query.value)]
            : h('p', {}, 'No controlled vocabulary is defined for this selection.'))];
        break;
      }
      case 'CtsUrnType':
        fields = [h('div', { id: 'queryObject_ctsUrnDiv', class: 'queryObject_formvisible' },
          h('label', { for: 'queryObject_ctsUrnField' }, 'Cts Urn'),
          textInput('queryObject_ctsUrnField', 'CTS URN Here'))];
        break;
      case 'Cite2UrnType':
        fields = [h('div', { id: 'queryObject_cite2UrnDiv', class: 'queryObject_formvisible' },
          h('label', { for: 'queryObject_cite2UrnField' }, 'Cite2 Urn'),
          textInput('queryObject_cite2UrnField', 'CITE2 URN Here'))];
        break;
      default:
        fields = [h('p', {}, `Unsupported property type: ${query.type}`)];
    }

    const typeSelector = query.property ? null : [
      h('label', { for: 'queryObject_typeSelector' }, 'Select Data Type'),
      select({
        id: 'queryObject_typeSelector',
        onchange: e => {
          setQueryType(e.target.value);
          drawQuery();
          queryBox.querySelector('#queryObject_typeSelector')?.focus();
        }
      }, [
        ['StringType', 'String'], ['BooleanType', 'Boolean'], ['Cite2UrnType', 'Cite2Urn'],
        ['CtsUrnType', 'CtsUrn'], ['NumericType', 'Numeric'], ['ControlledVocabType', 'Controlled Vocabulary']
      ], query.type)
    ];

    updateSubmit();
    render(queryBox, h('div', {},
      historyBox,
      h('h2', {}, 'Search Collection'),
      h('label', { for: 'objectQuery_collectionList' }, 'Collection'),
      collectionSelect, h('br'),
      h('label', {
        for: 'objectQuery_propertyList',
        class: c ? 'queryObject_fieldvisible' : 'queryObject_formhidden'
      }, 'Property'),
      propertySelect,
      h('div', {
        id: query.property ? 'queryObject_qOneProperty' : 'queryObject_qAllProperties',
        class: 'queryObject_qform queryObject_formvisible'
      }, typeSelector, fields, submit)));
  }

  function selectCollection(c) {
    cleanupMaps();
    const first = collectionObjects(c)[0];
    Object.assign(state, {
      mode: first ? 'object' : 'collection',
      urn: first ? first.urn : c.urn,
      requested: '',
      collection: c,
      objects: [],
      offset: 1,
      currentQuery: null,
      error: ''
    });
    urnInput.value = state.urn;
    updateInputButtons();
    drawObjects();
    render(objectContainer.querySelector('#objects_objectInfo'),
      first
        ? `Selected collection: ${c.description}. Retrieve the first object or browse the collection.`
        : `The collection ${c.description} contains no objects.`);
    if (first) {
      const empty = objectContainer.querySelector(':scope > p:not(#objects_objectInfo)');
      empty?.remove();
    }
  }

  function drawCollections() {
    const collections = app.lib ? [...app.lib.collections.values()] : [];
    const item = c => h('li', {},
      actionLink(c.urn, c.urn, () => selectCollection(c)),
      h('br'),
      `${c.description} ${isOrdered(c) ? '[ordered]' : '[unordered]'}`,
      h('br'),
      `${c.objects.length} objects. `,
      actionLink('Browse collection', c.urn, () => open(c.urn)));
    render(collectionsBox, h('h2', {}, 'CITE Collections'),
      !collections.length
        ? h('p', {}, app.lib ? 'No CITE collections in this library.' : 'No library loaded.')
        : collections.length > 100
          ? paged(collections, item, { tag: 'ul', size: 100 })
          : h('ul', {}, collections.map(item)));
  }

  function reset() {
    cleanupMaps();
    index = null;
    state = initialState();
    query = defaultQuery();
    urnInput.value = '';
    const first = app.lib && [...app.lib.collections.values()].find(c => c.objects.length);
    if (first) urnInput.value = collectionObjects(first)[0].urn;
    drawQuery();
    drawCollections();
    drawHistory();
    updateInputButtons();
    drawObjects();
  }

  function show() {
    if (renderedSource !== app.useLocalImages) drawObjects();
    else {
      for (const entry of maps) entry.map.invalidateSize();
      if (pendingMaps.length) scheduleMaps();
    }
  }

  reset();
  return {
    element,
    reset,
    open,
    show,
    refreshSource() {
      drawObjects();
    },
    search(q) {
      query = { ...defaultQuery(), ...q };
      drawQuery();
      runSearch();
    }
  };
}
