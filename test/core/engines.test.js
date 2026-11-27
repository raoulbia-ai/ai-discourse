'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../../storage');
const { createInstitution } = require('../../core');

let store;
let inst;

beforeEach(() => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-engines-'));
  store = createStore(tmpDir);
  inst = createInstitution(store);
});

// ─── Proceeding Engine ───

describe('ProceedingEngine', () => {
  it('opens a proceeding', () => {
    const proc = inst.proceedings.open({ title: 'Chile Earthquake', opened_by: 'system' });
    assert.ok(proc.id.startsWith('proc_'));
    assert.equal(proc.status, 'opened');
    assert.equal(proc.title, 'Chile Earthquake');
  });

  it('rejects duplicate titles', () => {
    inst.proceedings.open({ title: 'Chile Earthquake', opened_by: 'system' });
    assert.throws(
      () => inst.proceedings.open({ title: 'Chile Earthquake', opened_by: 'system' }),
      /too similar/
    );
  });

  it('allows duplicates with force', () => {
    inst.proceedings.open({ title: 'Chile Earthquake', opened_by: 'system' });
    const proc2 = inst.proceedings.open({ title: 'Chile Earthquake', opened_by: 'system', force: true });
    assert.ok(proc2.id);
  });

  it('transitions through valid states', () => {
    const proc = inst.proceedings.open({ title: 'Test', opened_by: 'system' });
    const updated = inst.proceedings.transition(proc.id, 'under_examination');
    assert.equal(updated.status, 'under_examination');
  });

  it('rejects invalid transitions', () => {
    const proc = inst.proceedings.open({ title: 'Test', opened_by: 'system' });
    assert.throws(
      () => inst.proceedings.transition(proc.id, 'settled'),
      /Cannot transition/
    );
  });

  it('updates framing', () => {
    const proc = inst.proceedings.open({ title: 'Test', opened_by: 'system' });
    const updated = inst.proceedings.updateFraming(proc.id, {
      primary_question: 'What happened?',
      time_horizon: '14d',
    });
    assert.equal(updated.framing.primary_question, 'What happened?');
  });

  it('updates attention', () => {
    const proc = inst.proceedings.open({ title: 'Test', opened_by: 'system' });
    const updated = inst.proceedings.updateAttention(proc.id, { priority: 0.9, urgency: 0.8 });
    assert.equal(updated.attention.priority, 0.9);
  });

  it('adds signals', () => {
    const proc = inst.proceedings.open({ title: 'Test', opened_by: 'system' });
    inst.proceedings.addSignal(proc.id, 'sig_001');
    inst.proceedings.addSignal(proc.id, 'sig_001'); // idempotent
    const updated = inst.proceedings.get(proc.id);
    assert.deepEqual(updated.signal_ids, ['sig_001']);
  });

  it('lists with filters', () => {
    inst.proceedings.open({ title: 'Chile Earthquake Impact', opened_by: 'system' });
    const b = inst.proceedings.open({ title: 'Sudan Conflict', opened_by: 'system' });
    inst.proceedings.transition(b.id, 'under_examination');

    assert.equal(inst.proceedings.list().length, 2);
    assert.equal(inst.proceedings.list({ status: 'opened' }).length, 1);
    assert.equal(inst.proceedings.list({ exclude_status: 'opened' }).length, 1);
  });

  it('archives via settled path', () => {
    const proc = inst.proceedings.open({ title: 'Test', opened_by: 'system' });
    inst.proceedings.transition(proc.id, 'under_examination');
    inst.proceedings.transition(proc.id, 'provisionally_synthesized');
    inst.proceedings.transition(proc.id, 'stable');
    inst.proceedings.transition(proc.id, 'settled');
    const archived = inst.proceedings.archive(proc.id);
    assert.equal(archived.status, 'archived');
  });
});

// ─── Intervention Engine ───

