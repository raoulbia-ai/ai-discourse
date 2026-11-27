'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../../api/server');

let app, inst, store;

beforeEach(() => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-api-'));
  // Explicit apiKey: null — don't inherit an ambient API_KEY env var, so
  // these tests exercise the "no auth configured" path deterministically.
  ({ app, institution: inst, store } = createApp({ dataDir: tmpDir, apiKey: null }));
});

// Tiny test helper — no external deps
async function request(app, method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = server.address().port;
      const opts = {
        hostname: '127.0.0.1',
        port,
        path: url,
        method: method.toUpperCase(),
        headers: { 'Content-Type': 'application/json', ...headers },
      };
      const req = http.request(opts, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          server.close();
          try {
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  });
}

// ─── Health ───

describe('Health', () => {
  it('returns ok', async () => {
    const res = await request(app, 'GET', '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
  });
});

// ─── Proceedings ───

describe('Proceedings API', () => {
  it('creates and lists proceedings', async () => {
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Chile Earthquake', opened_by: 'system',
    });
    assert.equal(create.status, 201);
    assert.ok(create.body.id.startsWith('proc_'));

    const list = await request(app, 'GET', '/api/v1/proceedings');
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 1);
  });

  it('gets a single proceeding', async () => {
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Test', opened_by: 'system',
    });
    const get = await request(app, 'GET', `/api/v1/proceedings/${create.body.id}`);
    assert.equal(get.status, 200);
    assert.equal(get.body.title, 'Test');
  });

  it('transitions state', async () => {
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'State Test', opened_by: 'system',
    });
    const transition = await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/transition`, {
      status: 'under_examination',
    });
    assert.equal(transition.status, 200);
    assert.equal(transition.body.status, 'under_examination');
  });

  it('rejects invalid transition', async () => {
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Invalid', opened_by: 'system',
    });
    const res = await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/transition`, {
      status: 'settled',
    });
    assert.equal(res.status, 400);
  });

  it('blocks a priority increase while an active cool action and attention_policy rule exist', async () => {
    await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'Attention Changes Respect Stewardship',
      category: 'attention_policy',
      description: 'Cooling actions block priority increases.',
      enforcement: { mode: 'hard_block', message: 'Proceeding is cooling.' },
    });
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Cooling API Test', opened_by: 'system',
    });
    await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/attention`, { priority: 0.2 });
    await request(app, 'POST', '/api/v1/governance/actions', {
      agent_id: 'steward', action: 'cool', proceeding_id: create.body.id, reason: 'Too hot.',
    });

    const blocked = await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/attention`, { priority: 0.9 });
    assert.equal(blocked.status, 403);
  });

  it('closes a proceeding via /close and writes a closure record', async () => {
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Close API Test', opened_by: 'system',
    });
    await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/transition`, { status: 'under_examination' });
    await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/transition`, { status: 'provisionally_synthesized' });
    await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/transition`, { status: 'stable' });
    const syn = await request(app, 'POST', '/api/v1/synthesis/update', {
      proceeding_id: create.body.id, updated_by: 'chronicler', primary_reading: 'Final.',
    });

    const close = await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/close`, {
      closure_type: 'full_settlement', closed_by: 'chronicler',
      final_synthesis_id: syn.body.id, rationale: 'Done.',
    });
    assert.equal(close.status, 200);
    assert.equal(close.body.proceeding.status, 'settled');

    const closure = await request(app, 'GET', `/api/v1/proceedings/${create.body.id}/closure`);
    assert.equal(closure.status, 200);
    assert.equal(closure.body.id, close.body.closure.id);
  });

  it('returns 404 for closure of a proceeding never closed', async () => {
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Never Closed API Test', opened_by: 'system',
    });
    const res = await request(app, 'GET', `/api/v1/proceedings/${create.body.id}/closure`);
    assert.equal(res.status, 404);
  });

  it('blocks /close when settlement_policy is active and obligations are open', async () => {
    await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'No Settlement With Open Work',
      category: 'settlement_policy',
      description: 'Must resolve obligations first.',
      enforcement: { mode: 'hard_block', message: 'Open obligations remain.' },
    });
    const create = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Close Gate API Test', opened_by: 'system',
    });
    await request(app, 'POST', '/api/v1/obligations', {
      proceeding_id: create.body.id, assigned_agent_id: 'a1', description: 'Check.',
    });

    const blocked = await request(app, 'POST', `/api/v1/proceedings/${create.body.id}/close`, {
      closure_type: 'full_settlement', closed_by: 'chronicler',
      final_synthesis_id: 'syn_x', rationale: 'r',
    });
    assert.equal(blocked.status, 403);
  });
});

// ─── Interventions ───

