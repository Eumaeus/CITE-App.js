// SPDX-License-Identifier: GPL-3.0-only
import { h, render } from './dom.js';

export const app = {
  lib: null,
  views: {},
  tab: 'text',
  useLocalImages: true,
  imagePath: '',
  serverMode: false,
  messages: {},
  timers: {},

  changeTab(tab) {
    const radio = document.getElementById(`tab-${tab}`);
    if (!radio) return;
    this.tab = tab;
    radio.checked = true;
    this.views[tab]?.show?.();
    this.resize?.();
  },

  message(text, level = 0, area = 'main') {
    this.messages[area] = { text: String(text), level, visible: true };
    clearTimeout(this.timers[area]);
    this.timers[area] = setTimeout(() => {
      if (this.messages[area]) this.messages[area].visible = false;
      this.drawMessage(area);
    }, area === 'main' ? 10000 : 6000);
    this.drawMessage(area);
  },

  messageElement(area = 'main') {
    const ids = {
      main: 'main_message', text: 'o2_message', explore: 'ngram_message',
      object: 'object_message', image: 'image_message', relations: 'relations_message'
    };
    const el = h('div', { id: ids[area] || `${area}_message`, 'data-message': area, role: 'status' });
    this.fillMessage(el, area);
    return el;
  },

  fillMessage(el, area) {
    const m = this.messages[area];
    el.className = `app_message ${m?.visible ? 'app_visible' : 'app_hidden'} ${['default', 'wait', 'warn'][m?.level || 0] || 'default'}`;
    render(el, h('p', {}, m?.text || ''));
  },

  drawMessage(area) {
    for (const el of document.querySelectorAll('[data-message]')) {
      if (el.dataset.message === area) this.fillMessage(el, area);
    }
  },

  /** Run an action and report errors in the relevant view. */
  attempt(area, fn) {
    try {
      const result = fn();
      if (result && typeof result.catch === 'function') {
        return result.catch(e => this.message(e.message || String(e), 2, area));
      }
      return result;
    } catch (e) {
      this.message(e.message || String(e), 2, area);
      return undefined;
    }
  }
};
