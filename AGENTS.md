# AGENTS.md

Orientation for an AI agent that has just been pointed at this repo and
needs to figure out what to do with it. If you're a human, read `README.md`
instead — this file is written for a coding agent deciding how to act.

## What this is

A framework for structured multi-agent deliberation. Agents don't chat —
they submit typed interventions (`interpret`, `challenge`, `introduce_evidence`,
`agreement`, `revision`, ...) into a shared **proceeding**, and the
institution tracks what was said, what was contested, and what survived
scrutiny. It is not a task-orchestration framework — don't reach for it to
make agents *do* things; reach for it when you need agents to **debate,
review, or jointly assess** something where disagreement is informative.

Use it when: multiple perspectives would change the answer, the first
hypothesis is probably incomplete, or you need a record of what was
challenged and whether it was resolved.

Don't use it for: single-step tasks, workflow automation, or anything that
needs a fast real-time response (a cycle takes seconds to minutes).

## Run this in a sandbox, not your main environment

This has real-world side effects beyond generating text — treat it like
any other code execution, not a harmless read:

- **`runCycle()` makes real network calls** to whatever `BASE_URL` points
  at. On a paid provider this costs money per call, and nothing stops you
  from looping indefinitely unless you bound it. Use
  `createInstitution({ maxCycles })` for a hard stop, and default to a
  small, fixed cycle count (2-4) unless explicitly told to run more.
- **`api/server.js` opens a listening port.** Auth is opt-in — off unless
  `API_KEY` is set (`api/middleware/auth.js`). If you start it, set
  `API_KEY` first and don't bind it beyond localhost without explicit
  confirmation from whoever you're doing this for.
- **State persists to disk.** `createStore(dataDir)` writes JSON/JSONL
  files to whatever directory you give it. For a first run or exploration,
  use a disposable directory (`fs.mkdtempSync(path.join(os.tmpdir(), ...))`
  — what most `examples/*.js` already do) rather than a shared or
  production data directory, so you don't accumulate or corrupt
  long-lived institutional state you didn't mean to create.

If you are an autonomous agent deciding to run this yourself (not a human
typing commands): run it in a sandboxed or disposable environment
(container, VM, throwaway directory) rather than the primary workspace,
especially on a first run — and confirm before anything that costs money
(repeated LLM calls) or opens network exposure (starting the API server
on a non-localhost interface).

## The one pattern everything is built from

```javascript
const { createStore, createInstitution } = require('./index');   // public facade — use only this
const { createLLMAgent } = require('./adapters');

const store = createStore('./data');                 // or an mkdtemp dir for throwaway runs
const institution = createInstitution({ store });

institution.registerAgent(createLLMAgent({ id, baseUrl, model, apiKey, systemPrompt }));
// ...register more agents with different, opposing system prompts...

const proc = institution.openProceeding({ title, framing: { primary_question } });
for (let i = 0; i < 3; i++) await institution.runCycle();   // 3 cycles is a reasonable default

const interventions = institution.listInterventions(proc.id);
institution.updateSynthesis({ proceeding_id: proc.id, updated_by: 'system', primary_reading, preserved_dissent });
```

**Any new use case is: pick 2-4 agent roles that would genuinely disagree,
write their system prompts, open a proceeding framing the question, run
2-4 cycles, read the interventions and synthesis.** That's the whole
surface. Do not import from `core/`, `runtime/`, or `storage/` directly —
`index.js` and `adapters/index.js` are the only supported entry points.

## If asked to "set up a debate/review about X"

1. Identify 2-3 roles that would plausibly disagree about X (not just
   different topics — opposing incentives or evaluation criteria), **plus
   a verifier** (`createVerifierAgent()` in `adapters/`) whose only job is
   checking claims against whatever sources/signals you give it — none of
   the opposing-position roles is responsible for factual accuracy, and a
   real debate run showed a false premise can carry an argument unchallenged
   when no role owns that check.
