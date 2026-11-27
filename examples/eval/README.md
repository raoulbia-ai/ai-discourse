# Generic Gold-Standard Scoring

`score.js` scores any number of experiment condition outputs against a
`gold.json` fixture (see `gold.schema.md`). It replaces the per-experiment
`score*.js` scripts with one reusable tool.

## Usage

```bash
node examples/eval/score.js <gold.json> <output1.json> [<output2.json> ...]
```

Add `--template-out <path.md>` to also generate a blank markdown scoring
sheet for any dimension that isn't keyword-scored (e.g. causal specificity),
pre-filled with each factor's `specificity_benchmark` text.

## Existing fixtures

| Fixture | Incident | Conditions |
|---|---|---|
| `examples/af447-experiment/gold.json` | AF447 (BEA report) | `ablation/condition-{a,b,c}-output.json` |
| `examples/gitlab-experiment/gold.json` | GitLab 2017 outage | `run-{a,b}-output.json` |
| `examples/icu-architecture-experiment/gold.json` | ICU architecture problem | `condition-{a,b,c}-output.json` |

Example:

```bash
node examples/eval/score.js \
  examples/af447-experiment/gold.json \
  examples/af447-experiment/ablation/condition-a-output.json \
  examples/af447-experiment/ablation/condition-b-output.json \
  examples/af447-experiment/ablation/condition-c-output.json \
  --template-out examples/af447-experiment/ablation/dimension-b-template.md
```

## Adding a new incident

1. Find ground truth from a citable public source (investigation report,
   post-mortem).
2. Write `gold.json` per `gold.schema.md` — one keyword-scored dimension is
   required; any others (specificity, epistemic honesty, etc.) are left for
   manual or LLM-judge scoring via the generated template.
3. Run your experiment conditions, save each as `*-output.json` with an
   `interventions` array (the framework's example scripts already produce
   this shape).
4. Run `score.js` against the fixture and the outputs.

## Scope

`score.js` only auto-scores the keyword dimension. It does not run an LLM
judge itself — that is a separate, deliberate step (see the main framework
review notes on why capability benchmarks shouldn't silently consume tokens
as part of routine scoring).
