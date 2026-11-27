'use strict';

/**
 * AI Discourse Infrastructure — Public Framework Surface
 *
 * This is the ONLY entry point developers should use.
 *
 * The public API is intentionally small and opinionated:
 *   createStore(dataDir)
 *   createInstitution({ store })
 *   institution.registerAgent(agent)
 *   institution.openProceeding(opts)
 *   institution.submitIntervention(opts)
 *   institution.getSynthesis(proceedingId)
 *   institution.runCycle()
 *
 * Everything else is internal implementation detail.
 */

const { createStore } = require('./storage');
const { createInstitution: _createEngines } = require('./core');
const { AgentRuntime } = require('./runtime/agent-runtime');
const { InstitutionContext } = require('./runtime/institution-context');
const { CycleRunner, createCycleConfig } = require('./runtime/cycle-runner');
const { StateManager } = require('./runtime/state');

/**
 * Normalize text for near-duplicate comparison: lowercase, collapse
 * whitespace, trim.
 */
function _normalizeText(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Jaccard similarity on word sets — cheap, deterministic, no dependency.
 * Used to catch a repaired intervention that is actually a copy of a
 * DIFFERENT intervention already on record, not a fix of its own content.
 * See CHANGELOG "Repair re-runs the agent's whole turn" / issue #3 change 3.
 */
function _isNearDuplicateContent(a, b, threshold = 0.85) {
  const na = _normalizeText(a);
  const nb = _normalizeText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const wa = new Set(na.split(' '));
  const wb = new Set(nb.split(' '));
  const intersectionSize = [...wa].filter(w => wb.has(w)).length;
  const unionSize = new Set([...wa, ...wb]).size;
  const similarity = unionSize === 0 ? 0 : intersectionSize / unionSize;
  return similarity >= threshold;
}

/**
 * Create a discourse institution.
 *
 * @param {{ store: object, maxParallelAgents?: number }} opts
 * @returns {Institution}
 */
function createInstitution(opts) {
  // Support both createInstitution({ store }) and legacy createInstitution(store, opts)
  if (opts && typeof opts.getProceedings !== 'function' && opts.store) {
    return new Institution(opts);
  }
  // Legacy two-arg form: createInstitution(store, opts)
  const store = opts;
  const extraOpts = arguments[1] || {};
  return new Institution({ store, ...extraOpts });
}

class Institution {
  constructor(opts) {
    if (!opts.store) throw new Error('createInstitution requires { store }');
    this._store = opts.store;
    this._engines = _createEngines(opts.store);
    this._agents = new Map();
    this._maxParallel = opts.maxParallelAgents || 3;
    this._maxCycles = opts.maxCycles !== undefined ? opts.maxCycles : null;
    // Give a rejected intervention one repair attempt by re-calling the
    // submitting agent's evaluate() with the validation/governance error —
    // see AGENTS.md change #6. Costs one extra agent call per rejection
    // (a real LLM call for LLM-backed agents); opt out with
    // createInstitution({ repairRejected: false }) to keep the old
    // reject-and-drop behaviour.
    this._repairRejected = opts.repairRejected !== false;
    this._stateManager = new StateManager(opts.store);
  }

  // ─── Core Operations (Public API) ───

  /**
   * Throw a governance-violation error if a check failed. Centralizes the
   * "check -> throw with joined messages" pattern used across every
   * enforcement point below.
   */
  _enforce(check) {
    if (!check.allowed) {
      const msgs = check.violations.map(v => v.message).join('; ');
      throw new Error(`Governance violation: ${msgs}`);
    }
  }

  /**
   * One repair attempt for an intervention submitIntervention() rejected
   * this cycle. Prefers the agent's dedicated `repair()` method — a
   * narrow request carrying only the rejected intervention, the error,
   * and the IDs it may target — over re-running its full `evaluate()`
   * with the whole observation context. Re-running the full turn let a
   * repair drift into copying a DIFFERENT agent's intervention instead of
   * fixing its own; see CHANGELOG "Repair re-runs the agent's whole turn"
   * / issue #3 change 3. A repair is also rejected outright if it changes
   * the intervention's type, or if its content mostly duplicates an
   * intervention already on record for the proceeding.
   *
   * @returns {{ ok: true }|{ ok: false, error: string }}
   */
  async _tryRepair(agent, agentId, context, rejectedIntervention, originalError) {
    try {
      const validTargetIds = this._engines.interventions
        .forProceeding(rejectedIntervention.proceeding_id)
        .map(i => i.id);

      let repairResponse;
      if (typeof agent.repair === 'function') {
        repairResponse = await agent.repair({
          rejected_intervention: rejectedIntervention,
          error: originalError.message,
          valid_target_ids: validTargetIds,
        });
      } else {
        // Fallback for agents with no dedicated repair(): a minimal
        // evaluate() context — only the one relevant proceeding and the
        // repair payload, not the full set of proceedings/signals/recent
        // interventions the agent would otherwise be re-shown.
        const proceeding = (context.proceedings || []).find(p => p.id === rejectedIntervention.proceeding_id);
        repairResponse = await agent.evaluate({
          proceedings: proceeding ? [proceeding] : [],
          repair: {
            rejected_intervention: rejectedIntervention,
            error: originalError.message,
            valid_target_ids: validTargetIds,
          },
        });
      }

      const candidate = (repairResponse?.interventions || [])[0];
      if (!candidate) return { ok: false, error: originalError.message };

      if (candidate.type !== rejectedIntervention.type) {
        return {
          ok: false,
          error: `repair changed intervention type from "${rejectedIntervention.type}" to "${candidate.type}" — rejected`,
        };
      }

      const existing = this._engines.interventions.forProceeding(rejectedIntervention.proceeding_id);
      const duplicate = existing.find(i => _isNearDuplicateContent(candidate.content, i.content));
      if (duplicate) {
        return {
          ok: false,
          error: `repair content mostly duplicates existing intervention "${duplicate.id}" (by "${duplicate.agent_id}") — rejected`,
        };
      }

      this.submitIntervention({ ...candidate, agent_id: agentId });
      return { ok: true };
    } catch (e2) {
      return { ok: false, error: `repair failed: ${e2.message}` };
    }
  }

  /**
   * Open a new proceeding.
   * @param {{ title: string, framing?: object, signal_ids?: string[], force?: boolean }} opts
   */
  openProceeding(opts) {
    return this._engines.proceedings.open({
      ...opts,
      opened_by: opts.opened_by || 'system',
    });
  }

  /**
   * Get a proceeding by ID.
   */
  getProceeding(id) {
    return this._engines.proceedings.get(id);
  }

  /**
   * List proceedings.
   * @param {{ status?: string, exclude_status?: string|string[] }} [filters]
   */
  listProceedings(filters) {
    return this._engines.proceedings.list(filters);
  }

  /**
   * Submit a typed intervention to a proceeding.
   * @param {{ proceeding_id: string, type: string, agent_id: string, summary: string, content: string, targets?: string[], grounds?: object, confidence?: number }} opts
   */
  submitIntervention(opts) {
    this._enforce(this._engines.governance.checkIntervention(opts));
    this._enforce(this._engines.governance.checkAgentRights(opts));
    this._enforce(this._engines.governance.checkRateDiscipline(opts));
    this._enforce(this._engines.governance.checkGroundsResolve(opts));
    return this._engines.interventions.submit(opts);
  }

  /**
   * Create an obligation (unresolved investigative work).
   * @param {{ proceeding_id: string, assigned_agent_id: string, description: string, priority?: number, ttl_hours?: number }} opts
   */
  createObligation(opts) {
    this._enforce(this._engines.governance.checkObligation(opts));
    return this._engines.obligations.create(opts);
  }

  /**
   * Resolve an obligation.
   * @param {string} obligationId
   * @param {string} resolutionType - answered, declined, or deferred
   * @param {string} [interventionId] - intervention that resolved it
   */
  resolveObligation(obligationId, resolutionType, interventionId) {
    return this._engines.obligations.resolve(obligationId, resolutionType, interventionId);
  }

  /**
   * Get the latest synthesis for a proceeding.
   */
  getSynthesis(proceedingId) {
    return this._engines.synthesis.latest(proceedingId);
  }

  /**
   * Update the synthesis for a proceeding.
   * @param {{ proceeding_id: string, updated_by: string, primary_reading: string, supporting_points?: string[], uncertainties?: string[], preserved_dissent?: object[], override_dissent_removal?: boolean }} opts
   */
  updateSynthesis(opts) {
    const previous = this._engines.synthesis.latest(opts.proceeding_id);
    this._enforce(this._engines.governance.checkSynthesisDissent(opts.proceeding_id, opts, previous));
    return this._engines.synthesis.update(opts);
  }

  /**
   * Get the ranked agenda (proceedings by priority).
   */
  getAgenda() {
    return this._engines.agenda.getRankedProceedings();
  }

  /**
   * Ingest a signal into the institution.
   * @param {{ type: string, source: string, timestamp: string, title: string, summary: string, payload?: object, location?: object, tags?: string[], proceeding_id?: string }} signal
   *   `proceeding_id` is optional — scope the signal to one proceeding so
   *   only agents acting on it see it. Omit it for a signal every agent
   *   should see (see AgentRuntime.readInstitutionState()).
   */
  ingestSignal(signal) {
    return this._store.appendSignal({
      id: signal.id || 'sig_' + Date.now() + '_' + require('crypto').randomBytes(2).toString('hex'),
      ingested_at: new Date().toISOString(),
      ...signal,
    });
  }

  /**
   * Add a governance rule.
   */
  addRule(rule) {
    return this._engines.governance.addRule(rule);
  }

  /**
   * Post a stewardship action (elevate, cool, preserve_dissent, request_review)
   * on a proceeding. "cool" and "preserve_dissent" are enforced — see
   * governance.checkAttentionChange() / checkSynthesisDissent() — once the
   * corresponding attention_policy/dissent_protection rule is also active.
   * @param {{ agent_id: string, action: string, proceeding_id: string, reason: string, duration_hours?: number }} data
   */
  postStewardshipAction(data) {
    return this._engines.governance.postAction(data);
  }

  /**
   * Get currently active (non-expired) stewardship actions.
   */
  getActiveStewardshipActions() {
    return this._engines.governance.getActiveActions();
  }

  /**
   * Get discourse health analysis.
   */
  getHealth() {
    return this._engines.governance.analyzeHealth();
  }

  /**
   * List interventions for a proceeding.
   * @param {string} proceedingId
   * @param {{ agent_id?: string, type?: string, limit?: number }} [filters]
   */
  listInterventions(proceedingId, filters = {}) {
    return this._engines.interventions.list({
      proceeding_id: proceedingId,
      ...filters,
    });
  }

  /**
   * Update attention scores for a proceeding.
   *
   * @advanced This is a governance-level operation. Most applications
   * should let agents manage attention through interventions rather
   * than setting scores directly.
   *
   * @param {string} proceedingId
   * @param {{ priority?: number, urgency?: number, novelty?: number }} attention
   */
  updateAttention(proceedingId, attention) {
    const current = this._engines.proceedings.get(proceedingId).attention || {};
    this._enforce(this._engines.governance.checkAttentionChange(proceedingId, attention, current));
    return this._engines.proceedings.updateAttention(proceedingId, attention);
  }

  /**
   * Transition a proceeding to a new state directly.
   *
   * @advanced This bypasses the normal deliberative flow where state
   * changes emerge from interventions and synthesis. Use for
   * administrative corrections or testing. In production, prefer
   * letting the cycle runner and agents drive state transitions
   * through typed interventions (escalate, defer, propose_settlement).
   *
   * Transitioning to "settled" is gated by settlement_policy governance
   * rules (see closeProceeding() for the full draft/commit path that also
   * records a closure_record).
   *
   * @param {string} proceedingId
   * @param {string} newStatus - Must be a valid transition from current state
   */
  transitionProceeding(proceedingId, newStatus) {
    if (newStatus === 'settled') {
      this._enforce(this._engines.governance.checkSettlement(proceedingId));
    }
    return this._engines.proceedings.transition(proceedingId, newStatus);
  }

  /**
   * Close a proceeding: check settlement_policy, write a closure_record
   * (what was decided, what remains uncertain, when to reopen), then
   * transition the proceeding's status. This is the draft/commit path for
   * the most consequential state change a proceeding undergoes — prefer
   * this over a raw transitionProceeding(id, 'settled') call so the
   * decision is always inspectable, not just implied by a status flip.
   *
   * @param {string} proceedingId
   * @param {{ closure_type: string, closed_by: string, final_synthesis_id: string, rationale: string, residual_uncertainties?: string[], preserved_dissent?: object[], reopening_conditions?: string[], target_status?: string }} data
   */
  closeProceeding(proceedingId, data) {
    this._enforce(this._engines.governance.checkSettlement(proceedingId));
    const record = this._engines.closure.close({ ...data, proceeding_id: proceedingId });
    const proc = this._engines.proceedings.transition(proceedingId, data.target_status || 'settled');
    proc.closure_record_id = record.id;
    this._store.saveProceeding(proc);
    return { proceeding: proc, closure: record };
  }

  /**
   * Get the closure record for a proceeding, or null if it hasn't been closed.
   */
  getClosureRecord(proceedingId) {
    return this._engines.closure.get(proceedingId);
  }

  /**
   * List governance denials — the audit trail of blocked actions (which
   * agent, which proceeding, which rule, when). See the Operate stage
   * readiness question: "can we identify and investigate unauthorized
   * actions?"
   * @param {{ agent_id?: string, proceeding_id?: string, kind?: string }} [filters]
   */
  getGovernanceDenials(filters) {
    return this._engines.governance.listDenials(filters);
  }

  // ─── Agent Registration ───

  /**
   * Register an agent.
   *
   * Agents must implement:
   *   { id: string, evaluate: async (context) => { interventions: [], obligations: [] } }
   *
   * Optionally declare a role ("agent card") — capabilities, intervention
   * rights, reputation — which becomes an enforced boundary, not just a
   * prompting convention: see submitIntervention() / governance.checkAgentRights().
   *
   * @param {{ id: string, evaluate: Function, role?: { kind: string, capabilities?: string[], intervention_rights: string[], reputation?: object } }} agent
   */
  registerAgent(agent) {
    if (!agent.id) throw new Error('Agent must have an id');
    if (typeof agent.evaluate !== 'function') throw new Error('Agent must implement evaluate(context)');
    this._agents.set(agent.id, agent);
    if (agent.role) {
      this._engines.agentRoles.register({ id: agent.id, ...agent.role });
    }
  }

  /**
   * Get an agent's declared role ("agent card"), or null if none is registered.
   */
  getAgentRole(agentId) {
    return this._engines.agentRoles.get(agentId);
  }

  /**
   * List all declared agent roles.
   */
  listAgentRoles() {
    return this._engines.agentRoles.list();
  }

  /**
   * Update an agent's reputation metrics (see AgentRoleEngine.updateReputation).
   * @param {string} agentId
   * @param {{ reliability_score?: number, false_escalation_rate?: number, confirmed_contribution_rate?: number }} reputation
   */
  updateAgentReputation(agentId, reputation) {
    return this._engines.agentRoles.updateReputation(agentId, reputation);
  }

  /**
   * Register a reference source (document, fact sheet, dataset) that
   * grounds can cite via `grounds.evidence_refs`. Once registered, a
   * `grounds_validity` hard_block governance rule can require evidence_refs
   * to resolve to a registered source — see
   * GovernanceRules.checkGroundsResolve() (AGENTS.md change #3).
   * @param {{ id?: string, title: string, text?: string, registered_by?: string }} opts
   */
  registerSource(opts) {
    return this._engines.sources.register(opts);
  }

  /**
   * Get a registered source by id, or null if none exists.
   */
  getSource(id) {
    return this._engines.sources.get(id);
  }

  /**
   * List all registered sources.
   */
  listSources() {
    return this._engines.sources.list();
  }

  /**
   * Get registered agent IDs.
   */
  getAgentIds() {
    return [...this._agents.keys()];
  }

  // ─── Cycle Execution ───

  /**
   * Run one deliberation cycle.
   *
   * Executes all registered agents: each receives institution state,
   * returns interventions and obligations, which are applied.
   *
   * @param {{ dryRun?: boolean }} [opts]
   */
  async runCycle(opts = {}) {
    const agentIds = this.getAgentIds();
    if (agentIds.length === 0) {
      throw new Error('No agents registered. Call registerAgent() first.');
    }

    // Execution budget: a library-level stop condition, not just a
    // caller-supplied MAX_CYCLES convention in a wrapper script. Unbounded
    // by default (maxCycles: null) — opt in via createInstitution({ maxCycles }).
    if (this._maxCycles !== null) {
      const cyclesSoFar = this._store.getCycleSnapshots().length;
      if (cyclesSoFar >= this._maxCycles) {
        throw new Error(`Execution budget exceeded: maxCycles (${this._maxCycles}) reached.`);
      }
    }

    // Institutional chain precondition: proceedings must exist
    const activeProceedings = this.listProceedings({ exclude_status: ['archived', 'retired'] });
    if (activeProceedings.length === 0) {
      throw new Error('No active proceedings. Open a proceeding before running a cycle.');
    }

    const config = createCycleConfig({
      observation: [agentIds],
    });
    config.maxParallel = this._maxParallel;

    const runner = new CycleRunner(this._engines, this._store, config);

    const agentResults = {};
    let interventionCount = 0;
    let obligationCount = 0;
    let repairedCount = 0;
    const errors = [];

    const result = await runner.runCycle(async (agentId) => {
      const agent = this._agents.get(agentId);
      if (!agent) {
        agentResults[agentId] = 'unknown_agent';
        return 'unknown_agent';
      }

      // Build context for agent
      const ctx = new InstitutionContext(this._engines, this._store);
      const rt = new AgentRuntime(agentId, ctx);
      const context = rt.readInstitutionState();

      // Let agent evaluate — caught here (not left to propagate into
      // CycleRunner's Promise.allSettled) so a crash is reported as a
      // 'failed' outcome in result.agents/result.errors instead of
      // silently vanishing. See CHANGELOG "A crashed agent is reported as
      // unknown" / issue #3 change 2.
      let response;
      try {
        response = await agent.evaluate(context);
      } catch (e) {
        errors.push({ agent_id: agentId, error: e.message });
        rt.recordRun('failed');
        agentResults[agentId] = 'failed';
        return 'failed';
      }

      let agentHadError = false;

      // Apply interventions
      if (response.interventions) {
        for (const int of response.interventions) {
          try {
            this.submitIntervention({ ...int, agent_id: agentId });
            interventionCount++;
          } catch (e) {
            const repair = this._repairRejected
              ? await this._tryRepair(agent, agentId, context, int, e)
              : null;
            if (repair && repair.ok) {
              interventionCount++;
              repairedCount++;
            } else {
              errors.push({ agent_id: agentId, error: repair ? repair.error : e.message });
              agentHadError = true;
            }
          }
        }
      }

      // Apply obligations
      if (response.obligations) {
        for (const obl of response.obligations) {
          try {
            this.createObligation({ ...obl });
            obligationCount++;
          } catch (e) {
            errors.push({ agent_id: agentId, error: e.message });
            agentHadError = true;
          }
        }
      }

      // Record run — distinguish a clean run from one where part of the
      // agent's response was rejected and dropped, rather than reporting
      // every non-crashing run as 'acted' (see AGENTS.md "smaller fixes").
      const outcome = agentHadError ? 'acted_with_errors' : 'acted';
      rt.recordRun(outcome);
      agentResults[agentId] = outcome;
      return outcome;
    }, opts);

    // Return stable public summary with institutional chain status
    return {
      cycle_id: result.cycle_id,
      started_at: result.started_at,
      ended_at: result.ended_at,
      agents: agentResults,
      interventions_submitted: interventionCount,
      obligations_created: obligationCount,
      repaired: repairedCount,
      errors,
      chain: {
        proceedings: activeProceedings.length,
        interventions: interventionCount,
        synthesis_pending: true, // caller must call updateSynthesis() to complete the chain
      },
    };
  }
}

module.exports = { createStore, createInstitution, Institution };
