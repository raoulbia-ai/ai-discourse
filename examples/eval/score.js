#!/usr/bin/env node
'use strict';

/**
 * Generic gold-standard scorer.
 *
 * Replaces the per-experiment score*.js scripts (af447, gitlab, icu) with a
 * single reusable one driven by a gold.json fixture (see gold.schema.md).
 *
 * Scores the one "keyword" dimension automatically. Any additional
 * manual/llm_judge dimensions are not computed — this script instead emits
 * a blank scoring template (markdown) so a human or an LLM judge can fill
 * them in, carrying forward each factor's specificity_benchmark text.
 *
 * Usage:
 *   node examples/eval/score.js <gold.json> <output1.json> [<output2.json> ...]
 *   node examples/eval/score.js <gold.json> <output1.json> ... --template-out <path.md>
 *
 * Example:
 *   node examples/eval/score.js \
 *     examples/af447-experiment/gold.json \
 *     examples/af447-experiment/ablation/condition-a-output.json \
 *     examples/af447-experiment/ablation/condition-b-output.json \
 *     examples/af447-experiment/ablation/condition-c-output.json
 */

const fs = require('fs');
const path = require('path');

/**
 * Load and validate a gold.json fixture.
 * @param {string} file
 * @returns {object}
 */
function loadGold(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`Gold fixture not found: ${file}`);
  }
  let gold;
  try {
    gold = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Gold fixture is not valid JSON: ${file}: ${e.message}`);
  }

  for (const field of ['id', 'title', 'source', 'dimensions', 'factors']) {
    if (gold[field] === undefined) {
      throw new Error(`Gold fixture ${file} is missing required field: "${field}"`);
    }
  }
  if (!Array.isArray(gold.factors) || gold.factors.length === 0) {
    throw new Error(`Gold fixture ${file}: "factors" must be a non-empty array`);
  }

  const keywordDims = Object.entries(gold.dimensions).filter(([, d]) => d.scored_by === 'keyword');
  if (keywordDims.length !== 1) {
    throw new Error(
      `Gold fixture ${file}: exactly one dimension must have scored_by: "keyword" ` +
      `(found ${keywordDims.length}). score.js only auto-scores one dimension; ` +
      `others are left as a manual/llm_judge template.`
    );
  }
  gold._keywordDimLetter = keywordDims[0][0];

  const ids = new Set();
  for (const factor of gold.factors) {
    for (const field of ['id', 'factor', 'keywords']) {
      if (factor[field] === undefined) {
        throw new Error(`Gold fixture ${file}: factor is missing required field "${field}": ${JSON.stringify(factor)}`);
      }
    }
    if (ids.has(factor.id)) {
      throw new Error(`Gold fixture ${file}: duplicate factor id "${factor.id}"`);
    }
    ids.add(factor.id);
  }

  return gold;
}

/**
 * Load a condition output file and derive its display label.
 * @param {string} file
 * @param {number} index - positional fallback
 */
function loadCondition(file, index) {
  if (!fs.existsSync(file)) {
    throw new Error(`Condition output not found: ${file}`);
  }
  let output;
  try {
    output = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Condition output is not valid JSON: ${file}: ${e.message}`);
  }
  if (!Array.isArray(output.interventions)) {
    throw new Error(`Condition output ${file} is missing an "interventions" array`);
  }

  const filenameMatch = path.basename(file).match(/^(?:condition|run)-([a-z0-9]+)-/i);
  const label = output.condition || output.run || output.label
    || (filenameMatch ? filenameMatch[1].toUpperCase() : null)
    || String.fromCharCode(65 + index); // A, B, C...

  const text = output.interventions
    .map(i => `${i.summary || ''} ${i.content || ''}`)
    .join(' ')
    .toLowerCase();

  const fallbackChars = output.interventions
    .reduce((sum, i) => sum + (i.summary || '').length + (i.content || '').length, 0);

  const metrics = {
    intervention_count: output.metrics?.intervention_count ?? output.interventions.length,
    total_chars: output.metrics?.total_chars ?? fallbackChars,
    challenges: output.metrics?.challenges,
    revisions: output.metrics?.revisions,
    discourse_health: output.metrics?.discourse_health,
  };

  return { file, label, output, text, metrics };
}