describe('Interventions API', () => {
  it('submits and lists interventions', async () => {
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Intervention Test', opened_by: 'system',
    });

    const submit = await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id,
      type: 'introduce_evidence',
      agent_id: 'geographer',
      summary: 'Terrain data',
      content: 'Analysis.',
      grounds: { evidence_refs: ['topo_v1'] },
    });
    assert.equal(submit.status, 201);

    const list = await request(app, 'GET', `/api/v1/interventions?proceeding_id=${proc.body.id}`);
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 1);
  });

  it('rejects invalid intervention', async () => {
    const res = await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: 'p1', type: 'chat', agent_id: 'a', summary: 's', content: 'c',
    });
    assert.equal(res.status, 400);
  });

  it('blocks an intervention type outside the agent\'s declared role rights', async () => {
    await request(app, 'POST', '/api/v1/agents/roles', {
      id: 'restricted-agent', kind: 'analytic', intervention_rights: ['interpret'],
    });
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Role Enforcement API Test', opened_by: 'system',
    });

    const blocked = await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'escalate', agent_id: 'restricted-agent',
      summary: 's', content: 'c',
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, 'Governance violation');

    const allowed = await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'interpret', agent_id: 'restricted-agent',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
    });
    assert.equal(allowed.status, 201);
  });
});

// ─── Obligations ───

describe('Obligations API', () => {
  it('creates, resolves, and lists obligations', async () => {
    const create = await request(app, 'POST', '/api/v1/obligations', {
      proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'Verify data.',
    });
    assert.equal(create.status, 201);

    const resolve = await request(app, 'POST', `/api/v1/obligations/${create.body.id}/resolve`, {
      resolution_type: 'answered',
    });
    assert.equal(resolve.status, 200);
    assert.equal(resolve.body.status, 'answered');

    const stats = await request(app, 'GET', '/api/v1/obligations/stats');
    assert.equal(stats.body.answered, 1);
  });

  it('blocks obligations missing ttl_hours once obligation_policy is active', async () => {
    await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'Obligations Must Have a Bound',
      category: 'obligation_policy',
      description: 'No open-ended investigative work.',
      enforcement: { mode: 'hard_block', message: 'ttl_hours is required.' },
    });

    const blocked = await request(app, 'POST', '/api/v1/obligations', {
      proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'Verify data.',
    });
    assert.equal(blocked.status, 403);

    const allowed = await request(app, 'POST', '/api/v1/obligations', {
      proceeding_id: 'p1', assigned_agent_id: 'a1', description: 'Verify data.', ttl_hours: 4,
    });
    assert.equal(allowed.status, 201);
  });
});

// ─── Synthesis ───

describe('Synthesis API', () => {
  it('creates synthesis and measures chains', async () => {
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Synthesis Test', opened_by: 'system',
    });

    const syn = await request(app, 'POST', '/api/v1/synthesis/update', {
      proceeding_id: proc.body.id,
      updated_by: 'chronicler',
      primary_reading: 'Initial assessment.',
    });
    assert.equal(syn.status, 201);
    assert.equal(syn.body.version, 1);

    const chains = await request(app, 'GET', `/api/v1/synthesis/chains/${proc.body.id}`);
    assert.equal(chains.status, 200);
    assert.ok(chains.body.interpretation);
  });

  it('blocks dropping preserved dissent once dissent_protection is active', async () => {
    await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'Preserve Dissent',
      category: 'dissent_protection',
      description: 'Minority views must not be silently dropped.',
      enforcement: { mode: 'hard_block', message: 'Dissent would be dropped.' },
    });
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Dissent API Test', opened_by: 'system',
    });
    await request(app, 'POST', '/api/v1/synthesis/update', {
      proceeding_id: proc.body.id, updated_by: 'chronicler', primary_reading: 'Initial.',
      preserved_dissent: [{ label: 'minority', summary: 'Alt view.' }],
    });

    const blocked = await request(app, 'POST', '/api/v1/synthesis/update', {
      proceeding_id: proc.body.id, updated_by: 'chronicler', primary_reading: 'Revised.',
      preserved_dissent: [],
    });
    assert.equal(blocked.status, 403);

    const allowed = await request(app, 'POST', '/api/v1/synthesis/update', {
      proceeding_id: proc.body.id, updated_by: 'chronicler', primary_reading: 'Revised.',
      preserved_dissent: [], override_dissent_removal: true,
    });
    assert.equal(allowed.status, 201);
  });
});

// ─── Governance ───