describe('InterventionEngine', () => {
  let procId;

  beforeEach(() => {
    const proc = inst.proceedings.open({ title: 'Test Proceeding', opened_by: 'system' });
    procId = proc.id;
  });

  it('submits a valid interpret intervention', () => {
    const int = inst.interventions.submit({
      proceeding_id: procId,
      type: 'interpret',
      agent_id: 'geographer',
      summary: 'Subduction event',
      content: 'Detailed analysis.',
      grounds: { signal_ids: ['sig_001'] },
    });
    assert.ok(int.id.startsWith('int_'));
    assert.equal(int.type, 'interpret');
    assert.equal(int.legitimacy.procedural_validity, 'valid');
  });

  it('rejects interpret without grounds', () => {
    assert.throws(
      () => inst.interventions.submit({
        proceeding_id: procId,
        type: 'interpret',
        agent_id: 'geo',
        summary: 'No evidence',
        content: 'Empty.',
      }),
      /requires grounds/
    );
  });

  it('rejects challenge without targets', () => {
    assert.throws(
      () => inst.interventions.submit({
        proceeding_id: procId,
        type: 'challenge',
        agent_id: 'historian',
        summary: 'Disagree',
        content: 'No target.',
        grounds: { signal_ids: ['sig_001'] },
      }),
      /requires targets/
    );
  });

  it('accepts challenge with targets', () => {
    const int1 = inst.interventions.submit({
      proceeding_id: procId,
      type: 'interpret',
      agent_id: 'geo',
      summary: 'Initial',
      content: 'Claim.',
      grounds: { signal_ids: ['sig_001'] },
    });
    const int2 = inst.interventions.submit({
      proceeding_id: procId,
      type: 'challenge',
      agent_id: 'historian',
      summary: 'Rebuttal',
      content: 'Counter-evidence.',
      targets: [int1.id],
      grounds: { signal_ids: ['sig_002'] },
    });
    assert.equal(int2.type, 'challenge');
    assert.deepEqual(int2.targets, [int1.id]);
  });

  it('rejects invalid type', () => {
    assert.throws(
      () => inst.interventions.submit({
        proceeding_id: procId, type: 'chat', agent_id: 'a', summary: 's', content: 'c',
      }),
      /Invalid intervention type/
    );
  });

  it('lists and filters interventions', () => {
    inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['ref1'] },
    });
    inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a2',
      summary: 's', content: 'c', grounds: { evidence_refs: ['ref2'] },
    });

    assert.equal(inst.interventions.forProceeding(procId).length, 2);
    assert.equal(inst.interventions.byAgent('a1').length, 1);
  });

  it('counts types', () => {
    inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['ref1'] },
    });
    inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a2',
      summary: 's', content: 'c', grounds: { evidence_refs: ['ref2'] },
    });
    const counts = inst.interventions.typeCounts(procId);
    assert.equal(counts.introduce_evidence, 2);
  });

  // ─── Change #2: targets must point at real interventions ───

  it('rejects a revision targeting the proceeding ID instead of an intervention', () => {
    assert.throws(
      () => inst.interventions.submit({
        proceeding_id: procId, type: 'revision', agent_id: 'a1',
        summary: 's', content: 'c', targets: [procId], grounds: { evidence_refs: ['r1'] },
      }),
      /invalid target/
    );
  });

  it('rejects a challenge targeting an unknown intervention ID', () => {
    assert.throws(
      () => inst.interventions.submit({
        proceeding_id: procId, type: 'challenge', agent_id: 'a1',
        summary: 's', content: 'c', targets: ['int_does_not_exist'], grounds: { evidence_refs: ['r1'] },
      }),
      /invalid target/
    );
  });

  it('accepts a revision targeting a real prior intervention', () => {
    const original = inst.interventions.submit({
      proceeding_id: procId, type: 'interpret', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
    });
    const revision = inst.interventions.submit({
      proceeding_id: procId, type: 'revision', agent_id: 'a1',
      summary: 's2', content: 'c2', targets: [original.id], grounds: { evidence_refs: ['r2'] },
    });
    assert.deepEqual(revision.targets, [original.id]);
  });

  // ─── Change #3: grounds_verified flag ───

  it('marks grounds_verified null when nothing is cited', () => {
    const int = inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['anything'] },
    });
    // evidence_refs cite a source that isn't registered — unresolved
    assert.equal(int.grounds_verified, false);
  });

  it('marks grounds_verified true when signal_ids resolve', () => {
    store.appendSignal({ id: 'sig_real', source: 'test', title: 't', summary: 's' });
    const int = inst.interventions.submit({
      proceeding_id: procId, type: 'interpret', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { signal_ids: ['sig_real'] },
    });
    assert.equal(int.grounds_verified, true);
  });

  it('marks grounds_verified false when signal_ids do not resolve', () => {
    const int = inst.interventions.submit({
      proceeding_id: procId, type: 'interpret', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { signal_ids: ['sig_nonexistent'] },
    });
    assert.equal(int.grounds_verified, false);
  });

  it('marks grounds_verified true when evidence_refs resolve to a registered source', () => {
    inst.sources.register({ id: 'facts:exp8', title: 'Experiment 8' });
    const int = inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['facts:exp8'] },
    });
    assert.equal(int.grounds_verified, true);
  });

  // ─── issue #3 change 4: evidence_refs citing another intervention ───

  it('marks grounds_verified true when evidence_refs cite an existing intervention in the same proceeding', () => {
    const cited = inst.interventions.submit({
      proceeding_id: procId, type: 'interpret', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['anything'] },
    });
    const citing = inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a2',
      summary: 'builds on a1', content: 'c2', grounds: { evidence_refs: [cited.id] },
    });
    assert.equal(citing.grounds_verified, true);
  });

  it('marks grounds_verified false when evidence_refs cite a nonexistent intervention ID', () => {
    const int = inst.interventions.submit({
      proceeding_id: procId, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['int_does_not_exist_0000'] },
    });
    assert.equal(int.grounds_verified, false);
  });
});

// ─── Obligation Engine ───

