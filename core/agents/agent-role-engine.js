'use strict';

const { assertValid } = require('../validate');

/**
 * Agent Role Engine — manages declared agent roles ("agent cards"):
 * capabilities, intervention rights, and reputation.
 *
 * A role is optional. An agent with no registered role is unrestricted —
 * consistent with how GovernanceRules treats interventions and memory
 * links when no rule has been configured (default-permissive). Once a
 * role IS registered, its intervention_rights become a real, enforced
 * boundary (see GovernanceRules.checkAgentRights) rather than just a
 * convention written into the agent's prompt.
 */
class AgentRoleEngine {
  /**
   * @param {import('../../storage/file-store')} store
   */
  constructor(store) {
    this.store = store;
  }

  /**
   * Register (or replace) an agent's role.
   * @param {{ id: string, kind: string, capabilities?: string[], intervention_rights: string[], reputation?: object }} data
   */
  register(data) {
    if (!data.id) throw new Error('Missing required field: id');
    if (!data.kind) throw new Error('Missing required field: kind');
    if (!data.intervention_rights) throw new Error('Missing required field: intervention_rights');

    const role = {
      id: data.id,
      kind: data.kind,
      capabilities: data.capabilities || [],
      intervention_rights: data.intervention_rights,
      reputation: data.reputation || null,
    };

    assertValid('agent_role', role);
    return this.store.saveAgentRole(role);
  }

  /**
   * Get a registered role, or null if the agent has none declared.
   */
  get(id) {
    try {
      return this.store.getAgentRole(id);
    } catch {
      return null;
    }
  }

  /**
   * Merge updated reputation metrics into an already-registered role.
   * Reputation is populated over time (e.g. by a steward or an evaluation
   * script reviewing discourse outcomes) — this framework does not
   * prescribe how reliability_score/false_escalation_rate/
   * confirmed_contribution_rate are computed, only how they're recorded.
   * @param {string} id
   * @param {{ reliability_score?: number, false_escalation_rate?: number, confirmed_contribution_rate?: number }} reputation
   */
  updateReputation(id, reputation) {
    const role = this.store.getAgentRole(id); // throws if no role registered
    const updated = { ...role, reputation: { ...(role.reputation || {}), ...reputation } };
    assertValid('agent_role', updated);
    return this.store.saveAgentRole(updated);
  }

  /**
   * List all registered roles.
   */
  list() {
    return this.store.getAgentRoles();
  }
}

module.exports = { AgentRoleEngine };