/**
 * Score one condition's text against the gold factors for the keyword dimension.
 */
function scoreKeywordDimension(gold, conditionText) {
  return gold.factors.map(factor => ({
    ...factor,
    found: factor.keywords.some(kw => conditionText.includes(kw.toLowerCase())),
  }));
}

function groupKey(factor) {
  if (factor.tier !== undefined) return `Tier ${factor.tier}`;
  if (factor.category !== undefined) return factor.category;
  return null;
}

function printReport(gold, conditions, scoresByLabel) {
  const letter = gold._keywordDimLetter;
  const dim = gold.dimensions[letter];
  const labels = conditions.map(c => c.label);
  const width = 90;

  console.log('\n' + '═'.repeat(width));
  console.log(`  ${gold.title}`);
  console.log('═'.repeat(width));
  console.log(`\n  Source: ${gold.source}`);
  console.log(`  Dimension scored automatically: ${letter} — ${dim.label} (scale ${dim.scale[0]}-${dim.scale[1]})`);

  const modelLine = conditions.find(c => c.output.model)?.output.model;
  if (modelLine) console.log(`  Model: ${modelLine}`);

  // ─── Cost metrics ───
  console.log('\n  COST METRICS\n');
  const baseChars = conditions[0].metrics.total_chars || 1;
  console.log(`  ${'Condition'.padEnd(24)} ${'Mode'.padEnd(18)} ${'Interventions'.padEnd(15)} ${'Characters'.padEnd(12)} Relative Cost`);
  console.log('  ' + '─'.repeat(width - 2));
  for (const c of conditions) {
    const relCost = (c.metrics.total_chars / baseChars).toFixed(1) + 'x';
    console.log(`  ${c.label.padEnd(24)} ${(c.output.mode || '').padEnd(18)} ${String(c.metrics.intervention_count).padEnd(15)} ${String(c.metrics.total_chars).padEnd(12)} ${relCost}`);
  }

  // ─── Factor table ───
  console.log(`\n  FACTOR IDENTIFICATION (${letter}: ${dim.label}, keyword matching)\n`);
  const hasGroup = gold.factors.some(f => groupKey(f) !== null);
  const header = `  ${'ID'.padEnd(6)} ${hasGroup ? 'Group'.padEnd(10) : ''}${'Factor'.padEnd(44)} ${labels.join('  ')}`;
  console.log(header);
  console.log('  ' + '─'.repeat(width - 2));

  for (const factor of gold.factors) {
    const marks = labels.map(label => (scoresByLabel[label].find(f => f.id === factor.id).found ? '✓' : '✗'));
    const group = hasGroup ? (groupKey(factor) || '').slice(0, 9).padEnd(10) : '';
    const divergent = new Set(marks).size > 1 ? '  ← divergent' : '';
    console.log(`  ${String(factor.id).padEnd(6)} ${group}${factor.factor.slice(0, 44).padEnd(44)} ${marks.join('  ')}${divergent}`);
  }

  // ─── Subtotals by group, if present ───
  console.log('  ' + '─'.repeat(width - 2));
  if (hasGroup) {
    const groups = [...new Set(gold.factors.map(groupKey))];
    for (const g of groups) {
      const groupFactors = gold.factors.filter(f => groupKey(f) === g);
      const totals = labels.map(label =>
        groupFactors.filter(f => scoresByLabel[label].find(s => s.id === f.id).found).length
      );
      console.log(`  ${''.padEnd(6)} ${(g || '').slice(0, 9).padEnd(10)}${'subtotal'.padEnd(44)} ${totals.join('  ')}  /${groupFactors.length}`);
    }
  }
  const grandTotals = labels.map(label => scoresByLabel[label].filter(f => f.found).length);
  console.log(`  ${''.padEnd(6)} ${hasGroup ? ''.padEnd(10) : ''}${'TOTAL'.padEnd(44)} ${grandTotals.join('  ')}  /${gold.factors.length}`);

  // ─── Other dimensions — not auto-scored ───
  const otherDims = Object.entries(gold.dimensions).filter(([l]) => l !== letter);
  if (otherDims.length > 0) {
    console.log('\n  OTHER DIMENSIONS (not auto-scored — see generated template)\n');
    for (const [l, d] of otherDims) {
      console.log(`  ${l}: ${d.label} (scale ${d.scale[0]}-${d.scale[1]}, scored_by: ${d.scored_by}${d.gate ? `, gate: ${d.gate}` : ''})`);
    }
  }

  console.log('\n  Note: keyword matching measures factor coverage only.');
  console.log('  Causal specificity / other dimensions require manual or LLM-judge scoring.\n');
}

