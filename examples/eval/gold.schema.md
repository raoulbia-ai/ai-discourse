# `gold.json` Fixture Format

A `gold.json` file captures the ground-truth rubric for one incident/benchmark
(e.g. AF447, the GitLab 2017 outage, the ICU architecture problem), so it can
be scored against any number of experiment conditions with `score.js` instead
of a bespoke per-experiment script.

The ground truth itself should come from a citable public source (an official
investigation report, a vendor post-mortem) — `score.js` does not invent gold
standards, it only formalizes rubrics you've already extracted from one.

## Top-level fields

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | Short slug, e.g. `"af447"` |
| `title` | string | yes | Human-readable title |
| `source` | string | yes | Citation for the ground truth (report name/year) |
| `dimensions` | object | yes | Map of dimension letter → spec (see below). Exactly one dimension must have `scored_by: "keyword"` — that is the only dimension `score.js` computes automatically. |
| `factors` | array | yes | The rubric itself (see below) |

## `dimensions.<letter>`

| Field | Type | Required | Description |
|---|---|---|---|
| `label` | string | yes | e.g. `"Factor Identification"`, `"Causal Specificity"` |
| `scale` | `[min, max]` | yes | Point range, e.g. `[0, 2]` |
| `scored_by` | `"keyword" \| "manual" \| "llm_judge"` | yes | `"keyword"` is auto-scored by `score.js`. `"manual"`/`"llm_judge"` dimensions are not computed — `score.js` emits a blank scoring template for them instead. |
| `gate` | string | no | Scoring precondition, e.g. `"A>=1"` (only score this dimension if dimension A scored ≥1). Informational — enforced by whoever fills in the manual/judge score, not by `score.js`. |

## `factors[]`

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | Unique within the file, e.g. `"T1-1"`, `"K3"`, `"4"` |
| `factor` | string | yes | Human description of the factor |
| `keywords` | string[] | yes | Case-insensitive substrings; a factor is "found" in a condition's output if any keyword appears in the concatenated `summary`+`content` of its interventions |
| `tier` | number | no | Groups factors for subtotals (e.g. tier 1 = officially documented, tier 2 = inferential) |
| `category` | string | no | Alternative grouping label, used if `tier` is absent |
| `specificity_benchmark` | string | no | Prose description of what a high score on a manual dimension looks like for this factor — carried into the generated scoring template |

## Condition output files (scored against a gold.json)

`score.js` expects each condition file to be the same shape the framework's
example scripts already produce:

```json
{
  "condition": "A",            // or "run", or "label" — used to name the column
  "mode": "single-agent",
  "model": "...",
  "interventions": [
    { "summary": "...", "content": "..." }
  ],
  "metrics": {                  // optional — computed from interventions if absent
    "intervention_count": 1,
    "total_chars": 8450
  }
}
```

If `condition`/`run`/`label` is absent, the label is derived from the
filename (`condition-a-output.json` → `A`), falling back to a positional
index.

## Minimal example

```json
{
  "id": "example-incident",
  "title": "Example Incident",
  "source": "Example Corp public post-mortem (2024)",
  "dimensions": {
    "A": { "label": "Factor Identification", "scale": [0, 1], "scored_by": "keyword" }
  },
  "factors": [
    { "id": "1", "factor": "Root cause X", "keywords": ["keyword-one", "keyword-two"] }
  ]
}
```
