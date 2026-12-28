// Portions derived from CITE-App, © 2017–2019 Neel Smith and Christopher Blackwell.
// SPDX-License-Identifier: GPL-3.0-only
import { app } from './context.js';
import { h, render } from './dom.js';
import { parseCex, getPassages } from './cex.js';
import { parseUrn } from './urn.js';
import { config } from './config.js';
import { analyses } from './analysis.js';
import { createTextView } from './text-view.js';
import { createExploreView } from './explore-view.js';
import { createObjectView } from './object-view.js';
import { createImageView, imageSources } from './image-view.js';
import { createRelationsView } from './relations-view.js';

app.imagePath = config.imagePath;
app.serverMode = config.serverMode;
app.useLocalImages = !config.serverMode;

app.views = {
  text: createTextView(app),
  explore: createExploreView(app),
  object: createObjectView(app),
  image: createImageView(app),
  relations: createRelationsView(app)
};

const tabs = [
  ['text', 'app_tab_texts', 'Browse Texts'],
  ['explore', 'app_tab_ng', 'Explore Texts'],
  ['object', 'app_tab_collections', 'Collections'],
  ['image', 'app_tab_images', 'Images'],
  ['relations', 'app_tab_relations', 'Relations']
];

const headerInfo = h('span', { id: 'app_header_cexInfo' }, 'No library loaded.');
const footerInfo = h('p', {}, 'No library loaded.');
const imageSwitch = h('div', { id: 'imageSourceSwitchContainer', class: 'app_hidden' });
const tabContainer = h('div', { class: 'app_tabs' });
const tabElements = {};

for (const [name, id, label] of tabs) {
  const radio = h('input', {
    type: 'radio', id: `tab-${name}`, name: 'tab-group-1',
    onchange: () => app.changeTab(name)
  });
  tabElements[name] = h('div', { id, class: 'app_visible app_tab' },
    radio, h('label', { class: 'tab_label', for: `tab-${name}` }, label),
    h('div', { class: 'content' }, app.views[name].element));
  tabContainer.append(tabElements[name]);
}

let loadSequence = 0;

const filePicker = h('input', {
  id: 'app_filePicker', type: 'file', accept: '.cex,.txt',
  onchange: async e => {
    const file = e.target.files[0];
    if (!file) return;
    const sequence = ++loadSequence;
    app.message('Loading local library.', 0);
    try {
      const content = await file.text();
      if (sequence === loadSequence) loadContent(content, { local: true });
    } catch (error) {
      if (sequence === loadSequence) app.message(`Unable to read local library: ${error.message}`, 2);
    } finally {
      e.target.value = '';
    }
  }
});

function drawImageSwitch() {
  const sources = app.lib ? imageSources(app.lib) : { hasImages: false };
  if (!sources.hasImages || app.serverMode) {
    imageSwitch.className = 'app_hidden';
    render(imageSwitch);
    return;
  }
  imageSwitch.className = 'app_visible';
  const both = sources.hasLocal && sources.hasRemote;
  render(imageSwitch, 'Image Source: ',
    both ? h('div', { class: 'onoffswitch app_visible' },
      h('input', {
        type: 'checkbox', name: 'onoffswitch', class: 'onoffswitch-checkbox app_visible',
        id: 'citeMain_localImageSwitch', checked: app.useLocalImages,
        'aria-label': 'Use local images',
        onchange: e => {
          app.useLocalImages = e.target.checked;
          app.views.image.refreshSource?.();
          app.views.object.refreshSource?.();
        }
      }),
      h('label', { class: 'onoffswitch-label', for: 'citeMain_localImageSwitch' },
        h('span', { class: 'image_onoffswitch-inner onoffswitch-inner' }),
        h('span', { class: 'image_onoffswitch-switch onoffswitch-switch' })))
      : h('span', {}, sources.hasLocal ? 'Using Local Images' : 'Using Remote Images'));
}

function requestedUrn() {
  return new URLSearchParams(location.search).get('urn');
}

app.open = (urn, { history: historyMode = 'push' } = {}) => {
  try {
    if (!app.lib) throw new Error('No library loaded.');
    const parsed = parseUrn(urn);
    if (parsed.kind === 'cts') {
      app.views.text.open(urn);
      app.changeTab('text');
    } else {
      app.views.object.open(urn);
      app.changeTab('object');
    }
    if (historyMode !== 'none') {
      const url = new URL(location.href);
      if (url.searchParams.get('urn') !== urn) {
        url.searchParams.set('urn', urn);
        if (historyMode === 'replace') history.replaceState(null, '', url);
        else history.pushState(null, '', url);
      }
    }
    return true;
  } catch (error) {
    app.message(`Failed to load URN: ${error.message}`, 2);
    return false;
  }
};

