'use strict';

const {
  createLLMAgent,
  createVerifierAgent,
  generateSynthesis,
  buildPrompt,
  buildVerifierPrompt,
  parseResponse,
  DEFAULT_MAX_SOURCE_CHARS,
  DEFAULT_MAX_TOTAL_SOURCE_CHARS,
} = require('./openai-compatible');

module.exports = {
  createLLMAgent,
  createVerifierAgent,
  generateSynthesis,
  buildPrompt,
  buildVerifierPrompt,
  parseResponse,
  DEFAULT_MAX_SOURCE_CHARS,
  DEFAULT_MAX_TOTAL_SOURCE_CHARS,
};
