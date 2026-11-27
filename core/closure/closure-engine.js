'use strict';

const crypto = require('crypto');
const { assertValid } = require('../validate');

/**
 * Closure Engine — settlement records for proceedings.
 *
 * Closure is always inspectable: it captures what was decided, what
 * remains uncertain, and when to reopen — rather than a proceeding
 * silently flipping to "settled" with no record of why.
 */
class ClosureEngine {
  /**
   * @param {import('../../storage/file-store')} store
   */
  constructor(store) {
    this.store = store;
  }

  /**
   * Create a closure record for a proceeding.
   * @param {{ proceeding_id: string, closure_type: string, closed_by: string, final_synthesis_id: string, rationale: string, residual_uncertainties?: string[], preserved_dissent?: object[], reopening_conditions?: string[] }} data
   */
  close(data) {
    if (!data.proceeding_id) throw new Error('Missing required field: proceeding_id');
    if (!data.closure_type) throw new Error('Missing required field: closure_type');
    if (!data.closed_by) throw new Error('Missing required field: closed_by');
    if (!data.final_synthesis_id) throw new Error('Missing required field: final_synthesis_id');
    if (!data.rationale) throw new Error('Missing required field: rationale');

    const record = {
      id: 'close_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex'),
      proceeding_id: data.proceeding_id,
      closure_type: data.closure_type,
      closed_at: new Date().toISOString(),
      closed_by: data.closed_by,
      final_synthesis_id: data.final_synthesis_id,
      residual_uncertainties: data.residual_uncertainties || [],
      preserved_dissent: data.preserved_dissent || [],
      reopening_conditions: data.reopening_conditions || [],
      rationale: data.rationale,
    };

    assertValid('closure_record', record);
    return this.store.saveClosureRecord(record);
  }

  /**
   * Get the closure record for a proceeding, or null if it hasn't been closed.
   */
  get(proceedingId) {
    return this.store.getClosureRecord(proceedingId);
  }
}

module.exports = { ClosureEngine };