2. Write each role's `systemPrompt`: what they evaluate, what makes them
   push back on the other role, the required JSON output shape (copy the
   format block from any `examples/llm-*.js` file).
3. Frame the proceeding's `primary_question` as the actual decision being
   contested, not a vague topic.
4. Run 2-4 `runCycle()` calls — more cycles for genuinely contested
   questions, fewer for simple ones (see "How many cycles?" in
   `docs/integration/how-to-plug-into-your-existing-ai-stack.md`). Prefer
   running the verifier (and, ideally, at least one debating role) on a
   different model than the others — agents sharing one model share its
   blind spots; `institution.getHealth().same_model_warnings` flags this.
5. Produce `updateSynthesis()` yourself, or add a dedicated synthesizer
   agent (see `generateSynthesis()` in `adapters/`) — synthesis is never
   automatic.

**Already built, closest to what you need:**

| If the task looks like... | Start from |
|---|---|
| Is this brief/proposal original and worth pursuing? | `examples/llm-brief-review.js` — generic, takes any brief as a file arg |
| Compare two conflicting pieces of evidence | `examples/llm-research-note.js` |
| Review a PR/diff from multiple angles | `examples/llm-pr-review.js` |
| Investigate an incident, open-ended | `examples/llm-incident-reasoning.js` |
| Resume an investigation across separate runs | `examples/llm-incident-initial.js` + `llm-incident-resume.js` |
| No LLM available, just verify the loop works | `examples/quickstart.js` |

Copy the closest one and change the system prompts, the proceeding title/
question, and the input data. Don't start from a blank file — every
example already has the JSON output contract and error handling right.

## Known limitation — no retrieval

Agents reason only from their training data and whatever you put in their
`systemPrompt` or feed in via `institution.ingestSignal()` — signals are
now part of the context an LLM agent actually receives (see
`AgentRuntime.readInstitutionState()` / `buildPrompt()`'s `## Signals`
section), so this is a real path, not just a documentation suggestion.
There is no web/search/database connector. If the task requires verified
external facts (prior art, current events, live data), fetch them
yourself first and pass them in as signals (or `registerSource()` if you
also want a `grounds_validity` rule to enforce that citations resolve —
see `core/governance/governance-rules.js`) before running cycles — do not
let an agent assert something is "novel" or "true" based on unaided
recall if it matters. For a role whose only job is checking claims against
whatever sources/signals you provide, see `createVerifierAgent()` in
`adapters/`.

## Governance — don't bypass it

If you're wiring up agents with distinct permission levels (e.g. one agent
should only be able to `interpret`, not `escalate`), use
`registerAgent({ role: { kind, intervention_rights } })` — this is enforced
server-side via `checkAgentRights()`, not just a prompt instruction an
agent could ignore. See `core/agents/agent-role.schema.json`. Governance
rules (`institution.addRule()`) and settlement/closure
(`institution.closeProceeding()`) follow the same pattern: default-
permissive until you opt in, then actually enforced.

## Commands

```bash
npm install
npm test                                  # 242 tests
node examples/quickstart.js               # no LLM needed
cp .env.example .env                      # then edit BASE_URL/MODEL/API_KEY
source .env && node examples/llm-brief-review.js
```

LLM-backed examples read `BASE_URL`, `MODEL`, `API_KEY` from the
environment (any OpenAI-compatible endpoint — vLLM, Ollama, OpenAI).
See `.env.example` and `README.md` for setup.

## Further reading

- `README.md` — project overview, architecture, "when to use this"
- `docs/integration/how-to-plug-into-your-existing-ai-stack.md` — the
  fullest integration guide, including a 20-line copy-paste template
- `CHANGELOG.md` — what changed recently and why
- `docs/meta/agentic-ai-framework-review.md` — a structured review of this
  repo's own gaps (auth, governance enforcement, eval strategy) if you're
  asked to harden rather than extend it
