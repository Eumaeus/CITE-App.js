// SPDX-License-Identifier: GPL-3.0-only
/**
 * Registry for text analyses.
 *
 * An analysis is:
 * {
 *   id: unique string,
 *   label: displayed name,
 *   options: [{ name, label, type: 'text'|'number'|'checkbox'|'select', default, choices }],
 *   appliesTo?: (lib, scope) => boolean,
 *   run: ({ lib, nodes, scope, options, filters }) => result | Promise<result>
 * }
 *
 * A result has one of these forms:
 *   { kind: 'passages', items: [{ urn, context }] }
 *   { kind: 'groups', items: [{ label, count, urns: [urn] }] }
 *   { kind: 'table', columns: [string], rows: [[value]], rowUrns?: [urn] }
 *
 * Filters are predicates (node, lib) => boolean. They are applied before an
 * analysis runs, giving every analysis the same subset of passages.
 */
export class AnalysisRegistry {
  constructor() {
    this.analyses = new Map();
    this.passageViews = new Map();
    this.listeners = new Set();
  }

  register(analysis) {
    if (!analysis?.id || !analysis.label || typeof analysis.run !== 'function') {
      throw new Error('An analysis requires an id, a label, and a run function.');
    }
    if (this.analyses.has(analysis.id)) throw new Error(`Analysis already registered: ${analysis.id}`);
    this.analyses.set(analysis.id, analysis);
    this.notify();
    return () => {
      this.analyses.delete(analysis.id);
      this.notify();
    };
  }

  /** Register an optional annotation displayed beneath a passage in Browse Texts. */
  registerPassageView(view) {
    if (!view?.id || !view.label || typeof view.render !== 'function') {
      throw new Error('A passage view requires an id, a label, and a render function.');
    }
    if (this.passageViews.has(view.id)) throw new Error(`Passage view already registered: ${view.id}`);
    this.passageViews.set(view.id, view);
    this.notify();
    return () => {
      this.passageViews.delete(view.id);
      this.notify();
    };
  }

  get(id) {
    const analysis = this.analyses.get(id);
    if (!analysis) throw new Error(`Unknown analysis: ${id}`);
    return analysis;
  }

  list(lib, scope = null) {
    return [...this.analyses.values()].filter(a => !a.appliesTo || a.appliesTo(lib, scope));
  }

  async run(id, { lib, nodes, scope = null, options = {}, filters = [] }) {
    const analysis = this.get(id);
    const defaults = Object.fromEntries((analysis.options || []).map(o => [o.name, o.default]));
    const selected = filters.length ? nodes.filter(n => filters.every(f => f(n, lib))) : nodes;
    return analysis.run({ lib, nodes: selected, scope, options: { ...defaults, ...options }, filters });
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    for (const fn of this.listeners) fn();
  }
}

export const analyses = new AnalysisRegistry();
