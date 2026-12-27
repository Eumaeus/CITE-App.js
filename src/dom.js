// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { isUrn, parseUrn, parseCite } from './urn.js';
import { textLabel, objectLabel } from './cex.js';

/** Create a DOM element. Strings are inserted as text, never as HTML. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'class' || key === 'className') {
        el.className = value;
      } else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') {
        el[key] = value;
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(el.style, value);
      } else {
        el.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function render(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export function button(label, onclick, attrs = {}) {
  return h('button', { type: 'button', ...attrs, onclick }, label);
}

export function clickable(label, onclick, attrs = {}) {
  return h('span', {
    ...attrs,
    class: `app_clickable ${attrs.class || ''}`.trim(),
    role: 'link',
    tabindex: '0',
    onclick,
    onkeydown: e => {
      if (e.key === 'Enter') { e.preventDefault(); onclick(e); }
    }
  }, label);
}

export function dropdown(id, title, items, titleAttrs = {}) {
  return h('div', { id, class: items.length ? 'dropdown' : 'dropdown empty' },
    h('span', titleAttrs, title),
    h('div', { class: 'dropdown-content' }, items));
}

export function select(attrs, options, value) {
  const el = h('select', attrs, options.map(o => {
    const [v, label] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v }, label);
  }));
  if (value !== undefined && value !== null) el.value = value;
  return el;
}

export function labelFor(lib, urn) {
  if (!lib || !urn) return urn || '';
  try {
    const p = parseUrn(urn);
    if (p.kind === 'cts') return textLabel(lib, urn);
    const obj = lib.objects.get(p.objectUrn);
    if (obj) return objectLabel(lib, obj);
    const coll = lib.collections.get(p.collectionUrn);
    if (coll) return coll.description;
  } catch { /* Display unresolved values as written. */ }
  return urn;
}

/** A link that opens a CTS or CITE URN inside the application. */
export function urnLink(app, urn, label = urn) {
  if (!urn) return '';
  if (!isUrn(urn)) return String(urn);
  return h('a', {
    class: 'app_clickable',
    href: `?urn=${encodeURIComponent(urn)}`,
    title: urn,
    onclick: e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      app.open(urn);
    }
  }, label);
}

const allowedTags = new Set(('a abbr b bdi bdo blockquote br caption cite code col colgroup dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp small span strong sub summary sup table tbody td tfoot th thead tr u ul ' +
  'lemma foreign unclear add choice corr expan gap quote ref w sic supplied speaker hi l lg lb pb ab seg note title name persname placename num g orig reg sic surplus unreadable').split(/\s+/));
const blockedTags = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'noscript', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base']);

export function safeUrl(url) {
  if (!url) return false;
  const normalized = url.replace(/[\u0000-\u0020\u007f]/g, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
    return /^(https?:|mailto:)/i.test(normalized);
  }
  return true;
}

/** Render scholarly markup and Markdown while removing active content. */
export function richText(app, content, { markdown = false, tag = 'span', attrs = {} } = {}) {
  const el = h(tag, attrs);
  const source = String(content ?? '');
  let html = source;
  if (markdown && typeof window.marked !== 'undefined') {
    html = typeof window.marked.parse === 'function' ? window.marked.parse(source) : window.marked(source);
  } else if (!source.includes('<')) {
    el.textContent = source;
    return el;
  }
  const template = document.createElement('template');
  template.innerHTML = html;
  const copy = (node, parent) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.textContent));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const name = node.localName.toLowerCase();
    if (blockedTags.has(name)) return;
    let target = parent;
    if (allowedTags.has(name)) {
      target = document.createElement(name);
      for (const attr of node.attributes) {
        const key = attr.name.toLowerCase();
        if (['class', 'lang', 'dir', 'rend', 'type', 'n', 'title', 'alt', 'colspan', 'rowspan', 'id', 'xml:lang'].includes(key)) {
          // Avoid collisions with application element IDs.
          if (key !== 'id') target.setAttribute(key, attr.value);
        } else if ((key === 'href' || key === 'src') && safeUrl(attr.value)) {
          target.setAttribute(key, attr.value);
        }
      }
      const ref = node.getAttribute('target') || node.getAttribute('href') || '';
      if (app && (name === 'ref' || name === 'a') && isUrn(ref)) {
        const link = urnLink(app, ref);
        for (const child of node.childNodes) copy(child, link);
        if (!node.childNodes.length) link.textContent = ref;
        parent.append(link);
        return;
      }
      parent.append(target);
    }
    for (const child of node.childNodes) copy(child, target);
  };
  for (const child of template.content.childNodes) copy(child, el);
  return el;
}

export function propertyUrn(objectUrn, property) {
  const p = parseCite(objectUrn);
  return `${p.collectionUrn.slice(0, -1)}.${property}:${p.object || ''}`;
}

export function download(filename, content, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Paginate large result lists while keeping every item reachable. */
export function paged(items, renderItem, { tag = 'ol', attrs = {}, size = 100 } = {}) {
  const wrapper = h('div');
  let page = 0;
  const draw = () => {
    const start = page * size;
    const listAttrs = tag === 'ol' ? { start: start + 1, ...attrs } : attrs;
    const list = h(tag, listAttrs, items.slice(start, start + size).map((item, i) => renderItem(item, start + i)));
    const controls = items.length > size ? h('p', {},
      button('Previous', () => { page--; draw(); }, { disabled: page === 0 }),
      ` ${start + 1}–${Math.min(start + size, items.length)} of ${items.length} `,
      button('Next', () => { page++; draw(); }, { disabled: start + size >= items.length })) : null;
    render(wrapper, list, controls);
  };
  draw();
  return wrapper;
}
