'use strict';

const {
  createLLMAgent,
  createVerifierAgent,
  generateSynthesis,
  buildPrompt,
  buildRepairPrompt,
  buildVerifierPrompt,
  parseResponse,
  DEFAULT_MAX_SOURCE_CHARS,
  DEFAULT_MAX_TOTAL_SOURCE_CHARS,
  DEFAULT_TIMEOUT_MS,
} = require('./openai-compatible');

module.exports = {
  createLLMAgent,
  createVerifierAgent,
  generateSynthesis,
  buildPrompt,
  buildRepairPrompt,
  buildVerifierPrompt,
  parseResponse,
  DEFAULT_MAX_SOURCE_CHARS,
  DEFAULT_MAX_TOTAL_SOURCE_CHARS,
  DEFAULT_TIMEOUT_MS,
};
