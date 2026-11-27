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

### Changed

- `POST /memory/precedents` now runs through a `memory_validity` governance
  check, matching how interventions are already gated (previously ungated).

### Removed

- Per-experiment scoring scripts (`score-ablation.js`, `gitlab-experiment/score.js`,
  `score-icu.js`) — superseded by the generic scorer; verified to reproduce
  identical results against the real experiment outputs before removal.

### Security

- Removed an unused, unreferenced `GITHUB_PAT` from `.env` (never committed).
- `api/server.js` no longer runs unauthenticated by silent default without
  a documented opt-in — see API auth gate above.
