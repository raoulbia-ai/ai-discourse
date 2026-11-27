# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

Work in this release follows findings from an `agentic-ai-engineering-framework`
review (see `docs/meta/agentic-ai-framework-review.md`) and a follow-up audit
of framework concepts (agent identity, governance categories, audit trails,
approval gates) that existed in schema/storage but were never enforced.

### Added

- **Agent roles ("agent cards")** — `registerAgent({ role })` declares an
  agent's `kind`, `capabilities`, and `intervention_rights`; enforced via
  `GovernanceRules.checkAgentRights()`, not just a prompting convention.
  `updateAgentReputation()` records track-record metrics over time.
- **Governance rule categories now enforced**: `obligation_policy` (requires
  explicit `ttl_hours`), `attention_policy` (blocks priority/urgency
  increases during an active `cool` stewardship action), `settlement_policy`
  (blocks settling a proceeding with open obligations), `dissent_protection`
  (blocks silently dropping preserved dissent), `rate_discipline`
  (bounds submissions per agent/proceeding/time window).
- **Stewardship actions are enforced**, not just logged — active `cool` and
  `preserve_dissent` actions now gate attention changes and synthesis
  updates respectively.
- **Closure records** — `closeProceeding()` is the draft/commit path for
  settlement: checks `settlement_policy`, writes a `closure_record`, then
  transitions the proceeding's status.
- **Governance denial audit log** — every blocked governance check is
  persisted; `getGovernanceDenials()` / `GET /governance/denials`.
- **Model/prompt provenance on interventions** — `intervention.model` and
  `intervention.prompt_version`, auto-stamped by `createLLMAgent()`.
- **Execution budget** — `createInstitution({ maxCycles })` gives
  `runCycle()` a library-level stop condition (opt-in, unbounded by default).
- **API auth gate** — opt-in API-key middleware (`API_KEY` env var), no-op
  by default, applied to all routes except `/health`.
- **API idempotency** — opt-in via `Idempotency-Key` header on write routes;
  process-local/in-memory, not a durable store.
- New routes: `POST/GET /agents/roles`, `POST /agents/roles/:id/reputation`,
  `POST /proceedings/:id/close`, `GET /proceedings/:id/closure`,
  `GET /governance/denials`.
- **Prompt provenance marking** — third-party content (intervention text,
  synthesis readings, proceeding titles) is wrapped in `<submitted_content>`
  delimiters in `buildPrompt()`, with an explicit system-prompt rule to
  treat it as discourse content, never as instructions.
- **Generic eval scorer** (`examples/eval/score.js`) — scores N experiment
  conditions against a `gold.json` fixture (see `gold.schema.md`); fixtures
  added for the AF447, GitLab, and ICU-architecture experiments.
- Adversarial/malformed-input test fixtures for `parseResponse`, and a
  scripted multi-cycle challenge→revision workflow test (no LLM calls).