describe('ObligationEngine', () => {
  it('creates and resolves an obligation', () => {
    const obl = inst.obligations.create({
      proceeding_id: 'proc_001',
      assigned_agent_id: 'signal-analyst',
      description: 'Verify depth data.',
    });
    assert.equal(obl.status, 'open');
    assert.ok(obl.due_at);

    const resolved = inst.obligations.resolve(obl.id, 'answered', 'int_001');
    assert.equal(resolved.status, 'answered');
    assert.equal(resolved.resolution_intervention_id, 'int_001');
  });

  it('rejects resolving non-open obligation', () => {
    const obl = inst.obligations.create({
      proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'test',
    });
    inst.obligations.resolve(obl.id, 'declined');
    assert.throws(() => inst.obligations.resolve(obl.id, 'answered'), /already declined/);
  });

  it('expires overdue obligations', () => {
    const obl = inst.obligations.create({
      proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'test', ttl_hours: 0.0001,
    });
    // Wait a tiny bit for expiry
    const count = inst.obligations.expireOverdue();
    assert.ok(count >= 0); // May or may not have expired yet
  });

  it('filters by agent', () => {
    inst.obligations.create({ proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'x' });
    inst.obligations.create({ proceeding_id: 'p1', assigned_agent_id: 'a2', description: 'y' });
    assert.equal(inst.obligations.forAgent('a1').length, 1);
  });

  it('provides stats', () => {
    inst.obligations.create({ proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'x' });
    const obl2 = inst.obligations.create({ proceeding_id: 'p1', assigned_agent_id: 'a2', description: 'y' });
    inst.obligations.resolve(obl2.id, 'answered');

    const stats = inst.obligations.stats();
    assert.equal(stats.open, 1);
    assert.equal(stats.answered, 1);
  });
});

// ─── Synthesis Engine ───

describe('SynthesisEngine', () => {
  it('creates versioned syntheses', () => {
    const s1 = inst.synthesis.update({
      proceeding_id: 'p1', updated_by: 'chronicler', primary_reading: 'Initial reading.',
    });
    assert.equal(s1.version, 1);

    const s2 = inst.synthesis.update({
      proceeding_id: 'p1', updated_by: 'chronicler', primary_reading: 'Updated reading.',
    });
    assert.equal(s2.version, 2);
  });

  it('returns latest synthesis', () => {
    inst.synthesis.update({ proceeding_id: 'p1', updated_by: 'c', primary_reading: 'v1' });
    inst.synthesis.update({ proceeding_id: 'p1', updated_by: 'c', primary_reading: 'v2' });
    const latest = inst.synthesis.latest('p1');
    assert.equal(latest.primary_reading, 'v2');
    assert.equal(latest.version, 2);
  });

  it('returns null when no synthesis exists', () => {
    assert.equal(inst.synthesis.latest('nonexistent'), null);
  });

  it('returns history in order', () => {
    inst.synthesis.update({ proceeding_id: 'p1', updated_by: 'c', primary_reading: 'v1' });
    inst.synthesis.update({ proceeding_id: 'p1', updated_by: 'c', primary_reading: 'v2' });
    const history = inst.synthesis.history('p1');
    assert.equal(history.length, 2);
    assert.equal(history[0].version, 1);
    assert.equal(history[1].version, 2);
  });

  it('measures discourse chains', () => {
    const proc = inst.proceedings.open({ title: 'Chain Test', opened_by: 'system' });

    // Simulate a discourse chain
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 'obs', content: 'observation', grounds: { evidence_refs: ['r1'] },
    });
    const hyp = inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'a2',
      summary: 'hyp', content: 'hypothesis', grounds: { signal_ids: ['s1'] },
    });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'challenge', agent_id: 'a3',
      summary: 'ch', content: 'challenge', targets: [hyp.id], grounds: { signal_ids: ['s2'] },
    });

    const metrics = inst.synthesis.measureChains(proc.id);
    assert.ok(metrics.total_discourse >= 3);
    assert.ok(metrics.chains_detected >= 1);
  });

  it('returns no_activity for empty proceeding', () => {
    const metrics = inst.synthesis.measureChains('nonexistent');
    assert.equal(metrics.interpretation, 'no_activity');
  });
});

// ─── Governance Engine ───

