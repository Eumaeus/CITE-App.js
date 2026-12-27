// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { h, render, button, clickable, urnLink, paged, safeUrl } from './dom.js';
import { parseCite, parseCts, parseUrn, ctsOverlaps } from './urn.js';
import { collectionsForModel, objectLabel } from './cex.js';

const PAGE_SIZE = 100;
const THUMBNAIL_MAX_WIDTH = 400;
const GROUP_COLORS = ['#661616', '#f23568', '#6d38ff', '#38ffd7', '#fff238', '#661641',
  '#275fb3', '#24a669', '#a67b24', '#ff38a2', '#194973', '#35f268', '#7f441c',
  '#801c79', '#2a8ebf', '#216616', '#d97330', '#da32e6', '#196d73', '#bdff38',
  '#bf3e2a', '#3d1973', '#30cdd9', '#858c1f', '#661616'];

const indexes = new WeakMap();

function tryParse(value) {
  if (!value) return null;
  try { return parseUrn(value); } catch { return null; }
}

function modelObjects(lib, model) {
  if (!lib) return [];
  return collectionsForModel(lib, model).flatMap(c => c?.objects || []);
}

function indexFor(lib) {
  if (!lib) return { binary: [], dse: new Map(), dseList: [] };
  let index = indexes.get(lib);
  if (index) return index;
  index = { binary: modelObjects(lib, 'binaryimg'), dse: new Map(), dseList: [] };
  for (const record of modelObjects(lib, 'dsemodel')) {
    const image = tryParse(record.values.imageroi);
    if (!image || image.kind !== 'cite') continue;
    index.dseList.push(record);
    if (!index.dse.has(image.objectUrn)) index.dse.set(image.objectUrn, []);
    index.dse.get(image.objectUrn).push(record);
  }
  indexes.set(lib, index);
  return index;
}

/** Report which image delivery modes the library provides. */
export function imageSources(lib) {
  if (!lib) return { hasImages: false, hasLocal: false, hasRemote: false };
  const protocols = new Set(indexFor(lib).binary.map(o => o.values.protocol));
  return {
    hasImages: collectionsForModel(lib, 'binaryimg').length > 0,
    hasLocal: protocols.has('JPG') && protocols.has('localDeepZoom'),
    hasRemote: protocols.has('iiifApi') && protocols.has('iipDeepZoom')
  };
}

function matchesImplementation(stored, requested) {
  const a = tryParse(stored);
  if (!a || a.kind !== 'cite') return false;
  if (a.namespace !== requested.namespace || a.collection !== requested.collection) return false;
  if (a.version && requested.version && a.version !== requested.version) return false;
  return !a.object || !requested.object || a.object === requested.object;
}

function implementations(lib, urn) {
  const p = typeof urn === 'object' ? urn : parseCite(urn);
  return indexFor(lib).binary.filter(o => matchesImplementation(o.values.collection, p));
}

function protocol(impls, name) {
  return impls.find(o => o.values.protocol === name) || null;
}

function imageCollections(lib) {
  if (!lib) return [];
  return [...lib.collections.values()].filter(c => implementations(lib, c.urn).length > 0);
}

function validateRoi(roi) {
  const values = ['l', 't', 'w', 'h'].map(key => {
    const v = roi?.[key];
    if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return NaN;
    return Number(v);
  });
  const names = ['left', 'top', 'width', 'height'];
  values.forEach((v, i) => {
    if (!Number.isFinite(v) || v < 0 || v > 1) {
      throw new Error(`Region ${names[i]} must be between 0 and 1.`);
    }
  });
  return {
    l: values[0], t: values[1], w: values[2], h: values[3],
    dataUrn: roi.dataUrn || null,
    contextUrn: roi.contextUrn || null
  };
}

function roiFromUrn(p, context = null) {
  if (!p.extension) return null;
  try {
    const parts = p.extension.replace(/^@/, '').split(',');
    if (parts.length !== 4) throw new Error(`${p.extension} does not contain four comma-separated values.`);
    return validateRoi({
      l: parts[0], t: parts[1], w: parts[2], h: parts[3],
      dataUrn: context, contextUrn: context
    });
  } catch (e) {
    throw new Error(`Unable to make ROI from ${p.raw || p.objectUrn}. ${e.message}`);
  }
}

function dseRoi(record) {
  const image = parseCite(record.values.imageroi);
  const roi = roiFromUrn(image, record.urn);
  if (roi) {
    roi.dataUrn = record.values.passage || record.urn;
    roi.contextUrn = record.urn;
  }
  return roi;
}

function groupKey(roi) {
  if (!roi.dataUrn) return 'None';
  const p = tryParse(roi.dataUrn);
  if (!p) return String(roi.dataUrn);
  if (p.kind === 'cts') return p.text;
  if (p.property) return `${p.collectionUrn.slice(0, -1)}.${p.property}:`;
  return p.collectionUrn;
}