function loadContent(content, { local = false } = {}) {
  let lib;
  try {
    lib = parseCex(content);
  } catch (error) {
    app.message(`${error.message}. Invalid CEX file.`, 2);
    return false;
  }
  app.lib = lib;
  for (const area of Object.keys(app.messages)) {
    clearTimeout(app.timers[area]);
    app.messages[area].visible = false;
    app.drawMessage(area);
  }
  const sources = imageSources(lib);
  app.useLocalImages = !app.serverMode;
  if (sources.hasLocal && !sources.hasRemote) app.useLocalImages = true;
  if (sources.hasRemote && !sources.hasLocal) app.useLocalImages = false;

  const metadata = `Repository: ${lib.name}. Library URN: ${lib.urn}. License: ${lib.license}`;
  headerInfo.textContent = metadata;
  footerInfo.textContent = metadata;
  const hasTexts = lib.nodes.length > 0;
  const visible = {
    text: hasTexts,
    explore: hasTexts,
    object: lib.collections.size > 0,
    image: sources.hasImages,
    relations: lib.relations.length > 0
  };
  for (const [name] of tabs) {
    tabElements[name].className = `${visible[name] ? 'app_visible' : 'app_hidden'} app_tab`;
    document.getElementById(`tab-${name}`).checked = false;
  }
  drawImageSwitch();
  for (const [name] of tabs) {
    app.attempt('main', () => app.views[name].reset());
  }
  const first = visible.text ? 'text' : tabs.map(t => t[0]).find(name => visible[name]);
  if (first) app.changeTab(first);

  const parts = [];
  parts.push(hasTexts ? `Updated text repository: ${lib.byText.size} works.` : 'No texts.');
  parts.push(lib.collections.size
    ? `${lib.collections.size} collections. ${lib.objects.size} objects.`
    : 'No Collections.');
  if (lib.warnings?.length) {
    const shown = lib.warnings.slice(0, 6);
    const extra = lib.warnings.length - shown.length;
    const warningText = extra > 0 ? `${shown.join(' ')} ${extra} more warnings.` : shown.join(' ');
    app.message(`${parts.join(' ')} ${warningText}`, 2);
    clearTimeout(app.timers.main);
  } else {
    app.message(parts.join(' '), 0);
  }

  const urn = requestedUrn();
  if (urn) {
    if (local && !libraryContains(lib, urn)) {
      const url = new URL(location.href);
      url.searchParams.delete('urn');
      history.replaceState(null, '', url);
    } else {
      app.open(urn, { history: 'none' });
    }
  }
  return true;
}

function libraryContains(lib, urn) {
  try {
    const p = parseUrn(urn);
    if (p.kind === 'cts') return getPassages(lib, urn).length > 0;
    return p.object ? lib.objects.has(p.objectUrn) : lib.collections.has(p.collectionUrn);
  } catch {
    return false;
  }
}