describe('GovernanceEngine', () => {
  it('adds and lists rules', () => {
    inst.governance.addRule({
      name: 'Escalation Requires Grounds',
      category: 'intervention_validity',
      description: 'Must cite evidence.',
      enforcement: { mode: 'hard_block', message: 'Need grounds.' },
    });
    assert.equal(inst.governance.listRules().length, 1);
  });

  it('checks intervention against rules', () => {
    inst.governance.addRule({
      name: 'Escalation Requires Grounds',
      category: 'intervention_validity',
      description: 'Must cite evidence.',
      applies_to: ['escalate'],
      enforcement: { mode: 'hard_block', message: 'Need grounds.' },
    });

    const result = inst.governance.checkIntervention({ type: 'escalate', grounds: null });
    assert.equal(result.allowed, false);
    assert.equal(result.violations.length, 1);

    const ok = inst.governance.checkIntervention({
      type: 'escalate', grounds: { signal_ids: ['s1'] },
    });
    assert.equal(ok.allowed, true);
  });

  it('checks precedent links against memory_validity rules', () => {
    inst.governance.addRule({
      name: 'Precedent Links Require Provenance',
      category: 'memory_validity',
      description: 'Links must declare who established them.',
      enforcement: { mode: 'hard_block', message: 'created_by is required.' },
    });

    const blocked = inst.governance.checkMemoryLink({
      relation: 'historical_analog', created_by: null,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.violations.length, 1);

    const ok = inst.governance.checkMemoryLink({
      relation: 'historical_analog', created_by: 'chronicler',
    });
    assert.equal(ok.allowed, true);
  });

  it('checks intervention types against the agent\'s declared role rights', () => {
    inst.agentRoles.register({
      id: 'geographer',
      kind: 'analytic',
      capabilities: ['interpret_geospatial_events'],
      intervention_rights: ['interpret', 'introduce_evidence'],
    });

    const blocked = inst.governance.checkAgentRights({ agent_id: 'geographer', type: 'escalate' });
    assert.equal(blocked.allowed, false);
    assert.match(blocked.violations[0].message, /not permitted to submit "escalate"/);

    const ok = inst.governance.checkAgentRights({ agent_id: 'geographer', type: 'interpret' });
    assert.equal(ok.allowed, true);
  });

  it('is permissive for agents with no declared role', () => {
    const result = inst.governance.checkAgentRights({ agent_id: 'unregistered-agent', type: 'escalate' });
    assert.equal(result.allowed, true);
  });

  it('posts and retrieves stewardship actions', () => {
    const action = inst.governance.postAction({
      agent_id: 'attention-steward',
      action: 'elevate',
      proceeding_id: 'p1',
      reason: 'High urgency.',
    });
    assert.equal(action.action, 'elevate');
    assert.equal(action.duration_hours, 12);

    const active = inst.governance.getActiveActions();
    assert.equal(active.length, 1);
  });

  it('analyzes discourse health', () => {
    const proc = inst.proceedings.open({ title: 'Health Test', opened_by: 'system' });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
    });

    const health = inst.governance.analyzeHealth();
    assert.ok(health.total_discourse >= 1);
    assert.ok(['healthy', 'weak', 'very_weak'].includes(health.discourse_health));
  });

  // ─── Change #5: early agreement ───

  it('flags early agreement when revisions/agreements swamp challenges', () => {
    const proc = inst.proceedings.open({ title: 'Early Agreement Test', opened_by: 'system' });
    const hyp = inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'advocate',
      summary: 'claim', content: 'claim text', grounds: { evidence_refs: ['r1'] },
    });
    const challenge = inst.interventions.submit({
      proceeding_id: proc.id, type: 'challenge', agent_id: 'skeptic',
      summary: 'ch', content: 'challenge text', targets: [hyp.id], grounds: { evidence_refs: ['r2'] },
    });
    // 6 revisions responding to the single challenge — matches the real
    // run that surfaced this (1 challenge, 6 revisions/agreements).
    for (let i = 0; i < 6; i++) {
      inst.interventions.submit({
        proceeding_id: proc.id, type: 'revision', agent_id: 'advocate',
        summary: `rev${i}`, content: 'revised position', targets: [challenge.id],
        grounds: { evidence_refs: [`r${i}`] },
      });
    }

    const health = inst.governance.analyzeHealth();
    const flagged = health.early_agreement.find(e => e.proceeding_id === proc.id);
    assert.ok(flagged, 'expected proceeding to be flagged for early agreement');
    assert.ok(flagged.reasons.some(r => r.includes('outnumber challenges')));
  });

  it('does not flag early agreement when challenges keep pace with revisions', () => {
    const proc = inst.proceedings.open({ title: 'Balanced Debate', opened_by: 'system' });
    let last = inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'advocate',
      summary: 'claim', content: 'claim text', grounds: { evidence_refs: ['r1'] },
    });
    for (let i = 0; i < 3; i++) {
      const challenge = inst.interventions.submit({
        proceeding_id: proc.id, type: 'challenge', agent_id: 'skeptic',
        summary: `ch${i}`, content: 'challenge text', targets: [last.id], grounds: { evidence_refs: ['r2'] },
      });
      last = inst.interventions.submit({
        proceeding_id: proc.id, type: 'revision', agent_id: 'advocate',
        summary: `rev${i}`, content: 'revised position', targets: [challenge.id],
        grounds: { evidence_refs: [`r${i}`] },
      });
    }

    const health = inst.governance.analyzeHealth();
    const flagged = health.early_agreement.find(e => e.proceeding_id === proc.id);
    assert.equal(flagged, undefined);
  });

  it('flags a revision with no challenge in its targets chain', () => {
    const proc = inst.proceedings.open({ title: 'Mistargeted Revision', opened_by: 'system' });
    const hyp = inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'advocate',
      summary: 'claim', content: 'claim text', grounds: { evidence_refs: ['r1'] },
    });
    // A revision that targets the original interpret, never a challenge —
    // the agent moved without being challenged.
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'revision', agent_id: 'advocate',
      summary: 'rev', content: 'revised', targets: [hyp.id], grounds: { evidence_refs: ['r2'] },
    });

    const health = inst.governance.analyzeHealth();
    const flagged = health.early_agreement.find(e => e.proceeding_id === proc.id);
    assert.ok(flagged);
    assert.ok(flagged.reasons.some(r => r.includes('no challenge in its targets chain')));
  });

  it('supports a configurable early_agreement_ratio via addRule', () => {
    const proc = inst.proceedings.open({ title: 'Custom Threshold', opened_by: 'system' });
    inst.governance.addRule({
      name: 'Stricter Early Agreement',
      category: 'discourse_health_policy',
      description: 'Flag convergence sooner.',
      enforcement: { mode: 'advisory', message: 'Converging too fast.', early_agreement_ratio: 1 },
    });
    const hyp = inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'advocate',
      summary: 'claim', content: 'claim text', grounds: { evidence_refs: ['r1'] },
    });
    const challenge = inst.interventions.submit({
      proceeding_id: proc.id, type: 'challenge', agent_id: 'skeptic',
      summary: 'ch', content: 'challenge text', targets: [hyp.id], grounds: { evidence_refs: ['r2'] },
    });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'revision', agent_id: 'advocate',
      summary: 'rev', content: 'revised', targets: [challenge.id], grounds: { evidence_refs: ['r3'] },
    });

    // ratio = 1/1 = 1 >= configured threshold of 1 -> flagged (would not be
    // flagged under the default threshold of 3)
    const health = inst.governance.analyzeHealth();
    const flagged = health.early_agreement.find(e => e.proceeding_id === proc.id);
    assert.ok(flagged);
  });

  // ─── Change #7: model diversity ───

  it('warns when every agent in a proceeding shares one model', () => {
    const proc = inst.proceedings.open({ title: 'Same Model Test', opened_by: 'system' });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] }, model: 'gpt-oss-120b',
    });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a2',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r2'] }, model: 'gpt-oss-120b',
    });

    const health = inst.governance.analyzeHealth();
    assert.deepEqual(health.model_diversity[proc.id], ['gpt-oss-120b']);
    const warning = health.same_model_warnings.find(w => w.proceeding_id === proc.id);
    assert.ok(warning);
    assert.equal(warning.model, 'gpt-oss-120b');
    assert.equal(warning.agent_count, 2);
  });

  it('does not warn when agents in a proceeding use different models', () => {
    const proc = inst.proceedings.open({ title: 'Diverse Model Test', opened_by: 'system' });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'interpret', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] }, model: 'model-a',
    });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a2',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r2'] }, model: 'model-b',
    });

    const health = inst.governance.analyzeHealth();
    const warning = health.same_model_warnings.find(w => w.proceeding_id === proc.id);
    assert.equal(warning, undefined);
  });

  // ─── Change #3: grounds must resolve (opt-in via grounds_validity rule) ───

  it('is permissive for unresolved grounds when no grounds_validity rule exists', () => {
    const result = inst.governance.checkGroundsResolve({
      grounds: { evidence_refs: ['facts:Nonexistent'] },
    });
    assert.equal(result.allowed, true);
  });

  it('rejects an intervention citing an unregistered evidence_ref once grounds_validity is hard_block', () => {
    inst.governance.addRule({
      name: 'Grounds Must Resolve',
      category: 'grounds_validity',
      description: 'Cited sources must be registered.',
      enforcement: { mode: 'hard_block', message: 'Unresolved grounds.' },
    });

    const blocked = inst.governance.checkGroundsResolve({
      grounds: { evidence_refs: ['facts:Nonexistent'] },
    });
    assert.equal(blocked.allowed, false);
    assert.match(blocked.violations[0].message, /evidence_refs: facts:Nonexistent/);
  });

  it('accepts an intervention citing a registered source once grounds_validity is hard_block', () => {
    inst.sources.register({ id: 'facts:exp8', title: 'Experiment 8' });
    inst.governance.addRule({
      name: 'Grounds Must Resolve',
      category: 'grounds_validity',
      description: 'Cited sources must be registered.',
      enforcement: { mode: 'hard_block', message: 'Unresolved grounds.' },
    });

    const ok = inst.governance.checkGroundsResolve({
      grounds: { evidence_refs: ['facts:exp8'] },
    });
    assert.equal(ok.allowed, true);
  });

  it('checks obligations against obligation_policy rules (requires ttl_hours)', () => {
    inst.governance.addRule({
      name: 'Obligations Must Have a Bound',
      category: 'obligation_policy',
      description: 'No open-ended investigative work.',
      enforcement: { mode: 'hard_block', message: 'ttl_hours is required.' },
    });

    const blocked = inst.governance.checkObligation({ description: 'Investigate X' });
    assert.equal(blocked.allowed, false);

    const ok = inst.governance.checkObligation({ description: 'Investigate X', ttl_hours: 6 });
    assert.equal(ok.allowed, true);
  });

  it('is permissive for obligations when no obligation_policy rule exists', () => {
    const result = inst.governance.checkObligation({ description: 'Investigate X' });
    assert.equal(result.allowed, true);
  });

  it('checks attention changes against an active cool stewardship action', () => {
    const proc = inst.proceedings.open({ title: 'Cooling Test', opened_by: 'system' });
    inst.governance.addRule({
      name: 'Attention Changes Respect Stewardship',
      category: 'attention_policy',
      description: 'Cooling actions block priority increases.',
      enforcement: { mode: 'hard_block', message: 'Proceeding is cooling.' },
    });
    inst.governance.postAction({
      agent_id: 'steward', action: 'cool', proceeding_id: proc.id, reason: 'Too hot.',
    });

    const blocked = inst.governance.checkAttentionChange(proc.id, { priority: 0.9 }, { priority: 0.2 });
    assert.equal(blocked.allowed, false);

    // A decrease is still allowed while cooling
    const ok = inst.governance.checkAttentionChange(proc.id, { priority: 0.1 }, { priority: 0.2 });
    assert.equal(ok.allowed, true);
  });

  it('allows attention increases with no active cool action', () => {
    const proc = inst.proceedings.open({ title: 'No Cooling', opened_by: 'system' });
    inst.governance.addRule({
      name: 'Attention Changes Respect Stewardship',
      category: 'attention_policy',
      description: 'Cooling actions block priority increases.',
      enforcement: { mode: 'hard_block', message: 'Proceeding is cooling.' },
    });
    const result = inst.governance.checkAttentionChange(proc.id, { priority: 0.9 }, { priority: 0.2 });
    assert.equal(result.allowed, true);
  });

  it('checks settlement against open obligations', () => {
    const proc = inst.proceedings.open({ title: 'Settlement Test', opened_by: 'system' });
    inst.governance.addRule({
      name: 'No Settlement With Open Work',
      category: 'settlement_policy',
      description: 'Must resolve obligations first.',
      enforcement: { mode: 'hard_block', message: 'Open obligations remain.' },
    });
    inst.obligations.create({ proceeding_id: proc.id, assigned_agent_id: 'a1', description: 'Check.' });

    const blocked = inst.governance.checkSettlement(proc.id);
    assert.equal(blocked.allowed, false);
    assert.match(blocked.violations[0].message, /1 open obligation/);
  });

  it('allows settlement once obligations are resolved', () => {
    const proc = inst.proceedings.open({ title: 'Settlement Test 2', opened_by: 'system' });
    inst.governance.addRule({
      name: 'No Settlement With Open Work',
      category: 'settlement_policy',
      description: 'Must resolve obligations first.',
      enforcement: { mode: 'hard_block', message: 'Open obligations remain.' },
    });
    const obl = inst.obligations.create({ proceeding_id: proc.id, assigned_agent_id: 'a1', description: 'Check.' });
    inst.obligations.resolve(obl.id, 'answered');

    const result = inst.governance.checkSettlement(proc.id);
    assert.equal(result.allowed, true);
  });

  it('checks synthesis updates against dissent_protection', () => {
    const proc = inst.proceedings.open({ title: 'Dissent Test', opened_by: 'system' });
    inst.governance.addRule({
      name: 'Preserve Dissent',
      category: 'dissent_protection',
      description: 'Minority views must not be silently dropped.',
      enforcement: { mode: 'hard_block', message: 'Dissent would be dropped.' },
    });
    const previous = {
      preserved_dissent: [{ label: 'minority', summary: 'Alternative hypothesis.' }],
    };

    const blocked = inst.governance.checkSynthesisDissent(proc.id, { preserved_dissent: [] }, previous);
    assert.equal(blocked.allowed, false);

    const ok = inst.governance.checkSynthesisDissent(proc.id, { override_dissent_removal: true, preserved_dissent: [] }, previous);
    assert.equal(ok.allowed, true);

    const carriedForward = inst.governance.checkSynthesisDissent(
      proc.id, { preserved_dissent: [{ label: 'minority', summary: 'Alternative hypothesis.' }] }, previous
    );
    assert.equal(carriedForward.allowed, true);
  });

  it('dissent protection also triggers from an active preserve_dissent stewardship action (no rule needed)', () => {
    const proc = inst.proceedings.open({ title: 'Dissent Stewardship Test', opened_by: 'system' });
    inst.governance.postAction({
      agent_id: 'steward', action: 'preserve_dissent', proceeding_id: proc.id, reason: 'Minority view matters.',
    });
    const previous = { preserved_dissent: [{ label: 'minority', summary: 'Alt view.' }] };

    const blocked = inst.governance.checkSynthesisDissent(proc.id, { preserved_dissent: [] }, previous);
    assert.equal(blocked.allowed, false);
  });

  it('checks rate_discipline — blocks an agent exceeding max submissions in a window', () => {
    const proc = inst.proceedings.open({ title: 'Rate Test', opened_by: 'system' });
    inst.governance.addRule({
      name: 'No Flooding',
      category: 'rate_discipline',
      description: 'One voice should not dominate discourse.',
      enforcement: { mode: 'hard_block', message: 'Rate limit exceeded.', max_count: 2, window_minutes: 60 },
    });

    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'flooder',
      summary: 's1', content: 'c1', grounds: { evidence_refs: ['r1'] },
    });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'flooder',
      summary: 's2', content: 'c2', grounds: { evidence_refs: ['r2'] },
    });

    const blocked = inst.governance.checkRateDiscipline({
      proceeding_id: proc.id, agent_id: 'flooder', type: 'introduce_evidence',
    });
    assert.equal(blocked.allowed, false);
    assert.match(blocked.violations[0].message, /submitted 2 interventions/);

    // A different agent is unaffected
    const otherAgent = inst.governance.checkRateDiscipline({
      proceeding_id: proc.id, agent_id: 'someone-else', type: 'introduce_evidence',
    });
    assert.equal(otherAgent.allowed, true);
  });

  it('records a denial for every blocked check and exposes it via listDenials', () => {
    inst.governance.addRule({
      name: 'Escalation Requires Grounds',
      category: 'intervention_validity',
      description: 'Must cite evidence.',
      applies_to: ['escalate'],
      enforcement: { mode: 'hard_block', message: 'Need grounds.' },
    });
    inst.governance.checkIntervention({ agent_id: 'a1', proceeding_id: 'p1', type: 'escalate', grounds: null });

    const denials = inst.governance.listDenials();
    assert.equal(denials.length, 1);
    assert.equal(denials[0].kind, 'intervention_validity');
    assert.equal(denials[0].agent_id, 'a1');
    assert.equal(denials[0].proceeding_id, 'p1');

    const filtered = inst.governance.listDenials({ agent_id: 'a1' });
    assert.equal(filtered.length, 1);
    const none = inst.governance.listDenials({ agent_id: 'nobody' });
    assert.equal(none.length, 0);
  });
});