function normalizePath(path) {
  const protocolRelative = path.startsWith('//');
  let result = path.replace(/\/{2,}/g, '/');
  result = result.replace(/^(https?):\/(?!\/)/i, '$1://');
  return protocolRelative ? `/${result}` : result;
}

function checkedUrl(url) {
  if (!url || !safeUrl(url)) throw new Error(`Unsupported image URL: ${url || ''}`);
  return url;
}

function localPath(app, p, impl, extension) {
  const url = String(impl.values.url || '').replace(/^\/+/, '');
  const path = String(impl.values.path || '').replace(/^\/+|\/+$/g, '');
  const directory = [url.replace(/\/+$/, ''), path].filter(Boolean).join('/');
  const prefix = String(app.imagePath || '');
  return checkedUrl(normalizePath(`${prefix}${directory ? `${directory}/` : ''}${p.object}.${extension}`));
}

function iipPath(p, impl) {
  const url = String(impl.values.url || '').replace(/^\/+/, '');
  const path = String(impl.values.path || '');
  return checkedUrl(`${normalizePath(url)}${normalizePath(`${path}/`)}${p.object}.tif.dzi`);
}

function iiifPath(p, impl, roi = null, thumbnail = false) {
  let region = 'full';
  if (roi) {
    if (Math.round(roi.l + roi.w) > 1 || Math.round(roi.t + roi.h) > 1) {
      throw new Error('The image region extends beyond the image boundaries.');
    }
    const pct = v => Math.floor(v * 100 * 100000) / 100000;
    region = `pct:${[roi.l, roi.t, roi.w, roi.h].map(pct).join(',')}`;
  }
  const size = thumbnail ? `!${THUMBNAIL_MAX_WIDTH},` : '2000,';
  return checkedUrl(`${impl.values.url || ''}IIIF=${impl.values.path || ''}${p.object}.tif/${region}/${size}/0/default.jpg`);
}

function roiString(roi) {
  return `${roi.l},${roi.t},${roi.w},${roi.h}`;
}

function plainLink(app, target, label, href = target) {
  const link = urnLink(app, target, label);
  if (link instanceof Node && href !== target) link.setAttribute('href', `?urn=${encodeURIComponent(href)}`);
  return link;
}

