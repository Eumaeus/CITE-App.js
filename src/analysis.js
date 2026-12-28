// SPDX-License-Identifier: GPL-3.0-only
import { markSpeeches, speakerFilters } from './speakers.js';
import { groupTokens, omitTokenizedCopies } from './tokenization.js';

/**
 * Registry for text analyses.
 *
 * An analysis is:
 * {
 *   id: unique string,
 *   label: displayed name,
 *   options: [{ name, label, type: 'text'|'number'|'checkbox'|'select', default, choices }],
 *   appliesTo?: (lib, scope) => boolean,
 *   includeParatext?: true to receive speaker labels and stage directions,
 *   run: ({ lib, nodes, units, scope, options, filters, speakers }) => result | Promise<result>
 * }
 *
 * A result has one of these forms:
 *   { kind: 'passages', items: [{ urn, context, tokens?: [urn] }] }
 *   { kind: 'groups', items: [{ label, count, urns: [urn] }] }
 *   { kind: 'table', columns: [string], rows: [[value]], rowUrns?: [urn] }
 *
 * Filters are predicates (node, lib) => boolean. They are applied before an
 * analysis runs, giving every analysis the same subset of passages. In dramatic
 * texts, speaker labels and stage directions are also removed, and `speakers`
 * limits the passages to those spoken by the listed speakers.
 *
 * `nodes` are the remaining passages as stored. In `units`, the tokens of a
 * tokenized edition are joined into the lines or sections that contain them, and
 * passages of drama have a `speaker` and a `segment`. Analyses of words should use
 * `units`, stay within one unit, and cross units only within a segment.
 *
 * Where the passages include both an edition and its tokenization, the
 * tokenized copy is left out so that nothing is counted twice.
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

  /**
   * The passages an analysis receives after the common filters are applied, with
   * the `copies` and `variants` described in `omitTokenizedCopies`.
   */
  select({ lib, nodes, filters = [], speakers = [], includeParatext = false }) {
    const all = [...speakerFilters(lib, { speakers, includeParatext }), ...filters];
    const filtered = all.length ? nodes.filter(n => all.every(f => f(n, lib))) : nodes;
    const { nodes: selected, copies, variants } = omitTokenizedCopies(lib, filtered);
    return { nodes: selected, units: markSpeeches(lib, groupTokens(lib, selected)), copies, variants };
  }

  async run(id, { lib, nodes, scope = null, options = {}, filters = [], speakers = [], onSelect }) {
    const analysis = this.get(id);
    const defaults = Object.fromEntries((analysis.options || []).map(o => [o.name, o.default]));
    const selected = this.select({
      lib, nodes, filters, speakers, includeParatext: analysis.includeParatext
    });
    onSelect?.(selected);
    return analysis.run({
      lib, nodes: selected.nodes, units: selected.units, scope, options: { ...defaults, ...options }, filters, speakers
    });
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
