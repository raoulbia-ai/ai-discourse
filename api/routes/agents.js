'use strict';

const express = require('express');

/**
 * Agent role routes — declared agent roles ("agent cards"): capabilities,
 * intervention rights, and reputation. See core/agents/agent-role.schema.json.
 * @param {import('../../core').createInstitution} inst
 */
function agentsRoutes(inst) {
  const router = express.Router();

  // List all declared roles
  router.get('/roles', (req, res) => {
    try {
      res.json(inst.agentRoles.list());
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // Get a single agent's role
  router.get('/roles/:id', (req, res) => {
    try {
      const role = inst.agentRoles.get(req.params.id);
      if (!role) return res.status(404).json({ error: 'No role registered for this agent' });
      res.json(role);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // Register (or replace) an agent's role
  router.post('/roles', (req, res) => {
    try {
      const role = inst.agentRoles.register(req.body);
      res.status(201).json(role);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Update an agent's reputation metrics
  router.post('/roles/:id/reputation', (req, res) => {
    try {
      const role = inst.agentRoles.updateReputation(req.params.id, req.body);
      res.json(role);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  return router;
}

module.exports = agentsRoutes;