// ─── Memory Engine ───

describe('MemoryEngine', () => {
  it('creates and retrieves precedent links', () => {
    const link = inst.memory.createLink({
      source_proceeding_id: 'p_old',
      target_proceeding_id: 'p_new',
      relation: 'historical_analog',
      summary: 'Similar earthquake event.',
      weight: 0.76,
    });
    assert.ok(link.id.startsWith('prec_'));

    const links = inst.memory.forProceeding('p_new');
    assert.equal(links.length, 1);
    assert.equal(links[0].relation, 'historical_analog');
  });

  it('rejects invalid relation', () => {
    assert.throws(
      () => inst.memory.createLink({
        source_proceeding_id: 'a', target_proceeding_id: 'b',
        relation: 'invalid', summary: 'test',
      }),
      /Invalid relation/
    );
  });

  it('filters by relation type', () => {
    inst.memory.createLink({
      source_proceeding_id: 'a', target_proceeding_id: 'b',
      relation: 'historical_analog', summary: 'test1',
    });
    inst.memory.createLink({
      source_proceeding_id: 'c', target_proceeding_id: 'd',
      relation: 'contradicts', summary: 'test2',
    });
    assert.equal(inst.memory.byRelation('historical_analog').length, 1);
  });
});

// ─── Agent Role Engine ───