describe('Governance API', () => {
  it('manages rules and actions', async () => {
    const rule = await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'Test Rule', category: 'intervention_validity',
      description: 'Test.', enforcement: { mode: 'hard_block', message: 'Blocked.' },
    });
    assert.equal(rule.status, 201);

    const rules = await request(app, 'GET', '/api/v1/governance/rules');
    assert.equal(rules.body.length, 1);

    const action = await request(app, 'POST', '/api/v1/governance/actions', {
      agent_id: 'steward', action: 'elevate', proceeding_id: 'p1', reason: 'Urgent.',
    });
    assert.equal(action.status, 201);

    const active = await request(app, 'GET', '/api/v1/governance/actions');
    assert.equal(active.body.length, 1);

    const health = await request(app, 'GET', '/api/v1/governance/health');
    assert.equal(health.status, 200);
  });

  it('exposes a denial audit trail', async () => {
    await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'Block ungrounded escalation', category: 'intervention_validity',
      applies_to: ['escalate'], description: 'Escalation needs grounds.',
      enforcement: { mode: 'hard_block', message: 'Need grounds.' },
    });
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Denial API Test', opened_by: 'system',
    });
    await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'escalate', agent_id: 'agent-x', summary: 's', content: 'c',
    });

    const denials = await request(app, 'GET', '/api/v1/governance/denials?agent_id=agent-x');
    assert.equal(denials.status, 200);
    assert.equal(denials.body.length, 1);
    assert.equal(denials.body[0].kind, 'intervention_validity');
  });
});

// ─── Agenda ───

describe('Agenda API', () => {
  it('watches and unwatches proceedings', async () => {
    const watch = await request(app, 'POST', '/api/v1/agenda/watch', {
      agent_id: 'geo', proceeding_id: 'p1',
    });
    assert.equal(watch.body.status, 'watching');

    const wl = await request(app, 'GET', '/api/v1/agenda/watchlists/geo');
    assert.equal(wl.body.length, 1);

    const unwatch = await request(app, 'POST', '/api/v1/agenda/unwatch', {
      agent_id: 'geo', proceeding_id: 'p1',
    });
    assert.equal(unwatch.body.status, 'unwatched');
  });
});

// ─── Memory ───

describe('Memory API', () => {
  it('creates and retrieves precedent links', async () => {
    const link = await request(app, 'POST', '/api/v1/memory/precedents', {
      source_proceeding_id: 'p_old', target_proceeding_id: 'p_new',
      relation: 'historical_analog', summary: 'Similar event.',
    });
    assert.equal(link.status, 201);

    const get = await request(app, 'GET', '/api/v1/memory/precedents/p_new');
    assert.equal(get.body.length, 1);
  });

  it('blocks ungrounded precedent links once a memory_validity rule is active', async () => {
    await request(app, 'POST', '/api/v1/governance/rules', {
      name: 'Precedent Links Require Provenance',
      category: 'memory_validity',
      description: 'Links must declare who established them.',
      enforcement: { mode: 'hard_block', message: 'created_by is required.' },
    });

    const blocked = await request(app, 'POST', '/api/v1/memory/precedents', {
      source_proceeding_id: 'p_old', target_proceeding_id: 'p_new',
      relation: 'historical_analog', summary: 'Similar event.',
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, 'Governance violation');

    const allowed = await request(app, 'POST', '/api/v1/memory/precedents', {
      source_proceeding_id: 'p_old', target_proceeding_id: 'p_new',
      relation: 'historical_analog', summary: 'Similar event.', created_by: 'chronicler',
    });
    assert.equal(allowed.status, 201);
  });
});

// ─── Signals ───

describe('Signals API', () => {
  it('creates and queries signals', async () => {
    const sig = await request(app, 'POST', '/api/v1/signals', {
      type: 'event_report', source: 'usgs', timestamp: 'now',
      title: 'Earthquake', summary: 'M7.1',
      tags: ['earthquake'],
    });
    assert.equal(sig.status, 201);

    const list = await request(app, 'GET', '/api/v1/signals?source=usgs');
    assert.equal(list.body.length, 1);

    const byTag = await request(app, 'GET', '/api/v1/signals?tag=earthquake');
    assert.equal(byTag.body.length, 1);
  });
});

// ─── Agent Roles ("agent cards") ───

describe('Agents API', () => {
  it('registers, lists, and retrieves an agent role', async () => {
    const register = await request(app, 'POST', '/api/v1/agents/roles', {
      id: 'geographer', kind: 'analytic',
      capabilities: ['interpret_geospatial_events'],
      intervention_rights: ['interpret', 'challenge'],
    });
    assert.equal(register.status, 201);

    const list = await request(app, 'GET', '/api/v1/agents/roles');
    assert.equal(list.body.length, 1);

    const get = await request(app, 'GET', '/api/v1/agents/roles/geographer');
    assert.equal(get.status, 200);
    assert.equal(get.body.kind, 'analytic');
  });

  it('returns 404 for an agent with no declared role', async () => {
    const res = await request(app, 'GET', '/api/v1/agents/roles/nobody');
    assert.equal(res.status, 404);
  });

  it('rejects an invalid role', async () => {
    const res = await request(app, 'POST', '/api/v1/agents/roles', {
      id: 'bad', kind: 'chatbot', intervention_rights: [],
    });
    assert.equal(res.status, 400);
  });

  it('updates reputation metrics on a registered role', async () => {
    await request(app, 'POST', '/api/v1/agents/roles', {
      id: 'geographer', kind: 'analytic', intervention_rights: ['interpret'],
    });
    const update = await request(app, 'POST', '/api/v1/agents/roles/geographer/reputation', {
      reliability_score: 0.9,
    });
    assert.equal(update.status, 200);
    assert.equal(update.body.reputation.reliability_score, 0.9);
  });

  it('returns 400 when updating reputation for an unregistered agent', async () => {
    const res = await request(app, 'POST', '/api/v1/agents/roles/nobody/reputation', {
      reliability_score: 0.5,
    });
    assert.equal(res.status, 400);
  });
});

// ─── Cycles ───

describe('Cycles API', () => {
  it('returns empty when no cycles', async () => {
    const res = await request(app, 'GET', '/api/v1/cycles');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);

    const latest = await request(app, 'GET', '/api/v1/cycles/latest');
    assert.equal(latest.body, null);
  });
});

