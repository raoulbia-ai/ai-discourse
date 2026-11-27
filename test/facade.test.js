'use strict';

/**
 * Public Contract Tests — uses ONLY the public facade API.
 * No access to institution.engines, institution.store, or internal modules.
 *
 * If a test can't be written without internals, the public API is missing something.
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore, createInstitution } = require('../index');

let institution;

beforeEach(() => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-facade-'));
  const store = createStore(tmpDir);
  institution = createInstitution({ store });
});

describe('Public Contract', () => {

  describe('surface is sealed', () => {
    it('does not expose engines', () => {
      assert.equal(institution.engines, undefined);
    });

    it('does not expose store', () => {
      assert.equal(institution.store, undefined);
    });

    it('exposes minimal runtime contract', () => {
      // These 8 methods are the minimal contract — sufficient for any application
      const minimal = [
        'openProceeding', 'submitIntervention',
        'updateSynthesis', 'getSynthesis',
        'registerAgent', 'runCycle',
        'listInterventions', 'ingestSignal',
      ];
      for (const method of minimal) {
        assert.equal(typeof institution[method], 'function', `Missing minimal method: ${method}`);
      }
    });

    it('exposes extended public API', () => {
      // These are public and stable but not required for basic operation
      const extended = [
        'getProceeding', 'listProceedings', 'transitionProceeding',
        'createObligation', 'resolveObligation',
        'getAgentIds',
        'getAgenda', 'updateAttention',
        'addRule', 'getHealth',
        'getAgentRole', 'listAgentRoles',
        'postStewardshipAction', 'getActiveStewardshipActions',
        'closeProceeding', 'getClosureRecord', 'getGovernanceDenials',
        'updateAgentReputation',
      ];
      for (const method of extended) {
        assert.equal(typeof institution[method], 'function', `Missing extended method: ${method}`);
      }
    });
  });

  describe('createInstitution signature', () => {
    it('accepts { store } object form', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-sig-'));
      const store = createStore(tmpDir);
      const inst = createInstitution({ store });
      assert.equal(typeof inst.openProceeding, 'function');
    });

    it('accepts { store, maxParallelAgents } form', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-sig-'));
      const store = createStore(tmpDir);
      const inst = createInstitution({ store, maxParallelAgents: 2 });
      assert.equal(typeof inst.openProceeding, 'function');
    });

    it('supports legacy two-arg form', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-sig-'));
      const store = createStore(tmpDir);
      const inst = createInstitution(store);
      assert.equal(typeof inst.openProceeding, 'function');
    });
  });

  describe('openProceeding', () => {
    it('opens with minimal args', () => {
      const proc = institution.openProceeding({ title: 'Test Matter' });
      assert.ok(proc.id.startsWith('proc_'));
      assert.equal(proc.status, 'opened');
      assert.equal(proc.opened_by, 'system');
    });

    it('opens with framing', () => {
      const proc = institution.openProceeding({
        title: 'Framed Matter',
        framing: { primary_question: 'What happened?', posture: 'investigation' },
      });
      assert.equal(proc.framing.primary_question, 'What happened?');
    });

    it('rejects duplicate titles', () => {
      institution.openProceeding({ title: 'Unique Topic' });
      assert.throws(
        () => institution.openProceeding({ title: 'Unique Topic' }),
        /too similar/
      );
    });
  });

  describe('getProceeding + listProceedings', () => {
    it('retrieves by ID', () => {
      const proc = institution.openProceeding({ title: 'Retrieve Test' });
      const found = institution.getProceeding(proc.id);
      assert.equal(found.title, 'Retrieve Test');
    });

    it('lists with status filter', () => {
      institution.openProceeding({ title: 'Chile Earthquake' });
      const p2 = institution.openProceeding({ title: 'Sudan Conflict' });
      institution.transitionProceeding(p2.id, 'under_examination');

      assert.equal(institution.listProceedings({ status: 'opened' }).length, 1);
      assert.equal(institution.listProceedings({ status: 'under_examination' }).length, 1);
      assert.equal(institution.listProceedings().length, 2);
    });
  });

  describe('transitionProceeding', () => {
    it('transitions through valid states', () => {
      const proc = institution.openProceeding({ title: 'Transition Test' });
      const updated = institution.transitionProceeding(proc.id, 'under_examination');
      assert.equal(updated.status, 'under_examination');
    });

    it('rejects invalid transitions', () => {
      const proc = institution.openProceeding({ title: 'Bad Transition' });
      assert.throws(
        () => institution.transitionProceeding(proc.id, 'settled'),
        /Cannot transition/
      );
    });

    it('gates direct transition to settled behind settlement_policy', () => {
      institution.addRule({
        name: 'No Settlement With Open Work',
        category: 'settlement_policy',
        description: 'Must resolve obligations first.',
        enforcement: { mode: 'hard_block', message: 'Open obligations remain.' },
      });
      const proc = institution.openProceeding({ title: 'Settlement Gate Test' });
      institution.transitionProceeding(proc.id, 'under_examination');
      institution.transitionProceeding(proc.id, 'provisionally_synthesized');
      institution.transitionProceeding(proc.id, 'stable');
      institution.createObligation({ proceeding_id: proc.id, assigned_agent_id: 'a1', description: 'Check.' });

      assert.throws(
        () => institution.transitionProceeding(proc.id, 'settled'),
        /Governance violation/
      );
    });
  });

  describe('closeProceeding + getClosureRecord', () => {
    it('writes a closure record and transitions the proceeding', () => {
      const proc = institution.openProceeding({ title: 'Close Test' });
      institution.transitionProceeding(proc.id, 'under_examination');
      institution.transitionProceeding(proc.id, 'provisionally_synthesized');
      institution.transitionProceeding(proc.id, 'stable');
      const syn = institution.updateSynthesis({
        proceeding_id: proc.id, updated_by: 'chronicler', primary_reading: 'Final reading.',
      });

      const { proceeding, closure } = institution.closeProceeding(proc.id, {
        closure_type: 'full_settlement',
        closed_by: 'chronicler',
        final_synthesis_id: syn.id,
        rationale: 'Sufficiently examined.',
      });

      assert.equal(proceeding.status, 'settled');
      assert.equal(proceeding.closure_record_id, closure.id);
      assert.equal(institution.getClosureRecord(proc.id).id, closure.id);
    });

    it('is blocked by settlement_policy just like a direct transition', () => {
      institution.addRule({
        name: 'No Settlement With Open Work',
        category: 'settlement_policy',
        description: 'Must resolve obligations first.',
        enforcement: { mode: 'hard_block', message: 'Open obligations remain.' },
      });
      const proc = institution.openProceeding({ title: 'Close Gate Test' });
      institution.transitionProceeding(proc.id, 'under_examination');
      institution.transitionProceeding(proc.id, 'provisionally_synthesized');
      institution.transitionProceeding(proc.id, 'stable');
      institution.createObligation({ proceeding_id: proc.id, assigned_agent_id: 'a1', description: 'Check.' });

      assert.throws(
        () => institution.closeProceeding(proc.id, {
          closure_type: 'full_settlement', closed_by: 'chronicler',
          final_synthesis_id: 'syn_x', rationale: 'r',
        }),
        /Governance violation/
      );
    });

    it('returns null for a proceeding never closed', () => {
      const proc = institution.openProceeding({ title: 'Never Closed' });
      assert.equal(institution.getClosureRecord(proc.id), null);
    });
  });

  describe('getGovernanceDenials', () => {
    it('returns an audit trail of blocked actions', () => {
      institution.addRule({
        name: 'Block ungrounded escalation',
        category: 'intervention_validity',
        description: 'Escalation needs grounds.',
        applies_to: ['escalate'],
        enforcement: { mode: 'hard_block', message: 'Need grounds.' },
      });
      const proc = institution.openProceeding({ title: 'Denial Audit Test' });

      assert.throws(() => institution.submitIntervention({
        proceeding_id: proc.id, type: 'escalate', agent_id: 'agent-x', summary: 's', content: 'c',
      }));

      const denials = institution.getGovernanceDenials({ agent_id: 'agent-x' });
      assert.equal(denials.length, 1);
      assert.equal(denials[0].kind, 'intervention_validity');
      assert.equal(denials[0].proceeding_id, proc.id);
    });
  });

  describe('submitIntervention + listInterventions', () => {
    it('submits and lists', () => {
      const proc = institution.openProceeding({ title: 'Intervention Test' });
      institution.submitIntervention({
        proceeding_id: proc.id,
        type: 'introduce_evidence',
        agent_id: 'tester',
        summary: 'Test evidence',
        content: 'Details.',
        grounds: { evidence_refs: ['test_ref'] },
      });

      const list = institution.listInterventions(proc.id);
      assert.equal(list.length, 1);
      assert.equal(list[0].agent_id, 'tester');
      assert.equal(list[0].type, 'introduce_evidence');
    });

    it('filters by agent_id', () => {
      const proc = institution.openProceeding({ title: 'Filter Test' });
      institution.submitIntervention({
        proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a1',
        summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
      });
      institution.submitIntervention({
        proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a2',
        summary: 's', content: 'c', grounds: { evidence_refs: ['r2'] },
      });

      assert.equal(institution.listInterventions(proc.id, { agent_id: 'a1' }).length, 1);
    });

    it('enforces governance rules', () => {
      institution.addRule({
        name: 'Block ungrounded escalation',
        category: 'intervention_validity',
        description: 'Escalation needs grounds.',
        applies_to: ['escalate'],
        enforcement: { mode: 'hard_block', message: 'Need grounds.' },
      });

      const proc = institution.openProceeding({ title: 'Governance Test' });
      assert.throws(
        () => institution.submitIntervention({
          proceeding_id: proc.id, type: 'escalate', agent_id: 'a',
          summary: 's', content: 'c',
        }),
        /Governance violation|requires grounds/
      );
    });

    it('enforces rate_discipline rules', () => {
      institution.addRule({
        name: 'No Flooding',
        category: 'rate_discipline',
        description: 'One voice should not dominate discourse.',
        enforcement: { mode: 'hard_block', message: 'Rate limit exceeded.', max_count: 1, window_minutes: 60 },
      });
      const proc = institution.openProceeding({ title: 'Rate Discipline Facade Test' });

      institution.submitIntervention({
        proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'flooder',
        summary: 's1', content: 'c1', grounds: { evidence_refs: ['r1'] },
      });

      assert.throws(
        () => institution.submitIntervention({
          proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'flooder',
          summary: 's2', content: 'c2', grounds: { evidence_refs: ['r2'] },
        }),
        /Governance violation/
      );
    });
  });

  describe('getSynthesis + updateSynthesis', () => {
    it('returns null when no synthesis exists', () => {
      assert.equal(institution.getSynthesis('nonexistent'), null);
    });

    it('returns latest after update', () => {
      const proc = institution.openProceeding({ title: 'Synthesis Test' });
      institution.updateSynthesis({
        proceeding_id: proc.id,
        updated_by: 'chronicler',
        primary_reading: 'First reading.',
      });
      institution.updateSynthesis({
        proceeding_id: proc.id,
        updated_by: 'chronicler',
        primary_reading: 'Revised reading.',
      });
      const syn = institution.getSynthesis(proc.id);
      assert.equal(syn.version, 2);
      assert.equal(syn.primary_reading, 'Revised reading.');
    });

    it('enforces dissent_protection: preserved dissent cannot be silently dropped', () => {
      institution.addRule({
        name: 'Preserve Dissent',
        category: 'dissent_protection',
        description: 'Minority views must not be silently dropped.',
        enforcement: { mode: 'hard_block', message: 'Dissent would be dropped.' },
      });
      const proc = institution.openProceeding({ title: 'Dissent Facade Test' });
      institution.updateSynthesis({
        proceeding_id: proc.id, updated_by: 'chronicler', primary_reading: 'Initial.',
        preserved_dissent: [{ label: 'minority', summary: 'Alternative hypothesis.' }],
      });

      assert.throws(
        () => institution.updateSynthesis({
          proceeding_id: proc.id, updated_by: 'chronicler', primary_reading: 'Revised.',
          preserved_dissent: [],
        }),
        /Governance violation/
      );

      // Explicit override is allowed
      const overridden = institution.updateSynthesis({
        proceeding_id: proc.id, updated_by: 'chronicler', primary_reading: 'Revised.',
        preserved_dissent: [], override_dissent_removal: true,
      });
      assert.equal(overridden.preserved_dissent.length, 0);
    });
  });

  describe('ingestSignal', () => {
    it('ingests with auto-generated ID', () => {
      const sig = institution.ingestSignal({
        type: 'alert', source: 'test', timestamp: 'now',
        title: 'Test Signal', summary: 'Something happened.',
      });
      assert.ok(sig.id.startsWith('sig_'));
      assert.ok(sig.ingested_at);
    });
  });

  describe('createObligation + resolveObligation', () => {
    it('creates and resolves', () => {
      const proc = institution.openProceeding({ title: 'Obligation Test' });
      const obl = institution.createObligation({
        proceeding_id: proc.id,
        assigned_agent_id: 'analyst',
        description: 'Check data.',
      });
      assert.equal(obl.status, 'open');

      const resolved = institution.resolveObligation(obl.id, 'answered');
      assert.equal(resolved.status, 'answered');
    });

    it('enforces obligation_policy rules', () => {
      institution.addRule({
        name: 'Obligations Must Have a Bound',
        category: 'obligation_policy',
        description: 'No open-ended investigative work.',
        enforcement: { mode: 'hard_block', message: 'ttl_hours is required.' },
      });
      const proc = institution.openProceeding({ title: 'Bounded Obligation Test' });

      assert.throws(
        () => institution.createObligation({
          proceeding_id: proc.id, assigned_agent_id: 'analyst', description: 'Check.',
        }),
        /Governance violation/
      );

      const ok = institution.createObligation({
        proceeding_id: proc.id, assigned_agent_id: 'analyst', description: 'Check.', ttl_hours: 6,
      });
      assert.equal(ok.status, 'open');
    });
  });

  describe('updateAttention + getAgenda', () => {
    it('ranks proceedings by priority', () => {
      const p1 = institution.openProceeding({ title: 'Low Priority Issue' });
      const p2 = institution.openProceeding({ title: 'High Priority Crisis' });
      institution.updateAttention(p1.id, { priority: 0.2 });
      institution.updateAttention(p2.id, { priority: 0.9 });

      const agenda = institution.getAgenda();
      assert.equal(agenda[0].id, p2.id);
    });

    it('blocks a priority increase while an active cool action and attention_policy rule exist', () => {
      institution.addRule({
        name: 'Attention Changes Respect Stewardship',
        category: 'attention_policy',
        description: 'Cooling actions block priority increases.',
        enforcement: { mode: 'hard_block', message: 'Proceeding is cooling.' },
      });
      const proc = institution.openProceeding({ title: 'Cooling Facade Test' });
      institution.updateAttention(proc.id, { priority: 0.2 });

      institution.postStewardshipAction({
        agent_id: 'steward', action: 'cool', proceeding_id: proc.id, reason: 'Too hot.',
      });

      assert.throws(
        () => institution.updateAttention(proc.id, { priority: 0.9 }),
        /Governance violation/
      );
    });
  });

  describe('getHealth', () => {
    it('returns discourse health', () => {
      const health = institution.getHealth();
      assert.equal(typeof health.discourse_ratio, 'number');
      assert.ok(['healthy', 'weak', 'very_weak'].includes(health.discourse_health));
    });
  });

  describe('registerAgent + runCycle', () => {
    it('rejects agents without evaluate', () => {
      assert.throws(
        () => institution.registerAgent({ id: 'bad' }),
        /must implement evaluate/
      );
    });

    it('throws when no agents registered', async () => {
      await assert.rejects(
        () => institution.runCycle(),
        /No agents registered/
      );
    });

    it('runs cycle with registered agents', async () => {
      const proc = institution.openProceeding({ title: 'Cycle Test' });

      institution.registerAgent({
        id: 'test-agent',
        async evaluate(context) {
          return {
            interventions: [{
              proceeding_id: proc.id,
              type: 'introduce_evidence',
              summary: 'Agent found something',
              content: 'Evidence from automated analysis.',
              grounds: { evidence_refs: ['auto_scan_v1'] },
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();

      // Public summary — no internal phases/waves
      assert.equal(result.cycle_id, 1);
      assert.ok(result.started_at);
      assert.ok(result.ended_at);
      assert.equal(result.agents['test-agent'], 'acted');
      assert.equal(result.interventions_submitted, 1);
      assert.equal(result.obligations_created, 0);
      assert.deepEqual(result.errors, []);

      // Verify via public API
      const interventions = institution.listInterventions(proc.id);
      assert.equal(interventions.length, 1);
      assert.equal(interventions[0].agent_id, 'test-agent');
    });

    it('returns stable summary with multiple agents', async () => {
      const proc = institution.openProceeding({ title: 'Multi Agent' });
      const noop = { id: 'noop', evaluate: async () => ({ interventions: [], obligations: [] }) };
      const actor = {
        id: 'actor',
        evaluate: async () => ({
          interventions: [{
            proceeding_id: proc.id, type: 'introduce_evidence', summary: 's', content: 'c',
            grounds: { evidence_refs: ['r1'] },
          }],
          obligations: [{
            proceeding_id: proc.id, assigned_agent_id: 'noop', description: 'do something',
          }],
        }),
      };

      institution.registerAgent(noop);
      institution.registerAgent(actor);

      const result = await institution.runCycle();
      assert.equal(result.agents.noop, 'acted');
      assert.equal(result.agents.actor, 'acted');
      assert.equal(result.interventions_submitted, 1);
      assert.equal(result.obligations_created, 1);
    });

    it('getAgentIds returns registered agents', () => {
      institution.registerAgent({ id: 'a1', evaluate: async () => ({ interventions: [], obligations: [] }) });
      institution.registerAgent({ id: 'a2', evaluate: async () => ({ interventions: [], obligations: [] }) });
      assert.deepEqual(institution.getAgentIds(), ['a1', 'a2']);
    });

    // ─── issue #3 change 2: a crashed agent must not vanish silently ───

    it('reports a crashing agent as failed in result.agents and result.errors', async () => {
      institution.openProceeding({ title: 'Crash Test' });
      institution.registerAgent({
        id: 'crasher',
        async evaluate() {
          throw new Error('simulated LLM failure');
        },
      });

      const result = await institution.runCycle();
      assert.equal(result.agents.crasher, 'failed');
      assert.equal(result.errors.length, 1);
      assert.equal(result.errors[0].agent_id, 'crasher');
      assert.match(result.errors[0].error, /simulated LLM failure/);
    });

    // ─── Change #6: one repair attempt for a rejected intervention ───
    // ─── issue #3 change 3: repair is a narrow request, not a full re-run ───

    it('repairs via a dedicated repair() method, preferred over re-running evaluate()', async () => {
      const proc = institution.openProceeding({ title: 'Repair Test' });
      let evaluateCalls = 0;
      let repairCalls = 0;
      institution.registerAgent({
        id: 'flaky',
        async evaluate() {
          evaluateCalls++;
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'revision',
              summary: 'broken', content: 'missing targets', targets: [],
              grounds: { evidence_refs: ['r1'] },
            }],
            obligations: [],
          };
        },
        async repair({ rejected_intervention, error, valid_target_ids }) {
          repairCalls++;
          assert.ok(rejected_intervention);
          assert.match(error, /requires targets/);
          // No valid targets exist yet in this empty proceeding — switch
          // the rejected revision for a self-contained, ungrounded-target
          // type instead so the "same type" rule isn't the thing under test.
          return {
            interventions: [{
              proceeding_id: rejected_intervention.proceeding_id,
              type: rejected_intervention.type, // same type — required
              summary: 'fixed',
              content: 'corrected submission',
              targets: valid_target_ids, // empty, but that's fine: see below
              grounds: { evidence_refs: ['r1'] },
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();
      assert.equal(evaluateCalls, 1, 'evaluate() should run once; repair() handles the fix');
      assert.equal(repairCalls, 1);
      // The corrected revision still has no targets (valid_target_ids was
      // empty), so it is rejected again downstream — this test only
      // verifies repair() is called in preference to evaluate(), and that
      // it receives rejected_intervention/error/valid_target_ids.
      assert.equal(result.interventions_submitted, 0);
      assert.equal(result.errors.length, 1);
    });

    it('falls back to a minimal evaluate() context when the agent has no dedicated repair()', async () => {
      const proc = institution.openProceeding({ title: 'Repair Fallback Test' });
      let calls = 0;
      let repairContextSeen = null;
      institution.registerAgent({
        id: 'flaky2',
        async evaluate(context) {
          calls++;
          if (context.repair) {
            repairContextSeen = context;
            return {
              interventions: [{
                proceeding_id: proc.id, type: 'introduce_evidence',
                summary: 'fixed', content: 'corrected submission',
                grounds: { evidence_refs: ['r1'] },
              }],
              obligations: [],
            };
          }
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'introduce_evidence',
              summary: 'broken', content: 'c', grounds: {},
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();
      assert.equal(calls, 2);
      assert.equal(result.repaired, 1);
      // Minimal fallback context: the repair payload and only the one
      // relevant proceeding — not the full set of signals/recent
      // interventions an evaluate() call would normally see. See
      // CHANGELOG "Repair re-runs the agent's whole turn" / issue #3.
      assert.ok(repairContextSeen.repair);
      assert.equal(repairContextSeen.recent_interventions, undefined);
      assert.equal(repairContextSeen.signals, undefined);
      assert.deepEqual(repairContextSeen.proceedings.map(p => p.id), [proc.id]);
    });

    it('rejects a repair that changes the intervention type', async () => {
      const proc = institution.openProceeding({ title: 'Repair Type Mismatch Test' });
      institution.registerAgent({
        id: 'typeswitcher',
        async evaluate() {
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'interpret',
              summary: 'broken', content: 'c', grounds: {},
            }],
            obligations: [],
          };
        },
        async repair({ rejected_intervention }) {
          return {
            interventions: [{
              proceeding_id: rejected_intervention.proceeding_id,
              type: 'agreement', // different type than 'interpret'
              summary: 'switched', content: 'c2', targets: [],
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();
      assert.equal(result.interventions_submitted, 0);
      assert.equal(result.repaired, 0);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0].error, /changed intervention type/);
    });

    it('rejects a repair whose content mostly duplicates an existing intervention', async () => {
      const proc = institution.openProceeding({ title: 'Repair Duplicate Test' });
      const DUPLICATED_CONTENT = 'The pitot tubes iced over causing unreliable airspeed readings during cruise.';
      institution.submitIntervention({
        proceeding_id: proc.id, type: 'interpret', agent_id: 'other',
        summary: 'other claim', content: DUPLICATED_CONTENT,
        grounds: { evidence_refs: ['r0'] },
      });

      institution.registerAgent({
        id: 'copier',
        async evaluate() {
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'interpret',
              summary: 'broken', content: 'c', grounds: {},
            }],
            obligations: [],
          };
        },
        async repair({ rejected_intervention }) {
          return {
            interventions: [{
              proceeding_id: rejected_intervention.proceeding_id,
              type: 'interpret',
              summary: 'copy',
              content: DUPLICATED_CONTENT,
              grounds: { evidence_refs: ['r1'] },
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();
      assert.equal(result.interventions_submitted, 0);
      assert.equal(result.repaired, 0);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0].error, /mostly duplicates existing intervention/);
    });

    it('reports acted_with_errors when repair does not produce a valid replacement', async () => {
      const proc = institution.openProceeding({ title: 'Unrepairable Test' });
      institution.registerAgent({
        id: 'stuck',
        async evaluate() {
          // Always returns the same broken revision, repair or not
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'revision',
              summary: 'broken', content: 'missing targets', targets: [],
              grounds: { evidence_refs: ['r1'] },
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();
      assert.equal(result.interventions_submitted, 0);
      assert.equal(result.repaired, 0);
      assert.equal(result.errors.length, 1);
      assert.equal(result.agents.stuck, 'acted_with_errors');
    });

    it('does not attempt repair when repairRejected: false', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-norepair-'));
      const noRepairInstitution = createInstitution({ store: createStore(tmpDir), repairRejected: false });
      const proc = noRepairInstitution.openProceeding({ title: 'No Repair Test' });
      let calls = 0;
      noRepairInstitution.registerAgent({
        id: 'flaky',
        async evaluate() {
          calls++;
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'revision',
              summary: 'broken', content: 'missing targets', targets: [],
              grounds: { evidence_refs: ['r1'] },
            }],
            obligations: [],
          };
        },
      });

      const result = await noRepairInstitution.runCycle();
      assert.equal(calls, 1); // evaluate() called only once — no repair retry
      assert.equal(result.repaired, 0);
      assert.equal(result.errors.length, 1);
    });
  });

  describe('sources (grounds that resolve)', () => {
    it('registers and retrieves a source', () => {
      const src = institution.registerSource({ title: 'Experiment 8 Fact Sheet', text: 'Run time: 5-14h.' });
      assert.ok(src.id);
      assert.equal(institution.getSource(src.id).title, 'Experiment 8 Fact Sheet');
    });

    it('returns null for an unregistered source', () => {
      assert.equal(institution.getSource('nonexistent'), null);
    });

    it('listSources lists everything registered', () => {
      institution.registerSource({ id: 's1', title: 'A' });
      institution.registerSource({ id: 's2', title: 'B' });
      assert.equal(institution.listSources().length, 2);
    });

    it('submitIntervention rejects an unresolved evidence_ref once grounds_validity is hard_block', () => {
      const proc = institution.openProceeding({ title: 'Grounds Resolve Test' });
      institution.addRule({
        name: 'Grounds Must Resolve',
        category: 'grounds_validity',
        description: 'Cited sources must be registered.',
        enforcement: { mode: 'hard_block', message: 'Unresolved grounds.' },
      });

      assert.throws(
        () => institution.submitIntervention({
          proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a1',
          summary: 's', content: 'c', grounds: { evidence_refs: ['facts:Nonexistent'] },
        }),
        /Unresolved grounds/
      );

      institution.registerSource({ id: 'facts:exp8', title: 'Experiment 8' });
      const ok = institution.submitIntervention({
        proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a1',
        summary: 's', content: 'c', grounds: { evidence_refs: ['facts:exp8'] },
      });
      assert.equal(ok.type, 'introduce_evidence');
    });
  });

  describe('agent roles ("agent cards")', () => {
    it('registerAgent persists a role when provided', () => {
      institution.registerAgent({
        id: 'geographer',
        evaluate: async () => ({ interventions: [], obligations: [] }),
        role: {
          kind: 'analytic',
          capabilities: ['interpret_geospatial_events'],
          intervention_rights: ['interpret', 'introduce_evidence'],
        },
      });

      const role = institution.getAgentRole('geographer');
      assert.equal(role.kind, 'analytic');
      assert.deepEqual(role.intervention_rights, ['interpret', 'introduce_evidence']);
    });

    it('returns null for an agent registered without a role', () => {
      institution.registerAgent({ id: 'no-role', evaluate: async () => ({ interventions: [], obligations: [] }) });
      assert.equal(institution.getAgentRole('no-role'), null);
    });

    it('listAgentRoles lists all declared roles', () => {
      institution.registerAgent({
        id: 'a', evaluate: async () => ({ interventions: [], obligations: [] }),
        role: { kind: 'analytic', intervention_rights: ['interpret'] },
      });
      institution.registerAgent({
        id: 'b', evaluate: async () => ({ interventions: [], obligations: [] }),
        role: { kind: 'stewardship', intervention_rights: ['escalate'] },
      });
      assert.equal(institution.listAgentRoles().length, 2);
    });

    it('updateAgentReputation merges metrics onto a registered role', () => {
      institution.registerAgent({
        id: 'geographer', evaluate: async () => ({ interventions: [], obligations: [] }),
        role: { kind: 'analytic', intervention_rights: ['interpret'] },
      });
      institution.updateAgentReputation('geographer', { reliability_score: 0.9 });
      const role = institution.getAgentRole('geographer');
      assert.equal(role.reputation.reliability_score, 0.9);
    });

    it('submitIntervention enforces the agent\'s declared intervention rights', () => {
      institution.registerAgent({
        id: 'geographer',
        evaluate: async () => ({ interventions: [], obligations: [] }),
        role: { kind: 'analytic', intervention_rights: ['interpret'] },
      });
      const proc = institution.openProceeding({ title: 'Role Enforcement Test' });

      assert.throws(
        () => institution.submitIntervention({
          proceeding_id: proc.id, type: 'escalate', agent_id: 'geographer',
          summary: 's', content: 'c',
        }),
        /not permitted to submit "escalate"/
      );

      // The permitted type still works
      const ok = institution.submitIntervention({
        proceeding_id: proc.id, type: 'interpret', agent_id: 'geographer',
        summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
      });
      assert.equal(ok.type, 'interpret');
    });

    it('submitIntervention is unrestricted for agents with no declared role', () => {
      institution.registerAgent({ id: 'freeform', evaluate: async () => ({ interventions: [], obligations: [] }) });
      const proc = institution.openProceeding({ title: 'No Role Test' });

      const result = institution.submitIntervention({
        proceeding_id: proc.id, type: 'escalate', agent_id: 'freeform',
        summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
      });
      assert.equal(result.type, 'escalate');
    });

    it('runCycle records a role-violation as an error rather than crashing the cycle', async () => {
      const proc = institution.openProceeding({ title: 'Role Violation In Cycle' });
      institution.registerAgent({
        id: 'restricted',
        role: { kind: 'analytic', intervention_rights: ['interpret'] },
        async evaluate() {
          return {
            interventions: [{
              proceeding_id: proc.id, type: 'escalate', summary: 's', content: 'c',
            }],
            obligations: [],
          };
        },
      });

      const result = await institution.runCycle();
      assert.equal(result.interventions_submitted, 0);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0].error, /not permitted to submit "escalate"/);
    });
  });

  describe('institutional chain enforcement', () => {
    it('rejects runCycle with no active proceedings', async () => {
      institution.registerAgent({ id: 'a', evaluate: async () => ({ interventions: [], obligations: [] }) });
      await assert.rejects(
        () => institution.runCycle(),
        /No active proceedings/
      );
    });

    it('returns chain status indicating synthesis is pending', async () => {
      institution.openProceeding({ title: 'Chain Test' });
      institution.registerAgent({ id: 'a', evaluate: async () => ({ interventions: [], obligations: [] }) });
      const result = await institution.runCycle();
      assert.equal(result.chain.synthesis_pending, true);
      assert.ok(result.chain.proceedings > 0);
      assert.equal(typeof result.chain.interventions, 'number');
    });

    it('chain includes proceedings count', async () => {
      institution.openProceeding({ title: 'Chile Earthquake Impact' });
      institution.openProceeding({ title: 'Sudan Conflict Analysis' });
      institution.registerAgent({ id: 'a', evaluate: async () => ({ interventions: [], obligations: [] }) });
      const result = await institution.runCycle();
      assert.equal(result.chain.proceedings, 2);
    });
  });

  describe('execution budget (maxCycles)', () => {
    it('is unbounded by default', async () => {
      institution.openProceeding({ title: 'Unbounded Test' });
      institution.registerAgent({ id: 'a', evaluate: async () => ({ interventions: [], obligations: [] }) });
      await institution.runCycle();
      await institution.runCycle();
      await institution.runCycle();
      // No throw — three cycles ran with no maxCycles configured
    });

    it('throws once the configured budget is reached', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-budget-'));
      const store = createStore(tmpDir);
      const bounded = createInstitution({ store, maxCycles: 2 });
      bounded.openProceeding({ title: 'Bounded Test' });
      bounded.registerAgent({ id: 'a', evaluate: async () => ({ interventions: [], obligations: [] }) });

      await bounded.runCycle();
      await bounded.runCycle();
      await assert.rejects(
        () => bounded.runCycle(),
        /Execution budget exceeded: maxCycles \(2\) reached/
      );
    });
  });

  describe('scripted multi-cycle workflow (no LLM — fixed agent responses)', () => {
    it('produces a challenge followed by a revision across cycles', async () => {
      const proc = institution.openProceeding({ title: 'Workflow Test' });
      let claimantCycle = 0;

      // Claimant: cycle 1 introduces a claim; cycle 2 revises it after being challenged.
      institution.registerAgent({
        id: 'claimant',
        async evaluate() {
          claimantCycle++;
          if (claimantCycle === 1) {
            return {
              interventions: [{
                proceeding_id: proc.id,
                type: 'interpret',
                summary: 'Initial hypothesis',
                content: 'Root cause is X.',
                grounds: { evidence_refs: ['ref1'] },
              }],
              obligations: [],
            };
          }
          const [priorClaim] = institution.listInterventions(proc.id, { agent_id: 'claimant' });
          const [challenge] = institution.listInterventions(proc.id, { agent_id: 'skeptic' });
          return {
            interventions: [{
              proceeding_id: proc.id,
              type: 'revision',
              summary: 'Revised hypothesis',
              content: 'Root cause is actually Y, per the challenge.',
              targets: [challenge.id, priorClaim.id],
              grounds: { evidence_refs: ['ref2'] },
            }],
            obligations: [],
          };
        },
      });

      // Skeptic: challenges the claimant's first intervention, then stays quiet.
      institution.registerAgent({
        id: 'skeptic',
        async evaluate() {
          const existingChallenge = institution.listInterventions(proc.id, { agent_id: 'skeptic' });
          if (existingChallenge.length > 0) {
            return { interventions: [], obligations: [] };
          }
          const [claim] = institution.listInterventions(proc.id, { agent_id: 'claimant' });
          if (!claim) return { interventions: [], obligations: [] };
          return {
            interventions: [{
              proceeding_id: proc.id,
              type: 'challenge',
              summary: 'Disputes root cause',
              content: 'X does not explain the observed timing.',
              targets: [claim.id],
              grounds: { evidence_refs: ['ref3'] },
            }],
            obligations: [],
          };
        },
      });

      await institution.runCycle(); // cycle 1: claimant interprets
      await institution.runCycle(); // cycle 2: skeptic challenges
      await institution.runCycle(); // cycle 3: claimant revises

      const all = institution.listInterventions(proc.id);
      const types = all.map(i => i.type);
      assert.ok(types.includes('interpret'), 'expected an initial interpret');
      assert.ok(types.includes('challenge'), 'expected a challenge');
      assert.ok(types.includes('revision'), 'expected a revision responding to the challenge');

      const revision = all.find(i => i.type === 'revision');
      const challenge = all.find(i => i.type === 'challenge');
      assert.ok(revision.targets.includes(challenge.id), 'revision should target the challenge it responds to');
    });
  });
});