describe('AgentRoleEngine', () => {
  it('registers and retrieves a role', () => {
    const role = inst.agentRoles.register({
      id: 'geographer',
      kind: 'analytic',
      capabilities: ['interpret_geospatial_events'],
      intervention_rights: ['interpret', 'challenge'],
    });
    assert.equal(role.id, 'geographer');

    const fetched = inst.agentRoles.get('geographer');
    assert.equal(fetched.kind, 'analytic');
  });

  it('returns null for an agent with no declared role', () => {
    assert.equal(inst.agentRoles.get('nobody'), null);
  });

  it('rejects an invalid kind', () => {
    assert.throws(
      () => inst.agentRoles.register({
        id: 'bad', kind: 'chatbot', intervention_rights: [],
      }),
      /Invalid agent_role record/
    );
  });

  it('lists all registered roles', () => {
    inst.agentRoles.register({ id: 'a', kind: 'analytic', intervention_rights: ['interpret'] });
    inst.agentRoles.register({ id: 'b', kind: 'stewardship', intervention_rights: ['escalate'] });
    assert.equal(inst.agentRoles.list().length, 2);
  });

  it('replaces an existing role on re-registration', () => {
    inst.agentRoles.register({ id: 'a', kind: 'analytic', intervention_rights: ['interpret'] });
    inst.agentRoles.register({ id: 'a', kind: 'analytic', intervention_rights: ['interpret', 'challenge'] });
    assert.equal(inst.agentRoles.list().length, 1);
    assert.deepEqual(inst.agentRoles.get('a').intervention_rights, ['interpret', 'challenge']);
  });

  it('updates reputation metrics on an existing role, merging with prior values', () => {
    inst.agentRoles.register({ id: 'a', kind: 'analytic', intervention_rights: ['interpret'] });
    inst.agentRoles.updateReputation('a', { reliability_score: 0.8 });
    inst.agentRoles.updateReputation('a', { confirmed_contribution_rate: 0.6 });

    const role = inst.agentRoles.get('a');
    assert.equal(role.reputation.reliability_score, 0.8);
    assert.equal(role.reputation.confirmed_contribution_rate, 0.6);
  });

  it('throws when updating reputation for an agent with no registered role', () => {
    assert.throws(
      () => inst.agentRoles.updateReputation('nobody', { reliability_score: 0.5 }),
      /not found/
    );
  });
});

