'use strict';

const crypto = require('crypto');
const { assertValid } = require('../validate');

/**
 * Governance Rules — constitutional logic that constrains valid institutional actions.
 *
 * All check* methods are default-permissive: if no matching rule (or, for
 * agent rights, no declared role) exists, the action is allowed. Adding a
 * hard_block rule (or declaring an agent role, or posting a stewardship
 * action) is what turns a category from decorative into enforced.
 *
 * Every denial is persisted via _recordDenial() — see
 * storage governance-denials.jsonl / GovernanceEngine.listDenials() —
 * so "what was blocked, for whom, and why" is answerable after the fact,
 * not just in the moment the check ran.
 */

class GovernanceRules {
  constructor(store) {
    this.store = store;
  }

  addRule(data) {
    if (!data.name) throw new Error('Missing required field: name');
    if (!data.category) throw new Error('Missing required field: category');
    if (!data.description) throw new Error('Missing required field: description');
    if (!data.enforcement) throw new Error('Missing required field: enforcement');

    const rule = {
      id: data.id || 'rule_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex'),
      name: data.name,
      category: data.category,
      description: data.description,
      applies_to: data.applies_to || [],
      enforcement: data.enforcement,
      version: data.version || 1,
      created_at: new Date().toISOString(),
      amended_at: null,
    };

