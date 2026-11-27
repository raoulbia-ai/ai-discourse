'use strict';

/**
 * Discourse Health — analyzes quality of discourse across proceedings.
 * Detects: stalled proceedings, echo chambers, orphan hypotheses,
 * early agreement, and model diversity.
 */

const DISCOURSE_TYPES = new Set(['interpret', 'challenge', 'agreement', 'revision', 'introduce_evidence']);
const ENGAGEMENT_TYPES = new Set(['challenge', 'agreement', 'revision']);

// Default threshold for early_agreement's ratio check — revisions+agreements
// outnumbering challenges by this much (or more) is flagged. Settable per
// institution via addRule({ category: 'discourse_health_policy',
// enforcement: { early_agreement_ratio: N } }).
const DEFAULT_EARLY_AGREEMENT_RATIO = 3;

class DiscourseHealth {
  constructor(store) {
    this.store = store;
  }

  _earlyAgreementRatio() {
    const rule = this.store.getRules().find(r => r.category === 'discourse_health_policy');
    const configured = rule?.enforcement?.early_agreement_ratio;
    return typeof configured === 'number' ? configured : DEFAULT_EARLY_AGREEMENT_RATIO;
  }

  /**
   * Detect early agreement in a proceeding — discourse that converges into
   * agreement/revision without being contested. Unlike echo_chambers
   * (agreement with zero challenge AND zero revision), this also catches
   * the case the real debate run surfaced: agents revising/conceding
   * repeatedly after only one (or zero) genuine challenges — see
   * AGENTS.md change #5.
   *
   * @returns {string[]} human-readable reasons, empty if nothing flagged
   */
  _detectEarlyAgreement(msgs, ratioThreshold) {
    const reasons = [];
    const challenges = msgs.filter(m => m.type === 'challenge');
    const revisions = msgs.filter(m => m.type === 'revision');
    const agreements = msgs.filter(m => m.type === 'agreement');
    const yielded = revisions.length + agreements.length;

    if (yielded > 0) {
      const ratio = challenges.length > 0 ? yielded / challenges.length : Infinity;
      if (ratio >= ratioThreshold) {
        reasons.push(
          `revisions+agreements (${yielded}) outnumber challenges (${challenges.length}) ` +
          `by ${ratio === Infinity ? 'all' : ratio.toFixed(1) + ':1'} — convergence with little contest`
        );
      }
    }

    const challengeIds = new Set(challenges.map(c => c.id));
    const unchallengedRevisions = revisions.filter(r => !(r.targets || []).some(t => challengeIds.has(t)));
    for (const r of unchallengedRevisions) {
      reasons.push(`revision ${r.id} by "${r.agent_id}" was filed with no challenge in its targets chain`);
    }

    return reasons;
  }

  analyzeHealth() {
    const interventions = this.store.readInterventions();
    const discourse = interventions.filter(i => DISCOURSE_TYPES.has(i.type));
    const total = discourse.length;

    const engagements = discourse.filter(i => ENGAGEMENT_TYPES.has(i.type)).length;
    const discourseRatio = total > 0 ? +(engagements / total).toFixed(3) : 0;

    const byProceeding = {};
    for (const msg of discourse) {
      if (!msg.proceeding_id) continue;
      if (!byProceeding[msg.proceeding_id]) byProceeding[msg.proceeding_id] = [];
      byProceeding[msg.proceeding_id].push(msg);
    }

    const stalledProceedings = [];
    const echoChambers = [];
    const orphanHypotheses = [];
    const earlyAgreement = [];
    const ratioThreshold = this._earlyAgreementRatio();

    for (const [procId, msgs] of Object.entries(byProceeding)) {
      const types = new Set(msgs.map(m => m.type));
      const hasEngagement = types.has('challenge') || types.has('revision');

      if (!hasEngagement && !types.has('agreement') && (types.has('interpret') || types.has('introduce_evidence'))) {
        stalledProceedings.push(procId);
      }

      if (types.has('agreement') && !types.has('challenge') && !types.has('revision')) {
        echoChambers.push(procId);
      }

      const hypotheses = msgs.filter(m => m.type === 'interpret');
      for (const h of hypotheses) {
        const responses = msgs.filter(m =>
          ENGAGEMENT_TYPES.has(m.type) &&
          new Date(m.created_at) > new Date(h.created_at)
        );
        if (responses.length === 0) {
          orphanHypotheses.push({
            proceeding_id: procId,
            agent_id: h.agent_id,
            summary: (h.summary || '').slice(0, 100),
          });
        }
      }

      const earlyReasons = this._detectEarlyAgreement(msgs, ratioThreshold);
      if (earlyReasons.length > 0) {
        earlyAgreement.push({ proceeding_id: procId, reasons: earlyReasons });
      }
    }

    // Model diversity — see AGENTS.md change #7: all debating agents
    // sharing one model share its blind spots; no one catches the other's
    // errors. Reports distinct models per proceeding and flags proceedings
    // where >1 agent contributed but every one of them used the same model.
    const modelsByProceeding = {};
    const agentsByProceeding = {};
    for (const msg of discourse) {
      if (!msg.proceeding_id) continue;
      if (!agentsByProceeding[msg.proceeding_id]) agentsByProceeding[msg.proceeding_id] = new Set();
      agentsByProceeding[msg.proceeding_id].add(msg.agent_id);
      if (!msg.model) continue;
      if (!modelsByProceeding[msg.proceeding_id]) modelsByProceeding[msg.proceeding_id] = new Set();
      modelsByProceeding[msg.proceeding_id].add(msg.model);
    }
    const modelDiversity = {};
    const sameModelWarnings = [];
    for (const [procId, models] of Object.entries(modelsByProceeding)) {
      modelDiversity[procId] = [...models];
      const agentCount = agentsByProceeding[procId]?.size || 0;
      if (models.size === 1 && agentCount > 1) {
        sameModelWarnings.push({ proceeding_id: procId, model: [...models][0], agent_count: agentCount });
      }
    }

    const proceedingCount = Object.keys(byProceeding).length;

    return {
      total_discourse: total,
      engagement_count: engagements,
      discourse_ratio: discourseRatio,
      discourse_health: discourseRatio >= 0.3 ? 'healthy' : discourseRatio >= 0.15 ? 'weak' : 'very_weak',
      proceeding_count: proceedingCount,
      stalled_proceedings: stalledProceedings,
      echo_chambers: echoChambers,
      orphan_hypotheses: orphanHypotheses.slice(0, 10),
      early_agreement: earlyAgreement,
      model_diversity: modelDiversity,
      same_model_warnings: sameModelWarnings,
    };
  }
}

module.exports = { DiscourseHealth };