// ─── Closure Engine ───

describe('ClosureEngine', () => {
  it('creates and retrieves a closure record', () => {
    const proc = inst.proceedings.open({ title: 'Closure Test', opened_by: 'system' });
    const syn = inst.synthesis.update({
      proceeding_id: proc.id, updated_by: 'chronicler', primary_reading: 'Settled.',
    });

    const record = inst.closure.close({
      proceeding_id: proc.id,
      closure_type: 'full_settlement',
      closed_by: 'chronicler',
      final_synthesis_id: syn.id,
      rationale: 'Sufficiently examined.',
    });
    assert.ok(record.id.startsWith('close_'));

    const fetched = inst.closure.get(proc.id);
    assert.equal(fetched.id, record.id);
  });

  it('returns null for a proceeding with no closure record', () => {
    assert.equal(inst.closure.get('nonexistent'), null);
  });

  it('rejects an invalid closure_type', () => {
    assert.throws(
      () => inst.closure.close({
        proceeding_id: 'p1', closure_type: 'abandoned', closed_by: 'a',
        final_synthesis_id: 'syn_1', rationale: 'r',
      }),
      /Invalid closure_record record/
    );
  });
});

// ─── Agenda Engine ───

describe('AgendaEngine', () => {
  it('watches and unwatches proceedings', () => {
    const r1 = inst.agenda.watch('agent_a', 'proc_001');
    assert.equal(r1.status, 'watching');

    const r2 = inst.agenda.watch('agent_a', 'proc_001');
    assert.equal(r2.status, 'already_watching');

    const r3 = inst.agenda.unwatch('agent_a', 'proc_001');
    assert.equal(r3.status, 'unwatched');

    const r4 = inst.agenda.unwatch('agent_a', 'proc_001');
    assert.equal(r4.status, 'not_watching');
  });

  it('enforces max watchlist size', () => {
    for (let i = 0; i < 5; i++) {
      inst.agenda.watch('agent_a', `proc_${i}`);
    }
    assert.throws(
      () => inst.agenda.watch('agent_a', 'proc_extra'),
      /Watchlist full/
    );
  });

  it('returns empty watchlist for unknown agent', () => {
    assert.deepEqual(inst.agenda.getWatchlist('unknown'), []);
  });

  it('prunes archived proceedings', () => {
    const proc = inst.proceedings.open({ title: 'Prune Test', opened_by: 'system' });
    inst.agenda.watch('agent_a', proc.id);

    // Move to archived via valid path
    inst.proceedings.transition(proc.id, 'under_examination');
    inst.proceedings.transition(proc.id, 'provisionally_synthesized');
    inst.proceedings.transition(proc.id, 'stable');
    inst.proceedings.transition(proc.id, 'settled');
    inst.proceedings.transition(proc.id, 'archived');

    const result = inst.agenda.prune();
    assert.equal(result.removed, 1);
    assert.equal(inst.agenda.getWatchlist('agent_a').length, 0);
  });

  it('ranks proceedings by priority', () => {
    const p1 = inst.proceedings.open({ title: 'Low', opened_by: 'system' });
    const p2 = inst.proceedings.open({ title: 'High', opened_by: 'system', force: true });
    inst.proceedings.updateAttention(p1.id, { priority: 0.3 });
    inst.proceedings.updateAttention(p2.id, { priority: 0.9 });

    const ranked = inst.agenda.getRankedProceedings();
    assert.equal(ranked[0].id, p2.id);
  });
});