async function fetchLibrary(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Request for remote library failed with code ${response.status}`);
  return response.text();
}

async function loadRemote(url, fallback = null) {
  const sequence = ++loadSequence;
  app.message('Loading default library. Please be patient…', 1);
  try {
    const content = await fetchLibrary(url);
    if (sequence === loadSequence) loadContent(content);
  } catch (error) {
    if (sequence !== loadSequence) return;
    if (fallback) {
      try {
        const content = await fetchLibrary(fallback);
        if (sequence !== loadSequence) return;
        if (loadContent(content)) {
          app.message(`${app.messages.main.text} Loaded the bundled copy because the remote library was unavailable.`, 0);
        }
        return;
      } catch { /* Report the original failure below. */ }
    }
    if (sequence === loadSequence) app.message(error.message, 2);
  }
}

app.loadContent = content => {
  ++loadSequence;
  return loadContent(content);
};
app.loadRemote = url => loadRemote(url);

const link = (href, text) => h('a', { href }, text);

document.body.append(h('div', { id: 'main-wrapper' },
  h('header', {},
    headerInfo,
    h('span', { id: 'app_filePickerSpan' },
      h('label', { for: 'app_filePicker' }, 'Choose a local ', h('code', {}, '.cex'), ' file'),
      filePicker,
      imageSwitch),
    'CITE Environment ',
    h('span', { id: 'app_header_versionInfo' }, 'version 1.16.0 (JavaScript)'),
    ' ',
    h('span', { id: 'app_help_link' }, '[ ',
      h('a', { target: '_blank', rel: 'noopener', href: 'https://github.com/cite-architecture/CITE-App/wiki' }, 'Online Help'),
      ' ]')),
  h('article', { id: 'main_Container' }, app.messageElement('main'), tabContainer),
  h('div', { class: 'push' }),
  h('footer', {},
    footerInfo,
    h('p', {},
      'CITE/CTS is ©2002–2018 Neel Smith and Christopher Blackwell. The original implementation of the ',
      link('https://cite-architecture.github.io', 'CITE'),
      ' data models was written by Neel Smith and Christopher Blackwell using ',
      link('https://www.scala-lang.org', 'Scala'), ', ',
      link('https://www.scala-js.org', 'Scala-JS'), ', and ',
      link('https://github.com/ThoughtWorksInc/Binding.scala', 'Binding.scala'),
      '. This JavaScript version is derived from ',
      link('https://github.com/cite-architecture/CITE-App', 'CITE-App'),
      '. Licensed under the ',
      link('https://www.gnu.org/licenses/gpl-3.0.en.html', 'GPL 3.0'),
      '. Source code on ', link('https://github.com/Eumaeus/CITE-App.js', 'GitHub'),
      '. Copyright and licensing information for the default library is available ',
      link('https://raw.githubusercontent.com/Eumaeus/cts-demo-corpus/master/CEX-Files/LICENSE.markdown', 'here'),
      '. Report bugs by ', link('https://github.com/Eumaeus/CITE-App.js/issues', 'filing issues on GitHub.'),
      ' '))));

// The original tab panels are absolutely positioned. Keep their container tall
// enough for the active panel so the footer does not overlap its content.
const observer = new ResizeObserver(() => app.resize());
app.resize = () => {
  const content = tabElements[app.tab]?.querySelector('.content');
  if (content && document.getElementById(`tab-${app.tab}`).checked) {
    tabContainer.style.minHeight = `${Math.max(400, content.offsetTop + content.offsetHeight)}px`;
  } else {
    tabContainer.style.minHeight = '400px';
  }
};
for (const [name] of tabs) observer.observe(tabElements[name].querySelector('.content'));

// Touch screens retain hover after a tap, so dismiss a menu once an item is chosen.
const mobileQuery = window.matchMedia('(max-width: 760px), (hover: none)');
document.addEventListener('click', e => {
  const path = e.composedPath();
  const content = path.find(el => el instanceof Element && el.classList.contains('dropdown-content'));
  const menu = path.find(el => el instanceof Element && el.classList.contains('dropdown'));
  if (!menu) return;
  if (!content) {
    menu.classList.remove('dropdown-dismissed');
    return;
  }
  if (!mobileQuery.matches) return;
  if (e.target instanceof Element && e.target.closest('button, input, select, textarea')) return;
  const item = path.find(el => el instanceof Element && (el.matches('p, a, [role="link"]')));
  if (item && content.contains(item)) menu.classList.add('dropdown-dismissed');
});
document.addEventListener('mouseout', e => {
  const menu = e.target instanceof Element ? e.target.closest('.dropdown-dismissed') : null;
  if (menu && !(e.relatedTarget instanceof Node && menu.contains(e.relatedTarget))) {
    menu.classList.remove('dropdown-dismissed');
  }
});
document.addEventListener('focusin', e => {
  const menu = e.target instanceof Element ? e.target.closest('.dropdown') : null;
  if (menu && !menu.contains(e.relatedTarget) && e.target.matches(':focus-visible')) {
    menu.classList.remove('dropdown-dismissed');
  }
});

window.addEventListener('popstate', () => {
  const urn = requestedUrn();
  if (urn && app.lib) app.open(urn, { history: 'none' });
});

// Public entry point for registering additional analyses.
window.CiteApp = Object.freeze({
  analyses,
  loadContent: app.loadContent,
  loadRemote: app.loadRemote,
  open: urn => app.open(urn),
  get library() { return app.lib; }
});

const customLibrary = new URLSearchParams(location.search).get('cex');
if (customLibrary) loadRemote(customLibrary);
else loadRemote(config.defaultLibraryUrl, config.fallbackLibraryUrl);