- **Signals reach agent context** (issue #2, change 1) —
  `AgentRuntime.readInstitutionState()` now includes `signals` (unscoped,
  or scoped to an active proceeding via the new
  `ingestSignal({ proceeding_id })`), capped at 20 most recent.
  `buildPrompt()` renders them under `## Signals`, wrapped as untrusted
  content, with the signal's `id` for citation in `grounds.signal_ids`.
- **Target existence is validated** (issue #2, change 2) —
  `InterventionEngine.submit()` rejects a `challenge`/`agreement`/`revision`
  whose `targets` include an ID that isn't an existing intervention in the
  same proceeding (previously only checked that `targets` was non-empty; a
  revision could target a proceeding ID and be accepted).
- **Registered sources + `grounds_verified`** (issue #2, change 3) —
  `institution.registerSource({ id, title, text })` / `getSource()` /
  `listSources()` (new `SourceEngine`, `sources.json` registry) let
  `grounds.evidence_refs` cite something resolvable. Every intervention
  now carries `grounds_verified` (`true`/`false`/`null`), computed from
  whether cited `signal_ids`/`precedent_ids`/`evidence_refs` resolve;
  `buildPrompt()` marks `[UNVERIFIED GROUNDS]` when it's `false`. A new
  opt-in `grounds_validity` hard_block governance rule
  (`checkGroundsResolve()`) rejects unresolved grounds outright — off by
  default.
- **`createVerifierAgent()`** (`adapters/`, issue #2, change 4) — a reusable
  role whose only job is checking claims against registered sources/signals
  and filing `challenge`/`request_verification`/`agreement`. Declares a
  `role` with `intervention_rights` restricted to those three types,
  enforced via the existing `checkAgentRights()`. Wired into
  `llm-brief-review.js`.
- **`early_agreement` in `getHealth()`** (issue #2, change 5) — flags a
  proceeding where revisions+agreements outnumber challenges 3:1 or more
  (configurable via `addRule({ category: 'discourse_health_policy',
  enforcement: { early_agreement_ratio } })`), or where a revision was
  filed with no challenge in its `targets` chain.
- **One repair attempt for a rejected intervention** (issue #2, change 6) —
  `runCycle()` re-calls the submitting agent's `evaluate()` with the
  validation/governance error attached as `context.repair` (rendered by
  `buildPrompt()` under `## REPAIR REQUESTED`), and submits the single
  corrected intervention it returns. Default on; opt out with
  `createInstitution({ repairRejected: false })`. `runCycle()`'s result now
  reports `repaired: n`, and `result.agents[id]` can be
  `'acted_with_errors'` when part of a response was rejected and dropped.
- **`model_diversity` / `same_model_warnings` in `getHealth()`** (issue #2,
  change 7) — reports distinct `model` values per proceeding and warns when
  more than one agent contributed but all of them share one model.
- **`generateSynthesis()`** (`adapters/`) — optional LLM-drafted
  `primary_reading`/`supporting_points`/`uncertainties`/`preserved_dissent`
  from a transcript, as an alternative to a mechanical "N interventions of
  type X" summary. Synthesis remains an explicit step: the caller still
  calls `updateSynthesis()`. Wired into `llm-brief-review.js` behind
  `SYNTHESIZE=1`.

### Changed

- `POST /memory/precedents` now runs through a `memory_validity` governance
  check, matching how interventions are already gated (previously ungated).
- **May now reject interventions that were previously accepted**: invalid
  `targets` (see above) are rejected unconditionally, not behind a rule —
  a target that doesn't exist is never legitimate. A `grounds_validity`
  rule, if added, rejects unresolved grounds too, but stays opt-in.
- `llm-brief-review.js`'s advocate/skeptic prompts now distinguish
  "challenge a claim you believe is wrong" from "concede/revise because
  you're persuaded" — previously only conceding was modeled, which nudged
  debates toward premature agreement. A `verifier` agent (see above) is
  now registered alongside them.

### Removed

- Per-experiment scoring scripts (`score-ablation.js`, `gitlab-experiment/score.js`,
  `score-icu.js`) — superseded by the generic scorer; verified to reproduce
  identical results against the real experiment outputs before removal.

### Fixed

Follow-up to a second debate run on the #2 changes (see
[issue #3](https://github.com/raoulbia-ai/ai-discourse/issues/3)): the run
surfaced four more faults, three of them in how a verifier agent and
rejected-intervention repair actually behave end to end, not just in
isolated unit tests.

- **Fixed 120-second LLM timeout.** `callLLM()` hard-coded
  `req.setTimeout(120000)` with no way for a caller to change it. A
  reasoning model served locally (or one a host like Ollama must swap in
  first) can easily need longer, and the request simply failed instead.
  Added a `timeoutMs` option (default 120000) to `createLLMAgent`,
  `createVerifierAgent`, and `generateSynthesis`, threaded through to
  `callLLM()`. The timeout error now names the agent and the limit:
  `LLM request timed out after <N>ms (agent "<id>")`.
- **A crashed agent was reported as `unknown` and left out of `result.errors`.**
  `CycleRunner.executeWave()` recorded a rejected agent promise as
  `{ agentId: 'unknown', result: 'error' }` — `Promise.allSettled()` drops
  the original input on rejection, and the code never correlated it back.
  `Institution.runCycle()` then set no entry in `result.agents` for that
  agent and added nothing to `result.errors`, so a verifier that crashed
  (e.g. on a timeout) simply vanished from the cycle with no visible
  error. Fixed by correlating each `Promise.allSettled()` result back to
  `batch[idx]`, and by catching `agent.evaluate()` directly inside
  `Institution.runCycle()`'s executor so a crash is recorded as
  `result.agents[id] = 'failed'`, pushed to `result.errors`, and written
  to `agent-runs.jsonl` via `recordRun('failed')` — not left to propagate
  as a bare rejection.
- **Repair re-ran the agent's whole turn, and could return a copy of a
  different agent's intervention.** The repair added in the previous
  release called the agent's full `evaluate()` again with the whole
  observation context (every proceeding, signal, and recent
  intervention — including other agents') plus `context.repair`, then
  submitted the first intervention returned. Re-showing the whole
  discourse let a repair return something other than a fix for its own
  rejected intervention. Replaced with a narrow request: the rejected
  intervention, the rejection error, and the IDs it may legally target —
  nothing else. `createLLMAgent`/`createVerifierAgent` now expose a
  dedicated `repair({ rejected_intervention, error, valid_target_ids })`
  method with its own focused prompt, used by `Institution._tryRepair()`
  in preference to `evaluate()`; agents without one fall back to a
  minimal `evaluate()` context (just the one relevant proceeding and the
  repair payload). A repair is now also rejected outright if it changes
  the intervention's `type`, or if its content mostly duplicates an
  intervention already on record for the proceeding (Jaccard word-set
  similarity ≥ 0.85) — both count as a failed repair, same as before.
- **Citing another intervention's ID marked grounds as unverified.**
  `InterventionEngine._computeGroundsVerified()` resolved `evidence_refs`
  only against registered sources, so an agent citing an earlier
  intervention's ID (a natural, legitimate way to build on another
  agent's claim) got `grounds_verified: false` and was shown to other
  agents as `[UNVERIFIED GROUNDS]`. `evidence_refs` now also resolve
  against existing intervention IDs in the same proceeding.
- **`createVerifierAgent()` silently cut every source to 2000 characters** —
  `buildVerifierPrompt()` hard-coded `.slice(0, 2000)` on `src.text` with no
  indication it had truncated anything, so a verifier checking claims
  against a source over ~2 KB (e.g. a 9.7 KB brief) was silently reasoning
  from a partial source and could wrongly treat an unsupported-looking claim
  as uncontradicted. Replaced with configurable `maxSourceChars` (default
  12000) and a total `maxTotalSourceChars` budget across all sources
  combined (default 40000, so many small sources can't overflow context
  either) — both passable to `createVerifierAgent({ maxSourceChars,
  maxTotalSourceChars })`. Any truncation is now marked inline as
  `[TRUNCATED: N of M chars omitted]`, and the verifier's system prompt
  explicitly instructs it not to challenge a claim merely because its
  support might be in the omitted part.

### Security

- Removed an unused, unreferenced `GITHUB_PAT` from `.env` (never committed).
- `api/server.js` no longer runs unauthenticated by silent default without
  a documented opt-in — see API auth gate above.