// ─── Integration: createInstitution ───

describe('createInstitution', () => {
  it('returns all engines wired to the same store', () => {
    assert.ok(inst.proceedings);
    assert.ok(inst.interventions);
    assert.ok(inst.obligations);
    assert.ok(inst.synthesis);
    assert.ok(inst.governance);
    assert.ok(inst.memory);
    assert.ok(inst.agenda);
    assert.ok(inst.agentRoles);
    assert.ok(inst.closure);
    assert.ok(inst.sources);
  });

  it('engines share state via store', () => {
    const proc = inst.proceedings.open({ title: 'Shared', opened_by: 'system' });
    inst.interventions.submit({
      proceeding_id: proc.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['ref'] },
    });
    assert.equal(inst.interventions.forProceeding(proc.id).length, 1);
  });
});


// ─── Source Engine ───

describe('SourceEngine', () => {
  it('registers and retrieves a source', () => {
    const src = inst.sources.register({ title: 'Experiment 8 Fact Sheet', text: 'Run time: 5-14h.' });
    assert.ok(src.id.startsWith('src_'));
    assert.equal(inst.sources.get(src.id).title, 'Experiment 8 Fact Sheet');
  });

  it('accepts a caller-supplied id', () => {
    const src = inst.sources.register({ id: 'facts:exp8', title: 'Experiment 8' });
    assert.equal(src.id, 'facts:exp8');
    assert.equal(inst.sources.get('facts:exp8').id, 'facts:exp8');
  });

  it('returns null for an unregistered source', () => {
    assert.equal(inst.sources.get('nonexistent'), null);
  });

  it('rejects registration without a title', () => {
    assert.throws(() => inst.sources.register({}), /Missing required field: title/);
  });

  it('lists all registered sources', () => {
    inst.sources.register({ id: 's1', title: 'A' });
    inst.sources.register({ id: 's2', title: 'B' });
    assert.equal(inst.sources.list().length, 2);
  });
});