export function createImageView(app) {
  let lib = app.lib || null;
  let current = null;
  let displayUrn = '';
  let previewUrn = null;
  let context = null;
  let rois = [];
  let groups = new Map();
  let hiddenGroups = new Set();
  let selected = -1;
  let viewer = null;
  let ready = false;
  let failed = false;
  let generation = 0;
  let mappedPage = 0;
  let zoomedRoi = null;
  let warnings = [];
  const previewCleanups = new Set();

  const collectionsBox = h('div', { id: 'image_imageCollectionsContainer' });
  const collectionImages = h('div', { id: 'image_collectionImages' });
  const previewBox = h('div', { id: 'image_imagePreviewDiv' });
  const groupsBox = h('ul', { id: 'image_showHideGroups' });
  const mappedData = h('div', { id: 'image_mappedData' });
  const mappedControls = h('div');
  const reported = h('p', { id: 'image_reportingCurrentUrn', class: 'app_reportingCurrentUrn' });
  const navigation = h('div', { id: 'image_navigation' });
  const status = h('div', { id: 'image_status' });
  let zoomContainer = h('div', { id: 'image_zoomContainer' });

  const input = h('input', {
    id: 'image_urnInput', size: 70, type: 'text', class: 'false',
    'aria-label': 'Image URN',
    oninput: validateInput,
    onkeyup: e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        retrieve();
      } else validateInput();
    }
  });
  const retrieveButton = button('Invalid URN', retrieve, { disabled: true });

  const root = h('div', { id: 'image_imageContainer' },
    h('div', { id: 'image_sidebar', class: 'app_sidebarDiv' },
      collectionsBox, collectionImages, previewBox,
      h('h2', {}, 'Show/Hide Data Groups'), groupsBox,
      h('h2', {}, 'Mapped Data'), mappedControls, mappedData),
    app.messageElement('image'),
    reported,
    h('p', { id: 'image_urnInputP' }, input, retrieveButton, h('br')),
    navigation, status, zoomContainer);

  function warn(text) {
    app.message(text, 2, 'image');
  }

  function clearMessage() {
    if (app.messages?.image) {
      clearTimeout(app.timers?.image);
      app.messages.image.visible = false;
      app.drawMessage?.('image');
    }
  }

  function validateInput() {
    let valid = false;
    try { parseCite(input.value.trim()); valid = true; } catch { /* Invalid input. */ }
    input.className = String(valid);
    retrieveButton.disabled = !valid;
    retrieveButton.textContent = valid ? 'Retrieve Image' : 'Invalid URN';
    return valid;
  }

  function retrieve() {
    const value = input.value.trim();
    try {
      parseCite(value);
    } catch (e) {
      validateInput();
      warn(`Invalid URN. Current URN not changed. ${e.message}`);
      return;
    }
    app.message('Retrieving image…', 1, 'image');
    open(value);
  }

  function isVisible() {
    return app.tab === 'image' && root.isConnected && root.getClientRects().length > 0;
  }

  function destroyViewer() {
    generation++;
    const old = viewer;
    viewer = null;
    ready = false;
    for (const roi of rois) roi.overlay = null;
    if (old) {
      try {
        if (old.isFullPage?.()) old.setFullPage(false);
      } catch { /* Continue destroying the viewer. */ }
      for (const guide of old.guidesInstance?.guides || []) {
        try {
          guide.tracker?.destroy();
          guide.overlay?.destroy();
        } catch { /* The viewer may already have removed the guide. */ }
      }
      try { old.destroy(); } catch (e) { console.error(e); }
    }
    const replacement = h('div', { id: 'image_zoomContainer' });
    zoomContainer.replaceWith(replacement);
    zoomContainer = replacement;
  }

  function cancelPreviews() {
    for (const cancel of previewCleanups) cancel();
    previewCleanups.clear();
  }

  function makePreview(citeUrn, internal = false) {
    try {
      if (!app.lib || !citeUrn) return null;
      const p = parseCite(citeUrn);
      if (!p.object || p.isRange) return null;
      const impls = implementations(app.lib, p);
      if (!impls.length) return null;
      const roi = roiFromUrn(p);
      const obj = app.lib.objects.get(p.objectUrn);
      const alt = obj?.values?.caption || (obj ? objectLabel(app.lib, obj) : p.objectUrn);

      if (app.useLocalImages) {
        const impl = protocol(impls, 'JPG');
        if (!impl) return null;
        const path = localPath(app, p, impl, 'jpg');
        const output = h('img', { class: 'object_imgThumb', alt, title: alt });
        const source = new Image();
        source.crossOrigin = 'Anonymous';
        let cancelled = false;
        const cleanup = () => {
          cancelled = true;
          source.onload = null;
          source.onerror = null;
          source.removeAttribute('src');
        };
        if (internal) previewCleanups.add(cleanup);

        const region = roi || { l: 0, t: 0, w: 1, h: 1 };
        const fallback = () => {
          if (cancelled) return;
          if (!roi) {
            output.src = path;
            return;
          }
          // Crop with CSS when a cross-origin image cannot be read by a canvas.
          const plain = new Image();
          plain.onload = () => {
            if (cancelled) return;
            const width = plain.naturalWidth * region.w;
            const height = plain.naturalHeight * region.h;
            if (width <= 0 || height <= 0) return;
            const displayWidth = Math.min(200, width, 200 * width / height);
            const displayHeight = displayWidth * height / width;
            const wrapper = h('span', {
              class: 'object_imgThumb', role: 'img', 'aria-label': alt, title: alt,
              style: {
                display: 'inline-block', overflow: 'hidden', margin: '10px', padding: '5px',
                width: `${displayWidth}px`, height: `${displayHeight}px`,
                backgroundImage: `url(${JSON.stringify(new URL(path, document.baseURI).href)})`,
                backgroundRepeat: 'no-repeat', backgroundOrigin: 'content-box',
                backgroundSize: `${displayWidth / region.w}px ${displayHeight / region.h}px`,
                backgroundPosition: `${-region.l * displayWidth / region.w}px ${-region.t * displayHeight / region.h}px`
              }
            });
            output.replaceWith(wrapper);
          };
          plain.src = path;
        };

        source.onload = () => {
          if (cancelled) return;
          try {
            const width = source.naturalWidth || source.width;
            const height = source.naturalHeight || source.height;
            const cropWidth = width * region.w;
            const cropHeight = height * region.h;
            if (cropWidth <= 0 || cropHeight <= 0) return;
            const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / cropWidth);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(cropWidth * scale));
            canvas.height = Math.max(1, Math.round(cropHeight * scale));
            const ctx = canvas.getContext('2d');
            ctx.drawImage(source, width * region.l, height * region.t, cropWidth, cropHeight,
              0, 0, canvas.width, canvas.height);
            output.src = canvas.toDataURL('image/png');
          } catch {
            fallback();
          }
        };
        source.onerror = fallback;
        source.src = path;
        return output;
      }

      const impl = protocol(impls, 'iiifApi');
      if (!impl) return null;
      const img = h('img', {
        id: internal ? 'image_previewImg' : null,
        class: 'object_imgThumb',
        src: iiifPath(p, impl, roi, true), alt, title: alt
      });
      return h('a', {
        href: iiifPath(p, impl, roi, false), target: '_blank', rel: 'noopener'
      }, img);
    } catch {
      return null;
    }
  }

  function preview(citeUrn) {
    return makePreview(citeUrn, false);
  }

  function renderPreview() {
    cancelPreviews();
    if (!previewUrn) {
      render(previewBox);
      return;
    }
    const item = makePreview(previewUrn, true);
    const obj = current ? lib?.objects.get(current.objectUrn) : null;
    render(previewBox,
      item ? h('li', { style: { listStyle: 'none' } }, item) : null,
      obj ? h('div', { id: 'image_caption', style: { overflowWrap: 'anywhere' } },
        obj.values.caption ? h('p', {}, obj.values.caption) : null,
        obj.values.rights ? h('p', {}, obj.values.rights) : null) : null);
  }

  function renderCollections() {
    const collections = imageCollections(lib);
    render(collectionsBox, h('h2', {}, 'Image Collections'),
      collections.length
        ? pagedCollections(collections)
        : h('p', {}, lib ? 'This library has no image collections.' : 'No library loaded.'));
  }

  function pagedCollections(collections) {
    const item = c => h('li', {},
      plainLink(app, c.urn, c.urn),
      h('br'),
      c.description || c.urn,
      ' ',
      clickable('[Browse images]', () => showCollection(c.urn)));
    return collections.length > PAGE_SIZE
      ? paged(collections, item, { tag: 'ul', size: PAGE_SIZE })
      : h('ul', {}, collections.map(item));
  }

  function imageLink(obj) {
    return h('a', {
      href: `?urn=${encodeURIComponent(obj.urn)}`,
      title: obj.urn,
      onclick: e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        open(obj.urn);
      }
    }, objectLabel(lib, obj) || obj.urn);
  }

  function renderCollectionImages(objects, title) {
    if (!objects.length) {
      render(collectionImages, h('p', {}, 'This collection contains no images.'));
      return;
    }
    render(collectionImages,
      h('h2', {}, title),
      objects.length > PAGE_SIZE
        ? paged(objects, obj => h('li', {}, imageLink(obj)), { tag: 'ul', size: PAGE_SIZE })
        : h('ul', {}, objects.map(obj => h('li', {}, imageLink(obj)))));
  }

  function clearCurrent() {
    destroyViewer();
    current = null;
    displayUrn = '';
    previewUrn = null;
    context = null;
    rois = [];
    groups = new Map();
    hiddenGroups = new Set();
    selected = -1;
    failed = false;
    mappedPage = 0;
    zoomedRoi = null;
    warnings = [];
    render(reported);
    render(navigation);
    render(status);
    renderPreview();
    renderData();
  }

  function showCollection(urn, objects = null) {
    syncLibrary();
    const p = parseCite(urn);
    const collection = lib?.collections.get(p.collectionUrn);
    if (!collection || !implementations(lib, p).length) {
      warn(`No image-object specified in ${urn}`);
      return false;
    }
    clearMessage();
    clearCurrent();
    displayUrn = urn;
    render(reported, urn);
    input.value = urn;
    validateInput();
    const list = objects || collection.objects || [];
    renderCollectionImages(list, collection.description || collection.urn);
    render(status, h('p', {}, list.length
      ? `Select an image from ${collection.description || collection.urn}.`
      : 'This collection contains no images.'));
    app.resize?.();
    return true;
  }

  function renderNavigation() {
    if (!current) {
      render(navigation);
      return;
    }
    const collection = lib.collections.get(current.collectionUrn);
    const objects = collection?.objects || [];
    const index = objects.findIndex(o => o.urn === current.objectUrn);
    const previous = index > 0 ? objects[index - 1] : null;
    const next = index >= 0 && index < objects.length - 1 ? objects[index + 1] : null;
    render(navigation, h('p', {},
      button('Previous Image', () => previous && open(previous.urn), { disabled: !previous }),
      ' ',
      button('Next Image', () => next && open(next.urn), { disabled: !next }),
      index >= 0 ? ` Image ${index + 1} of ${objects.length} ` : ' ',
      clickable('View Image Object', () => app.open(current.objectUrn)),
      ' ',
      clickable('View Whole Image', () => {
        zoomedRoi = null;
        if (viewer && ready) viewer.viewport.goHome();
      }),
      context && tryParse(context) ? [' ', 'Context: ', urnLink(app, context)] : null));
  }

  function setRois(list) {
    rois = list.map((r, index) => ({ ...validateRoi(r), index, overlay: null }));
    groups = new Map();
    for (const roi of rois) {
      const key = groupKey(roi);
      if (!groups.has(key)) groups.set(key, groups.size);
      roi.group = groups.get(key);
    }
    hiddenGroups = new Set();
    selected = -1;
    mappedPage = 0;
  }

  function mappedRecords() {
    return current && lib ? (indexFor(lib).dse.get(current.objectUrn) || []) : [];
  }

  function collectDse(records) {
    const result = [];
    const errors = [];
    for (const record of records) {
      try {
        const roi = dseRoi(record);
        if (roi) result.push(roi);
      } catch (e) {
        errors.push(`${record.urn}: ${e.message}`);
      }
    }
    return { result, errors };
  }

  function showAllMapped() {
    if (!current) return;
    const original = roiFromUrn(parseCite(displayUrn), context);
    const { result, errors } = collectDse(mappedRecords());
    const list = original ? [original, ...result] : result;
    open(current.objectUrn, { context, rois: list, preserveDisplay: displayUrn });
    if (errors.length) warn(`Some mapped regions could not be displayed. ${errors[0]}`);
  }

  function listedRois() {
    return rois;
  }

  function renderData() {
    render(groupsBox, [...groups].map(([key, id]) => {
      const hidden = hiddenGroups.has(id);
      const toggle = () => {
        if (hiddenGroups.has(id)) hiddenGroups.delete(id);
        else hiddenGroups.add(id);
        applyVisibility();
      };
      return h('li', {
        id: `image_showHideSwitch_${id}`,
        class: `${hidden ? 'image_showHideGroup_hidden' : 'image_showHideGroup_shown'} image_roiGroupHider_${id}`,
        role: 'button', tabindex: '0', 'aria-expanded': String(!hidden),
        onclick: toggle,
        onkeydown: e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        }
      }, `${hidden ? 'Show' : 'Hide'} Group ${id}: ${key}`);
    }));

    const records = mappedRecords();
    render(mappedControls, current && records.length ? h('p', {},
      button(`Show All Mapped Data (${records.length})`, showAllMapped),
      rois.length ? [' ', button('Clear Regions', () => open(current.objectUrn, { rois: [] }))] : null
    ) : (current && rois.length ? h('p', {},
      button('Clear Regions', () => open(current.objectUrn, { rois: [] }))) : null));
    renderMapped();
  }

  function hasText(urn) {
    const p = parseCts(urn);
    if (lib.catalog.has(p.text) || lib.byText?.has(p.text)) return true;
    for (const key of lib.catalog.keys()) {
      const c = tryParse(key);
      if (c && c.kind === 'cts' && c.namespace === p.namespace &&
          c.textGroup === p.textGroup && c.work === p.work) return true;
    }
    return false;
  }

  function objectContent(urn) {
    const p = parseCite(urn);
    const obj = lib.objects.get(p.objectUrn);
    if (obj) return plainLink(app, p.objectUrn, objectLabel(lib, obj), urn);
    if (!p.object || p.isRange) {
      const collection = lib.collections.get(p.collectionUrn);
      if (collection) return plainLink(app, p.objectUrn, collection.description || collection.urn, urn);
      return 'Collection not in library.';
    }
    return `Object ${p.objectUrn} not in Library`;
  }

  function mappedItem(roi) {
    const i = roi.index;
    const classes = ['citeLinks_linkItem', `image_roiGroup_${roi.group}`];
    if (hiddenGroups.has(roi.group)) classes.push('roi_hidden');
    if (selected === i) classes.push('image_roi_selected');
    const content = [];
    const data = tryParse(roi.dataUrn);

    if (data?.kind === 'cts') {
      if (roi.contextUrn && tryParse(roi.contextUrn)?.kind === 'cite') {
        content.push(objectContent(roi.contextUrn));
        content.push(h('br'));
      }
      if (hasText(roi.dataUrn)) content.push(urnLink(app, roi.dataUrn));
      else content.push(h('span', {}, roi.dataUrn), h('br'), '[text not in this library]');
    } else if (data?.kind === 'cite') {
      content.push(objectContent(roi.dataUrn));
      if (roi.contextUrn && roi.contextUrn !== roi.dataUrn && tryParse(roi.contextUrn)) {
        const ctx = tryParse(roi.contextUrn);
        const record = ctx.kind === 'cite' ? lib.objects.get(ctx.objectUrn) : null;
        content.push(h('br'), urnLink(app, roi.contextUrn,
          record ? objectLabel(lib, record) : roi.contextUrn));
      }
    } else {
      content.push(roi.dataUrn || `Region ${roiString(roi)}`);
    }

    content.push(' ', clickable('Zoom', e => {
      e.stopPropagation();
      selectRoi(i);
      zoomTo(roi);
    }, { title: 'Zoom to this region' }));

    const item = h('li', {
      id: `image_mappedUrn_${i}`,
      class: classes.join(' '),
      onclick: e => {
        if (e.target.closest('a')) return;
        selectRoi(i);
      },
      onmouseenter: () => hover(i, true),
      onmouseleave: () => hover(i, false)
    }, content);
    if (roi.group >= GROUP_COLORS.length) item.style.borderLeft = `3px solid ${GROUP_COLORS[roi.group % GROUP_COLORS.length]}`;
    return item;
  }

  function renderMapped() {
    const items = listedRois();
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    mappedPage = Math.min(mappedPage, pages - 1);
    const start = mappedPage * PAGE_SIZE;
    const list = h('ul', {}, items.slice(start, start + PAGE_SIZE).map(mappedItem));
    render(mappedData, list,
      items.length > PAGE_SIZE ? h('p', {},
        button('Previous', () => { mappedPage--; renderMapped(); }, { disabled: mappedPage === 0 }),
        ` ${start + 1}–${Math.min(start + PAGE_SIZE, items.length)} of ${items.length} `,
        button('Next', () => { mappedPage++; renderMapped(); }, { disabled: mappedPage >= pages - 1 })) : null);
  }

  function hover(i, active) {
    rois[i]?.overlay?.classList.toggle('image_roi_hovered', active);
    mappedData.querySelector(`#image_mappedUrn_${i}`)?.classList.toggle('image_roi_hovered', active);
  }

  function applyVisibility() {
    for (const [key, id] of groups) {
      const hidden = hiddenGroups.has(id);
      const toggle = groupsBox.querySelector(`#image_showHideSwitch_${id}`);
      if (toggle) {
        toggle.classList.toggle('image_showHideGroup_hidden', hidden);
        toggle.classList.toggle('image_showHideGroup_shown', !hidden);
        toggle.setAttribute('aria-expanded', String(!hidden));
        toggle.textContent = `${hidden ? 'Show' : 'Hide'} Group ${id}: ${key}`;
      }
      for (const el of root.querySelectorAll(`.image_roiGroup_${id}`)) {
        el.classList.toggle('roi_hidden', hidden);
      }
    }
  }

  function selectRoi(i, reveal = false) {
    selected = i;
    if (reveal && i >= 0) {
      const page = Math.floor(i / PAGE_SIZE);
      if (page !== mappedPage) {
        mappedPage = page;
        renderMapped();
      }
    }
    for (const el of root.querySelectorAll('.image_roi_selected')) el.classList.remove('image_roi_selected');
    if (i >= 0) {
      rois[i]?.overlay?.classList.add('image_roi_selected');
      const item = mappedData.querySelector(`#image_mappedUrn_${i}`);
      item?.classList.add('image_roi_selected');
      if (reveal && item) item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function imageBounds() {
    const item = viewer?.world?.getItemAt(0);
    if (!item) return null;
    if (typeof item.getBounds === 'function') return item.getBounds();
    if (typeof item.getBoundsNoRotate === 'function') return item.getBoundsNoRotate();
    const size = item.getContentSize();
    return new window.OpenSeadragon.Rect(0, 0, 1, size.y / size.x);
  }

  function rectFor(roi) {
    const bounds = imageBounds();
    if (!bounds) return null;
    return new window.OpenSeadragon.Rect(
      bounds.x + roi.l * bounds.width,
      bounds.y + roi.t * bounds.height,
      roi.w * bounds.width,
      roi.h * bounds.height);
  }

  function zoomTo(roi, immediately = false) {
    if (!roi) return;
    zoomedRoi = roi;
    if (!viewer || !ready) return;
    const rect = rectFor(roi);
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      warn('This region has no area to zoom into.');
      return;
    }
    const OSD = window.OpenSeadragon;
    const paddingX = rect.width * 0.1;
    const paddingY = rect.height * 0.1;
    viewer.viewport.fitBounds(new OSD.Rect(
      rect.x - paddingX, rect.y - paddingY,
      rect.width + 2 * paddingX, rect.height + 2 * paddingY), immediately);
  }

  function sourcesForCurrent() {
    const impls = implementations(lib, current);
    const local = !!app.useLocalImages;
    const candidates = [];
    const deep = protocol(impls, local ? 'localDeepZoom' : 'iipDeepZoom');
    const flat = protocol(impls, local ? 'JPG' : 'iiifApi');
    const errors = [];
    if (deep) {
      try {
        candidates.push({
          type: 'deepzoom',
          url: local ? localPath(app, current, deep, 'dzi') : iipPath(current, deep)
        });
      } catch (e) { errors.push(e.message); }
    }
    if (flat) {
      try {
        candidates.push({
          type: 'image',
          url: local ? localPath(app, current, flat, 'jpg') : iiifPath(current, flat)
        });
      } catch (e) { errors.push(e.message); }
    }
    if (!candidates.length) {
      throw new Error(errors[0] || `No ${local ? 'local' : 'remote'} image source is available for ${current.objectUrn}.`);
    }
    return candidates;
  }

  function initializeViewer() {
    if (!current || viewer || failed || !isVisible()) return;
    let candidates;
    try {
      candidates = sourcesForCurrent();
    } catch (e) {
      showError(e.message);
      return;
    }
    startCandidate(candidates, 0);
  }

  function showError(message) {
    failed = true;
    destroyViewer();
    const alternatives = [];
    if (current) {
      const impls = implementations(lib, current);
      const other = app.useLocalImages
        ? impls.some(o => ['iiifApi', 'iipDeepZoom'].includes(o.values.protocol))
        : impls.some(o => ['JPG', 'localDeepZoom'].includes(o.values.protocol));
      alternatives.push(button('Retry', () => {
        failed = false;
        render(status);
        initializeViewer();
      }));
      if (other && !app.serverMode) {
        const useLocal = !app.useLocalImages;
        alternatives.push(' ', button(useLocal ? 'Use Local Images' : 'Use Remote Images', () => {
          app.useLocalImages = useLocal;
          const toggle = document.getElementById('citeMain_localImageSwitch');
          if (toggle) toggle.checked = useLocal;
          refreshSource();
          app.views?.object?.refreshSource?.();
        }));
      }
    }
    render(status, h('p', {}, message), h('p', {}, alternatives));
    warn(message);
  }

  function startCandidate(candidates, candidateIndex) {
    destroyViewer();
    const token = generation;
    const OSD = window.OpenSeadragon;
    if (!OSD) {
      showError('The image viewer could not be loaded.');
      return;
    }
    const candidate = candidates[candidateIndex];
    let tileWarning = false;

    const fail = message => {
      if (token !== generation) return;
      // Leave the OpenSeadragon event handler before destroying its viewer.
      queueMicrotask(() => {
        if (token !== generation) return;
        if (candidateIndex + 1 < candidates.length) {
          if (isVisible()) startCandidate(candidates, candidateIndex + 1);
          else destroyViewer();
        } else {
          showError(`Unable to load image ${current?.objectUrn || ''}. ${message || ''}`.trim());
        }
      });
    };

    try {
      render(status);
      const instance = OSD({
        id: 'image_zoomContainer',
        element: zoomContainer,
        prefixUrl: 'citeApp-js/images/',
        crossOriginPolicy: 'Anonymous',
        ajaxWithCredentials: false,
        defaultZoomLevel: 1,
        minZoomImageRatio: 0.25,
        immediateRender: true
      });
      viewer = instance;

      if (typeof instance.guides === 'function') {
        instance.guides({
          allowRotation: false,
          horizontalGuideButton: null,
          verticalGuideButton: null,
          prefixUrl: 'citeApp-js/images/',
          removeOnClose: false,
          useSessionStorage: false,
          navImages: {
            guideHorizontal: {
              REST: 'guidehorizontal_rest.png',
              GROUP: 'guidehorizontal_grouphover.png',
              HOVER: 'guidehorizontal_hover.png',
              DOWN: 'guidehorizontal_pressed.png'
            },
            guideVertical: {
              REST: 'guidevertical_rest.png',
              GROUP: 'guidevertical_grouphover.png',
              HOVER: 'guidevertical_hover.png',
              DOWN: 'guidevertical_pressed.png'
            }
          }
        });
      }

      instance.addHandler('open', () => {
        if (token !== generation || viewer !== instance) return;
        ready = true;
        for (const roi of rois) {
          const i = roi.index;
          const classes = ['image_mappedROI', `image_roiGroup_${roi.group}`, `image_mappedUrn_${i}`];
          if (hiddenGroups.has(roi.group)) classes.push('roi_hidden');
          if (selected === i) classes.push('image_roi_selected');
          const overlay = h('a', {
            id: `image_mappedROI_${i}`,
            class: classes.join(' '),
            'data-urn': roi.dataUrn || '',
            title: roi.dataUrn || `Region ${roiString(roi)}`,
            role: 'button',
            tabindex: '0',
            onclick: e => {
              e.preventDefault();
              e.stopPropagation();
              selectRoi(i, true);
            },
            ondblclick: e => {
              e.preventDefault();
              e.stopPropagation();
              selectRoi(i, true);
              zoomTo(roi);
            },
            onkeydown: e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                selectRoi(i, true);
              }
            },
            onmouseenter: () => hover(i, true),
            onmouseleave: () => hover(i, false)
          });
          if (roi.group >= GROUP_COLORS.length) {
            overlay.style.outline = `3px solid ${GROUP_COLORS[roi.group % GROUP_COLORS.length]}`;
          }
          roi.overlay = overlay;
          instance.addOverlay(overlay, rectFor(roi));
        }
        if (zoomedRoi) zoomTo(zoomedRoi, true);
        if (warnings.length) warn(`Some mapped regions could not be displayed. ${warnings[0]}`);
        else clearMessage();
        app.resize?.();
      });

      instance.addHandler('open-failed', e => fail(e.message));
      instance.addHandler('tile-load-failed', () => {
        if (token !== generation || tileWarning) return;
        tileWarning = true;
        warn('Some parts of the image could not be loaded.');
      });

      instance.open(candidate.type === 'image'
        ? { type: 'image', url: candidate.url }
        : candidate.url);
    } catch (e) {
      fail(e.message);
    }
  }

  function syncLibrary() {
    if (lib !== (app.lib || null)) reset();
  }

  function open(urn, options = {}) {
    syncLibrary();
    options = options || {};
    try {
      if (!lib) throw new Error('No library loaded.');
      const parsed = parseUrn(typeof urn === 'string' ? urn.trim() : urn);

      if (parsed.kind === 'cts') {
        const matches = indexFor(lib).dseList.filter(record => {
          try { return ctsOverlaps(parsed.raw || urn, record.values.passage); }
          catch { return false; }
        });
        if (!matches.length) throw new Error(`No image is mapped to ${urn}.`);
        const first = parseCite(matches[0].values.imageroi);
        const sameImage = matches.filter(r => parseCite(r.values.imageroi).objectUrn === first.objectUrn);
        const { result } = collectDse(sameImage);
        return open(first.objectUrn, { ...options, rois: options.rois || result });
      }

      if (!implementations(lib, parsed).length) {
        const record = lib.objects.get(parsed.objectUrn);
        if (record && indexFor(lib).dseList.includes(record)) {
          const roi = dseRoi(record);
          return open(record.values.imageroi, {
            ...options,
            context: record.urn,
            rois: options.rois || (roi ? [roi] : [])
          });
        }
        throw new Error(`No binary image is available for ${urn}.`);
      }

      const collection = lib.collections.get(parsed.collectionUrn);
      if (!parsed.object) return showCollection(parsed.collectionUrn);
      if (parsed.isRange) {
        const objects = collection?.objects || [];
        const start = objects.findIndex(o => o.urn === parsed.collectionUrn + parsed.rangeStart);
        const end = objects.findIndex(o => o.urn === parsed.collectionUrn + parsed.rangeEnd);
        if (start < 0 || end < start) throw new Error(`Invalid image range: ${urn}.`);
        return showCollection(parsed.raw || urn, objects.slice(start, end + 1));
      }
      if (collection && !lib.objects.has(parsed.objectUrn)) {
        throw new Error(`Image ${parsed.objectUrn} is not in this library.`);
      }

      const nextContext = options.context || null;
      const requestedRoi = roiFromUrn(parsed, nextContext);
      let nextRois;
      if (Array.isArray(options.rois)) {
        nextRois = options.rois.map(validateRoi);
      } else {
        nextRois = requestedRoi ? [requestedRoi] : [];
      }

      destroyViewer();
      clearMessage();
      current = parsed;
      displayUrn = options.preserveDisplay || (typeof urn === 'string' ? urn.trim() : parsed.raw) || parsed.objectUrn;
      context = nextContext;
      failed = false;
      warnings = [];
      setRois(nextRois);
      zoomedRoi = requestedRoi && requestedRoi.w > 0 && requestedRoi.h > 0 ? requestedRoi : null;

      if (context) {
        const ctx = tryParse(context);
        const index = rois.findIndex(r => r.contextUrn &&
          (r.contextUrn === context || (ctx?.kind === 'cite' && tryParse(r.contextUrn)?.objectUrn === ctx.objectUrn)));
        if (index >= 0) {
          selected = index;
          mappedPage = Math.floor(index / PAGE_SIZE);
        }
      }

      if (nextRois.length === 1) {
        previewUrn = `${parsed.objectUrn}@${roiString(nextRois[0])}`;
      } else if (nextRois.length > 1) {
        previewUrn = parsed.objectUrn;
      } else {
        previewUrn = parsed.objectUrn;
      }

      render(reported, displayUrn);
      input.value = parsed.objectUrn;
      validateInput();
      render(status);
      renderPreview();
      renderData();
      renderNavigation();

      // Keep the collection browser available without duplicating large lists.
      if (collection) {
        const objects = collection.objects || [];
        if (objects.length > 1) {
          renderCollectionImages(objects, collection.description || collection.urn);
        } else render(collectionImages);
      } else render(collectionImages);

      initializeViewer();
      app.resize?.();
      return true;
    } catch (e) {
      warn(e.message || String(e));
      return false;
    }
  }

  function reset() {
    destroyViewer();
    cancelPreviews();
    lib = app.lib || null;
    current = null;
    displayUrn = '';
    previewUrn = null;
    context = null;
    rois = [];
    groups = new Map();
    hiddenGroups = new Set();
    selected = -1;
    failed = false;
    mappedPage = 0;
    zoomedRoi = null;
    warnings = [];
    clearMessage();
    input.value = '';
    validateInput();
    render(reported);
    render(navigation);
    render(collectionImages);
    render(previewBox);
    renderCollections();
    renderData();
    render(status, h('p', {}, imageCollections(lib).length
      ? 'Select an image collection or enter an image URN.'
      : (lib ? 'This library has no images.' : 'No library loaded.')));
  }

  function show() {
    syncLibrary();
    if (viewer) {
      if (isVisible()) viewer.forceResize?.();
      return;
    }
    initializeViewer();
  }

  function refreshSource() {
    syncLibrary();
    destroyViewer();
    failed = false;
    hiddenGroups.clear();
    renderPreview();
    renderData();
    render(status);
    if (current) initializeViewer();
    else if (!displayUrn) {
      render(status, h('p', {}, imageCollections(lib).length
        ? 'Select an image collection or enter an image URN.'
        : (lib ? 'This library has no images.' : 'No library loaded.')));
    }
  }

  reset();

  return {
    element: root,
    reset,
    open,
    show,
    preview,
    refreshSource,
    destroy() {
      destroyViewer();
      cancelPreviews();
    }
  };
}
