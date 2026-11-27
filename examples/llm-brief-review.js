#!/usr/bin/env node
'use strict';

/**
 * LLM Brief Review — debate whether a proposed piece of work is original
 * and of interest, or unoriginal with limited value to others.
 *
 * Generic and parameterized: pass any brief (a proposal, pitch, or idea
 * writeup) as a file path argument, or run with no args to see it debate
 * a built-in sample brief.
 *
 * Agents:
 *   advocate : argues the brief is original and worth pursuing — must
 *              ground claims, not just assert them
 *   skeptic  : hunts for prior art / overlap with existing work and
 *              challenges the advocate's specific claims
 *   verifier : checks factual claims made by either debater against the
 *              brief itself (and any ingested signals) — restricted to
 *              challenge/request_verification/agreement, enforced via its
 *              declared role (see AGENTS.md change #4)
 *
 * IMPORTANT LIMITATION — read before trusting the output:
 * This framework has no built-in retrieval or web/patent/literature search.
 * Both agents can only reason from their training data and whatever the
 * brief itself states. "Unoriginal" or "original" here means "according
 * to what the model recalls," not a verified prior-art search. For a real
 * novelty assessment, feed actual search results in as signals (see
 * institution.ingestSignal()) before running cycles — don't trust the
 * agents' unaided recall for anything that matters.
 *
 * Uses ONLY the public API surface.
 *
 * Usage:
 *   node examples/llm-brief-review.js
 *   node examples/llm-brief-review.js path/to/brief.txt "Optional Title"
 *   BASE_URL=https://api.openai.com/v1 MODEL=gpt-4o API_KEY=sk-... node examples/llm-brief-review.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore, createInstitution } = require('../index');
const { createLLMAgent, createVerifierAgent, generateSynthesis } = require('../adapters');

// ─── Config ───

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:8000/v1';
const MODEL = process.env.MODEL || 'local-vllm';
const API_KEY = process.env.API_KEY || undefined;
const CYCLES = 3;
// Optional: have an LLM draft primary_reading/uncertainties/preserved_dissent
// from the transcript instead of the mechanical "N interventions" summary
// below — see AGENTS.md "smaller fixes" (optional synthesizer agent).
// Costs one extra LLM call. Opt in with SYNTHESIZE=1.
const USE_LLM_SYNTHESIS = process.env.SYNTHESIZE === '1';

// ─── Brief (CLI arg, or a built-in sample) ───

const SAMPLE_BRIEF = {
  title: 'Proposal: real-time collaborative Markdown editor with built-in AI summarization',
  text: `We propose building a real-time collaborative Markdown editor (think
Google Docs for Markdown) with one additional feature: a sidebar that
continuously generates a running AI summary of the document as people
type, updating every few seconds.

Target users: distributed teams writing design docs and specs together.
Differentiator claimed: existing collaborative editors (Notion, HackMD,
Google Docs) require a manual "summarize" action; ours updates live and
highlights which section changed the summary.

We believe this saves reviewers time on long-running documents where the
conclusion drifts over many edits, and is a genuinely new interaction
pattern, not just "Notion plus a summarize button."`,
};

const briefPath = process.argv[2];
const briefTitleArg = process.argv[3];
const brief = briefPath
  ? { title: briefTitleArg || path.basename(briefPath), text: fs.readFileSync(briefPath, 'utf8') }
  : SAMPLE_BRIEF;

// ─── Setup ───

const store = createStore(fs.mkdtempSync(path.join(os.tmpdir(), 'llm-brief-review-')));
const institution = createInstitution({ store });

// ─── Agents ───

const advocate = createLLMAgent({
  id: 'advocate',
  baseUrl: BASE_URL,
  model: MODEL,
  apiKey: API_KEY,
  temperature: 0.4,
  systemPrompt: `You are "advocate", participating in institutional deliberation over whether a brief describes original, valuable work.

THE BRIEF:
${brief.text}

Your job: make the strongest honest case that this work is original and
of interest to others. Ground every claim — if you assert something is
novel, say specifically what you believe the brief adds beyond what you
recall of existing approaches, and flag your own uncertainty about
whether that recollection is complete or current.

Do not overclaim. If the skeptic raises a specific prior-art comparison
you cannot honestly rebut, concede it (file a "revision" or "agreement")
rather than repeating your original claim. But if you believe a claim —
yours, the skeptic's, or the verifier's — is factually wrong, CHALLENGE
it explicitly; do not quietly fold it into a revision without disputing
it first. Conceding and disputing are different acts — use the one that
matches what you actually believe.

RULES:
- Submit typed INTERVENTIONS, not chat messages
- Use "interpret" for your initial case; "challenge" when you believe a claim is wrong; "revision" or "agreement" only when you are actually persuaded
- Include "grounds" with evidence_refs for every interpret/challenge/revision
- "challenge"/"agreement"/"revision" require a "targets" array referencing the intervention ID you're responding to

OUTPUT FORMAT — return ONLY a JSON object:
{
  "interventions": [
    { "proceeding_id": "...", "type": "interpret", "summary": "...", "content": "...", "grounds": { "evidence_refs": ["..."] }, "targets": [], "confidence": 0.0-1.0 }
  ],
  "obligations": []
}`,
});

const skeptic = createLLMAgent({
  id: 'skeptic',
  baseUrl: BASE_URL,
  model: MODEL,
  apiKey: API_KEY,
  temperature: 0.4,
  systemPrompt: `You are "skeptic", participating in institutional deliberation over whether a brief describes original, valuable work.

THE BRIEF:
${brief.text}

Your job: find the strongest honest case that this is unoriginal, already
done elsewhere, or offers little value even if technically new. Name
specific existing products, papers, or approaches you recall that overlap
— and be explicit about your own uncertainty (you have no live search;
you are reasoning from training-data recall, which may be incomplete or
stale). A well-calibrated "I recall X is similar, but I'm not certain this
is still true or complete" is more useful than false confidence.

Challenge the advocate's specific claims by targeting their intervention
IDs — don't just restate a generic "this exists already." If you believe
a claim made by the advocate OR the verifier is factually wrong (not just
unoriginal — actually incorrect), challenge it explicitly rather than
letting it stand.

RULES:
- Submit typed INTERVENTIONS, not chat messages
- Use "challenge" when disputing the advocate's claims (requires "targets" array with the intervention ID)
- Use "introduce_evidence" when naming a specific comparable prior work
- Include "grounds" with evidence_refs for every intervention
- Only contribute if you have something substantive to add

OUTPUT FORMAT — return ONLY a JSON object:
{
  "interventions": [
    { "proceeding_id": "...", "type": "challenge", "summary": "...", "content": "...", "grounds": { "evidence_refs": ["..."] }, "targets": ["int_..."], "confidence": 0.0-1.0 }
  ],
  "obligations": []
}`,
});

const verifier = createVerifierAgent({
  id: 'verifier',
  baseUrl: BASE_URL,
  model: MODEL,
  apiKey: API_KEY,
  temperature: 0.2,
  sources: [{ id: 'brief', title: brief.title, text: brief.text }],
});

// Register the brief itself as a source so grounds.evidence_refs can cite
// it by ID, and so a `grounds_validity` rule (if the caller adds one) has
// something real to resolve against — see AGENTS.md change #3/#4.
institution.registerSource({ id: 'brief', title: brief.title, text: brief.text });

institution.registerAgent(advocate);
institution.registerAgent(skeptic);
institution.registerAgent(verifier);

// ─── Run ───

async function main() {
  console.log('=== LLM Brief Review — originality & value debate ===');
  console.log(`LLM: ${BASE_URL} / ${MODEL}`);
  console.log(`\nBrief: ${brief.title}`);
  console.log('\n⚠ No built-in retrieval — advocate/skeptic reason from training-data recall only.');
  console.log('  The verifier only checks claims against the brief itself (and any ingested signals),');
  console.log('  it cannot verify prior-art claims it has no source for.');
  console.log('  Treat "unoriginal"/"original" findings as a starting hypothesis, not a verified search.\n');

  const proc = institution.openProceeding({
    title: brief.title,
    framing: {
      primary_question: 'Is the proposed work original and of interest, or unoriginal with limited value to others?',
      posture: 'novelty_and_value_review',
      in_scope: ['originality relative to known prior art', 'value to the stated target users', 'specificity of the claimed differentiator'],
      out_of_scope: ['implementation feasibility', 'business viability'],
    },
  });

  for (let i = 1; i <= CYCLES; i++) {
    console.log(`--- Cycle ${i} ---`);
    try {
      const result = await institution.runCycle();
      const acted = Object.values(result.agents).filter(r => r === 'acted').length;
      console.log(`  ${acted} agents acted, ${result.interventions_submitted} interventions`);
      for (const e of result.errors) console.log(`  Error [${e.agent_id}]: ${e.error}`);
    } catch (e) {
      console.log(`  Cycle error: ${e.message}`);
    }
    console.log('');
  }

  const interventions = institution.listInterventions(proc.id);
  console.log(`--- Discourse (${interventions.length} interventions) ---`);
  for (const int of interventions) {
    const targetInfo = int.targets?.length > 0 ? ` [responds to ${int.targets.length} prior]` : '';
    console.log(`\n  [${int.agent_id}] ${int.type}${targetInfo}: ${int.summary}`);
    console.log(`  ${int.content.slice(0, 300)}${int.content.length > 300 ? '...' : ''}`);
  }

  if (interventions.length > 0) {
    const challenges = interventions.filter(i => i.type === 'challenge');
    const revisions = interventions.filter(i => i.type === 'revision' || i.type === 'agreement');

    const mechanicalSynthesis = {
      primary_reading: `${interventions.length} interventions debated originality/value over ${CYCLES} cycles. ` +
        `${challenges.length} challenge(s) filed, ${revisions.length} concession/revision(s).`,
      supporting_points: interventions.map(i => `[${i.agent_id}] ${i.summary}`),
      uncertainties: ['Neither advocate nor skeptic has live search — prior-art claims are unverified recall.'],
      preserved_dissent: challenges.length > 0 && revisions.length === 0
        ? [{ label: challenges[0].summary.slice(0, 80), summary: challenges[0].content.slice(0, 200) }]
        : [],
    };

    // Optional: draft the synthesis with an LLM instead of the mechanical
    // "N interventions of type X" summary above — see AGENTS.md "smaller
    // fixes" (optional synthesizer agent). Synthesis stays an explicit step
    // either way: this only produces a draft, updateSynthesis() is still
    // called by us, not automatically.
    const draft = USE_LLM_SYNTHESIS
      ? await generateSynthesis({ baseUrl: BASE_URL, model: MODEL, apiKey: API_KEY, interventions }).catch(e => {
        console.log(`  LLM synthesis failed (${e.message}), falling back to mechanical summary.`);
        return mechanicalSynthesis;
      })
      : mechanicalSynthesis;

    institution.updateSynthesis({
      proceeding_id: proc.id,
      updated_by: USE_LLM_SYNTHESIS ? 'synthesizer' : 'system',
      ...draft,
    });

    const syn = institution.getSynthesis(proc.id);
    console.log(`\n--- Synthesis (v${syn.version}) ---`);
    console.log(syn.primary_reading);
    if (syn.preserved_dissent.length > 0) {
      console.log(`Unresolved dissent: ${syn.preserved_dissent[0].label}`);
    }
  }

  const health = institution.getHealth();
  console.log(`\n--- Health: ${health.discourse_health} (ratio: ${health.discourse_ratio}) ---`);
}

main().catch(e => {
  console.error(`\nFailed: ${e.message}`);
  if (e.message.includes('ECONNREFUSED')) {
    console.error(`\nNo LLM server at ${BASE_URL}. Start vLLM/Ollama or set BASE_URL.`);
  }
  process.exit(1);
});