// ─── Auth ───

describe('Auth', () => {
  let authApp;

  beforeEach(() => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discourse-api-auth-'));
    ({ app: authApp } = createApp({ dataDir: tmpDir, apiKey: 'secret-key' }));
  });

  it('allows health check with no key', async () => {
    const res = await request(authApp, 'GET', '/api/v1/health');
    assert.equal(res.status, 200);
  });

  it('rejects requests with no key', async () => {
    const res = await request(authApp, 'GET', '/api/v1/proceedings');
    assert.equal(res.status, 401);
  });

  it('rejects requests with the wrong key', async () => {
    const res = await request(authApp, 'GET', '/api/v1/proceedings', null, {
      Authorization: 'Bearer wrong-key',
    });
    assert.equal(res.status, 401);
  });

  it('allows requests with the correct bearer key', async () => {
    const res = await request(authApp, 'GET', '/api/v1/proceedings', null, {
      Authorization: 'Bearer secret-key',
    });
    assert.equal(res.status, 200);
  });

  it('allows requests with the correct x-api-key header', async () => {
    const res = await request(authApp, 'GET', '/api/v1/proceedings', null, {
      'X-API-Key': 'secret-key',
    });
    assert.equal(res.status, 200);
  });
});

// ─── Idempotency ───

describe('Idempotency', () => {
  it('replays the cached response for a repeated Idempotency-Key', async () => {
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Idempotency Test', opened_by: 'system',
    });

    const first = await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
    }, { 'Idempotency-Key': 'retry-key-1' });
    assert.equal(first.status, 201);

    const replay = await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 'different-on-retry', content: 'c', grounds: { evidence_refs: ['r1'] },
    }, { 'Idempotency-Key': 'retry-key-1' });
    assert.equal(replay.status, 201);
    assert.equal(replay.body.id, first.body.id); // same record returned, not a new write

    const list = await request(app, 'GET', `/api/v1/interventions?proceeding_id=${proc.body.id}`);
    assert.equal(list.body.length, 1); // only one intervention was actually created
  });

  it('does not cache across different keys', async () => {
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Idempotency Test 2', opened_by: 'system',
    });

    await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's1', content: 'c1', grounds: { evidence_refs: ['r1'] },
    }, { 'Idempotency-Key': 'key-a' });
    await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's2', content: 'c2', grounds: { evidence_refs: ['r2'] },
    }, { 'Idempotency-Key': 'key-b' });

    const list = await request(app, 'GET', `/api/v1/interventions?proceeding_id=${proc.body.id}`);
    assert.equal(list.body.length, 2);
  });

  it('is a no-op when no Idempotency-Key header is sent', async () => {
    const proc = await request(app, 'POST', '/api/v1/proceedings', {
      title: 'Idempotency Test 3', opened_by: 'system',
    });
    await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
    });
    await request(app, 'POST', '/api/v1/interventions', {
      proceeding_id: proc.body.id, type: 'introduce_evidence', agent_id: 'a1',
      summary: 's', content: 'c', grounds: { evidence_refs: ['r1'] },
    });
    const list = await request(app, 'GET', `/api/v1/interventions?proceeding_id=${proc.body.id}`);
    assert.equal(list.body.length, 2); // no key — both writes went through
  });
});