/**
 * Build a blank markdown scoring template for every non-keyword dimension.
 */
function buildTemplate(gold, conditions) {
  const letter = gold._keywordDimLetter;
  const otherDims = Object.entries(gold.dimensions).filter(([l]) => l !== letter);
  if (otherDims.length === 0) return null;

  const lines = [];
  lines.push(`# Scoring Template — ${gold.title}`);
  lines.push('');
  lines.push(`Source: ${gold.source}`);
  lines.push('');
  lines.push(`Dimension ${letter} (${gold.dimensions[letter].label}) is scored automatically — see score.js output.`);
  lines.push('Fill in the dimensions below (manual or LLM-judge).');
  lines.push('');

  for (const [l, d] of otherDims) {
    lines.push(`## Dimension ${l}: ${d.label} (scale ${d.scale[0]}-${d.scale[1]}${d.gate ? `, gate: ${d.gate}` : ''})`);
    lines.push('');
    const header = `| Factor | ${conditions.map(c => c.label).join(' | ')} |`;
    lines.push(header);
    lines.push(`|---|${conditions.map(() => '---').join('|')}|`);
    for (const factor of gold.factors) {
      lines.push(`| ${factor.id}: ${factor.factor} | ${conditions.map(() => ' ').join(' | ')} |`);
    }
    lines.push('');
    lines.push('### Specificity benchmarks');
    lines.push('');
    for (const factor of gold.factors) {
      if (factor.specificity_benchmark) {
        lines.push(`- **${factor.id}**: ${factor.specificity_benchmark}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const templateOutIdx = args.indexOf('--template-out');
  let templateOutPath = null;
  if (templateOutIdx !== -1) {
    templateOutPath = args[templateOutIdx + 1];
    args.splice(templateOutIdx, 2);
  }

  if (args.length < 2) {
    console.error('Usage: node examples/eval/score.js <gold.json> <output1.json> [<output2.json> ...] [--template-out <path>]');
    process.exit(1);
  }

  const [goldPath, ...outputPaths] = args;

  let gold, conditions;
  try {
    gold = loadGold(goldPath);
    conditions = outputPaths.map((file, i) => loadCondition(file, i));
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }

  const scoresByLabel = {};
  for (const c of conditions) {
    scoresByLabel[c.label] = scoreKeywordDimension(gold, c.text);
  }

  printReport(gold, conditions, scoresByLabel);

  const template = buildTemplate(gold, conditions);
  if (template && templateOutPath) {
    fs.writeFileSync(templateOutPath, template);
    console.log(`  Scoring template written to: ${templateOutPath}\n`);
  } else if (template) {
    console.log('  Tip: pass --template-out <path.md> to generate a blank scoring template for the other dimensions.\n');
  }
}

main();

module.exports = { loadGold, loadCondition, scoreKeywordDimension, buildTemplate };
