# Examples

This directory has two kinds of content: **runnable demos** (small scripts
showing the framework's patterns) and **controlled experiments** (a
methodological record testing whether deliberation actually helps).

If you're an AI agent deciding which example to start from, see
[`../AGENTS.md`](../AGENTS.md) instead — it maps common requests to the
closest example.

## Demos — deterministic (no LLM needed)

Scripted agents with fixed responses. Good for seeing the institutional
chain (proceedings → interventions → synthesis) without needing an LLM
endpoint running.

| Script | What it shows |
|---|---|
| `quickstart.js` | The smallest possible example — one agent, one cycle |
| `research-note.js` | Two agents compare two papers, with challenge and preserved dissent |
| `bug-triage.js` | Three agents triage a bug report (reproduce, root-cause, risk) |
| `incident-triage.js` | Two agents triage a production incident (signals, obligations, health) |
| `book-review.js` | Three agents review a book from different lenses |

```bash
node examples/quickstart.js
```

## Demos — LLM-powered

Same patterns, but agents call a real model. Need `BASE_URL` / `MODEL` /
`API_KEY` env vars pointing at any OpenAI-compatible endpoint (vLLM,
Ollama, OpenAI, etc.) — see the main `README.md`.

| Script | What it shows |
|---|---|
| `llm-research-note.js` | Two agents evaluate deliberately conflicting study evidence |
| `llm-brief-review.js` | Two agents debate whether a brief/proposal is original and of interest — takes any brief as a file argument |
| `llm-pr-review.js` | Three agents review a real GitHub PR (security, architecture, reliability) |
| `llm-incident-reasoning.js` | Three agents investigate an incident over 4 cycles |
| `llm-incident-initial.js` + `llm-incident-resume.js` | Same investigation, resumed in a second process from persisted state |

```bash
BASE_URL=http://127.0.0.1:8000/v1 MODEL=local-vllm node examples/llm-research-note.js
```

## Controlled experiments

A series of experiments testing whether structured multi-agent
deliberation produces more defensible reasoning than single-agent
analysis — on real incidents (AF447, the 2017 GitLab outage, CrowdStrike)
and one forward-looking architecture decision (ICU monitoring).

**Start here:** [`EXPERIMENTS.md`](EXPERIMENTS.md) — the full methodological
record: design, ground truth, results, and what each experiment taught.

| Directory | Experiment |
|---|---|
| `af447-experiment/` | Air France 447 — single-agent vs. deliberation, plus a 3-condition ablation (single / parallel / deliberation) isolating whether the framework structure adds value beyond just having more LLM calls |
| `gitlab-experiment/` | GitLab's 2017 database incident — single-agent vs. deliberation |
| `icu-architecture-experiment/` | A forward-looking architecture decision with no "memorized" answer — same 3-condition ablation |
| `crowdstrike-experiment/` | The 2024 CrowdStrike outage — a demonstration run, no control condition |
| `eval/` | Generic scorer (`score.js`) + `gold.json` rubric format used to score the experiments above against their ground truth — see `eval/README.md` |

Each experiment directory has its own `README.md` with the specific
hypothesis, ground truth source, and how to reproduce it.

## Generated artifacts are gitignored

Running the experiment scripts produces console logs, `*-output.json`
result dumps, and dated `*-v1.md`/`*-v1.txt` write-ups. These are
regenerable run artifacts, not source — they're excluded via `.gitignore`
(`examples/**/*-output.json`, `examples/**/*-v1.{txt,md}`,
`examples/experiments-*/`) rather than committed. If you re-run an
experiment, expect these files to appear locally and stay untracked.