    assertValid('governance_rule', rule);
    return this.store.saveRule(rule);
  }

  listRules() {
    return this.store.getRules();
  }

  rulesFor(interventionType) {
    return this.store.getRules().filter(r =>
      r.applies_to.length === 0 || r.applies_to.includes(interventionType)
    );
  }

  /**
   * Persist a denial for audit/investigation (Operate stage: "can we identify
   * and investigate unauthorized actions?"). Never allowed to throw — a
   * logging failure must not change a governance decision.
   */
  _recordDenial(kind, context, violations) {
    try {
      this.store.appendGovernanceDenial({
        id: 'deny_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex'),
        kind,
        agent_id: context.agent_id || null,
        proceeding_id: context.proceeding_id || null,
        violations,
        denied_at: new Date().toISOString(),
      });
    } catch {
      // swallow — audit logging is best-effort
    }
  }

  /** Active (non-expired) stewardship actions of a given type on a proceeding. */
  _activeStewardshipActions(proceedingId, actionType) {
    const now = new Date();
    return this.store.readGovernanceActions().filter(a =>
      a.proceeding_id === proceedingId &&
      a.action === actionType &&
      !a.expired &&
      new Date(a.expires_at) > now
    );
  }

  checkIntervention(intervention) {
    const rules = this.rulesFor(intervention.type);
    const violations = [];

    for (const rule of rules) {
      if (rule.enforcement.mode === 'hard_block') {
        if (rule.category === 'intervention_validity') {
          const g = intervention.grounds;
          const hasGrounds = g && (
            (g.signal_ids && g.signal_ids.length > 0) ||
            (g.precedent_ids && g.precedent_ids.length > 0) ||
            (g.evidence_refs && g.evidence_refs.length > 0)
          );
          if (!hasGrounds && rule.applies_to.includes(intervention.type)) {
            violations.push({ rule_id: rule.id, message: rule.enforcement.message });
          }
        }
      }
    }

    if (violations.length > 0) {
      this._recordDenial('intervention_validity', intervention, violations);
      return { allowed: false, violations };
    }
    return { allowed: true };
  }

  /**
   * Check a precedent link against governance rules before it is written to
   * institutional memory. Mirrors checkIntervention(): rule-driven and
   * default-permissive — a hard_block rule in category "memory_validity"
   * (optionally scoped via applies_to: [relation, ...]) can require the
   * link to carry provenance (created_by) before it is accepted.
   */
  checkMemoryLink(link) {
    const rules = this.store.getRules().filter(r =>
      r.category === 'memory_validity' &&
      (r.applies_to.length === 0 || r.applies_to.includes(link.relation))
    );
    const violations = [];

    for (const rule of rules) {
      if (rule.enforcement.mode === 'hard_block') {
        if (!link.created_by) {
          violations.push({ rule_id: rule.id, message: rule.enforcement.message });
        }
      }
    }

    if (violations.length > 0) {
      this._recordDenial('memory_validity', link, violations);
      return { allowed: false, violations };
    }
    return { allowed: true };
  }

  /**
   * Check an intervention against the submitting agent's declared role
   * rights (see core/agents/agent-role.schema.json). Default-permissive:
   * an agent with no registered role is unrestricted. An agent WITH a
   * registered role may only submit intervention types listed in its
   * intervention_rights — this is the real, enforced boundary behind
   * an agent's declared role, not just a prompting convention.
   */
  checkAgentRights(intervention) {
    if (!intervention.agent_id) return { allowed: true };

    let role;
    try {
      role = this.store.getAgentRole(intervention.agent_id);
    } catch {
      return { allowed: true }; // no declared role — unrestricted
    }

    if (role.intervention_rights.includes(intervention.type)) {
      return { allowed: true };
    }

    const violations = [{
      rule_id: `agent_role:${role.id}`,
      message: `Agent "${role.id}" (role: ${role.kind}) is not permitted to submit "${intervention.type}" interventions. Permitted: ${role.intervention_rights.join(', ') || '(none)'}`,
    }];
    this._recordDenial('agent_rights', intervention, violations);
    return { allowed: false, violations };
  }

  /**
   * Check an intervention against rate_discipline rules — bounds how many
   * interventions a single agent may submit to a proceeding within a
   * rolling time window. Default-permissive: only enforced once a
   * hard_block rate_discipline rule declares max_count/window_minutes.
   */
  checkRateDiscipline(intervention) {
    if (!intervention.agent_id || !intervention.proceeding_id) return { allowed: true };

    const rules = this.store.getRules().filter(r =>
      r.category === 'rate_discipline' &&
      r.enforcement.mode === 'hard_block' &&
      r.enforcement.max_count &&
      r.enforcement.window_minutes &&
      (r.applies_to.length === 0 || r.applies_to.includes(intervention.type))
    );
    if (rules.length === 0) return { allowed: true };

    const violations = [];
    for (const rule of rules) {
      const windowStart = new Date(Date.now() - rule.enforcement.window_minutes * 60000);
      const recent = this.store.readInterventions({
        proceeding_id: intervention.proceeding_id,
        agent_id: intervention.agent_id,
      }).filter(i => new Date(i.created_at) >= windowStart);

      if (recent.length >= rule.enforcement.max_count) {
        violations.push({
          rule_id: rule.id,
          message: `${rule.enforcement.message} (agent "${intervention.agent_id}" has submitted ${recent.length} interventions to this proceeding in the last ${rule.enforcement.window_minutes}m; limit is ${rule.enforcement.max_count})`,
        });
      }
    }

    if (violations.length > 0) {
      this._recordDenial('rate_discipline', intervention, violations);
      return { allowed: false, violations };
    }
    return { allowed: true };
  }

  /**
   * Check that an intervention's grounds resolve to real, registered sources —
   * default-permissive, only enforced once a hard_block `grounds_validity`
   * rule exists (see AGENTS.md change #3: "grounds point at real sources").
   * Citing something is not the same as citing something real: this
   * validates signal_ids against ingested signals, precedent_ids against
   * stored precedent links, and evidence_refs against registerSource().
   */
  checkGroundsResolve(intervention) {
    const rules = this.store.getRules().filter(r =>
      r.category === 'grounds_validity' && r.enforcement.mode === 'hard_block'
    );
    if (rules.length === 0) return { allowed: true };

    const g = intervention.grounds;
    if (!g) return { allowed: true }; // nothing cited, nothing to resolve

    const unresolved = [];

    if (g.signal_ids?.length) {
      const existing = new Set(this.store.readSignals().map(s => s.id));
      const bad = g.signal_ids.filter(id => !existing.has(id));
      if (bad.length > 0) unresolved.push(`signal_ids: ${bad.join(', ')}`);
    }
    if (g.precedent_ids?.length) {
      const existing = new Set(this.store.getAllPrecedentLinks().map(l => l.id));
      const bad = g.precedent_ids.filter(id => !existing.has(id));
      if (bad.length > 0) unresolved.push(`precedent_ids: ${bad.join(', ')}`);
    }
    if (g.evidence_refs?.length) {
      const existing = new Set(this.store.getSources().map(s => s.id));
      const bad = g.evidence_refs.filter(ref => !existing.has(ref));
      if (bad.length > 0) unresolved.push(`evidence_refs: ${bad.join(', ')}`);
    }

    if (unresolved.length === 0) return { allowed: true };

    const violations = rules.map(rule => ({
      rule_id: rule.id,
      message: `${rule.enforcement.message} (unresolved ${unresolved.join('; ')})`,
    }));
    this._recordDenial('grounds_validity', intervention, violations);
    return { allowed: false, violations };
  }

  /**
   * Check an obligation against obligation_policy rules. Default-permissive;
   * a hard_block rule requires every obligation to carry an explicit
   * ttl_hours — bounded autonomy: no open-ended investigative work.
   */
  checkObligation(obligation) {
    const rules = this.store.getRules().filter(r => r.category === 'obligation_policy');
    const violations = [];

    for (const rule of rules) {
      if (rule.enforcement.mode === 'hard_block') {
        if (obligation.ttl_hours === undefined || obligation.ttl_hours === null) {
          violations.push({ rule_id: rule.id, message: rule.enforcement.message });
        }
      }
    }

    if (violations.length > 0) {
      this._recordDenial('obligation_policy', obligation, violations);
      return { allowed: false, violations };
    }
    return { allowed: true };
  }

  /**
   * Check a proposed attention change against attention_policy rules and
   * active stewardship actions. Default-permissive; once a hard_block
   * attention_policy rule exists, an active "cool" stewardship action on
   * the proceeding blocks increasing priority/urgency for its duration —
   * this is what makes postAction({action:'cool'}) a real control rather
   * than a logged note.
   */
  checkAttentionChange(proceedingId, attention, currentAttention = {}) {
    const rules = this.store.getRules().filter(r =>
      r.category === 'attention_policy' && r.enforcement.mode === 'hard_block'
    );
    if (rules.length === 0) return { allowed: true };

    const cooling = this._activeStewardshipActions(proceedingId, 'cool');
    if (cooling.length === 0) return { allowed: true };

    const increasing = ['priority', 'urgency'].some(field =>
      attention[field] !== undefined && attention[field] > (currentAttention[field] ?? 0)
    );
    if (!increasing) return { allowed: true };

    const violations = rules.map(rule => ({
      rule_id: rule.id,
      message: `${rule.enforcement.message} (proceeding "${proceedingId}" has an active "cool" stewardship action: ${cooling[0].reason})`,
    }));
    this._recordDenial('attention_policy', { proceeding_id: proceedingId }, violations);
    return { allowed: false, violations };
  }

  /**
   * Check whether a proceeding may be settled. Default-permissive; once a
   * hard_block settlement_policy rule exists, settlement is blocked while
   * open obligations remain on the proceeding.
   */
  checkSettlement(proceedingId) {
    const rules = this.store.getRules().filter(r =>
      r.category === 'settlement_policy' && r.enforcement.mode === 'hard_block'
    );
    if (rules.length === 0) return { allowed: true };

    const openObligations = this.store.getObligations().filter(
      o => o.proceeding_id === proceedingId && o.status === 'open'
    );
    if (openObligations.length === 0) return { allowed: true };

    const violations = rules.map(rule => ({
      rule_id: rule.id,
      message: `${rule.enforcement.message} (${openObligations.length} open obligation(s) remain on proceeding "${proceedingId}")`,
    }));
    this._recordDenial('settlement_policy', { proceeding_id: proceedingId }, violations);
    return { allowed: false, violations };
  }

  /**
   * Check a synthesis update against dissent_protection: a minority view
   * preserved in the previous synthesis may not be silently dropped.
   * Triggered by EITHER a hard_block dissent_protection rule OR an active
   * "preserve_dissent" stewardship action on the proceeding — whichever
   * exists, the check applies. Pass override_dissent_removal: true in the
   * update data to make the removal an explicit, auditable decision
   * instead of a silent one.
   */
  checkSynthesisDissent(proceedingId, data, previousSynthesis) {
    if (!previousSynthesis) return { allowed: true };
    if (data.override_dissent_removal) return { allowed: true };

    const ruleActive = this.store.getRules().some(r =>
      r.category === 'dissent_protection' && r.enforcement.mode === 'hard_block'
    );
    const stewarded = this._activeStewardshipActions(proceedingId, 'preserve_dissent');
    if (!ruleActive && stewarded.length === 0) return { allowed: true };

    const priorCount = (previousSynthesis.preserved_dissent || []).length;
    const newCount = (data.preserved_dissent || []).length;
    if (priorCount === 0 || newCount >= priorCount) return { allowed: true };

    const violations = [{
      rule_id: stewarded.length > 0 ? `stewardship:${stewarded[0].id}` : 'dissent_protection',
      message: `Synthesis update would drop ${priorCount - newCount} preserved dissent position(s) from the previous synthesis without override_dissent_removal: true.`,
    }];
    this._recordDenial('dissent_protection', { proceeding_id: proceedingId }, violations);
    return { allowed: false, violations };
  }
}

module.exports = { GovernanceRules };
