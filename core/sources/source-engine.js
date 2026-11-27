'use strict';

const crypto = require('crypto');
const { assertValid } = require('../validate');

/**
 * Source Engine — manages registered reference sources.
 *
 * A source is a document, fact sheet, or dataset that grounds can cite via
 * `grounds.evidence_refs`. Registering a source turns an evidence_ref from
 * free text ("facts:Experiment 8") into a resolvable reference — see
 * GovernanceRules.checkGroundsResolve(), which validates evidence_refs
 * against this registry once a `grounds_validity` hard_block rule is active.
 */
class SourceEngine {
  /**
   * @param {import('../../storage/file-store')} store
   */
  constructor(store) {
    this.store = store;
  }

  /**
   * Register a source.
   * @param {{ id?: string, title: string, text?: string, registered_by?: string }} data
   */
  register(data) {
    if (!data.title) throw new Error('Missing required field: title');

    const source = {
      id: data.id || 'src_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex'),
      title: data.title,
      text: data.text || null,
      registered_at: new Date().toISOString(),
      registered_by: data.registered_by || null,
    };

    assertValid('source', source);
    return this.store.saveSource(source);
  }

  /**
   * Get a registered source, or null if none exists with this id.
   */
  get(id) {
    return this.store.getSource(id);
  }

  /**
   * List all registered sources.
   */
  list() {
    return this.store.getSources();
  }
}

module.exports = { SourceEngine };
