'use strict';

const {
  createLLMAgent,
  createVerifierAgent,
  generateSynthesis,
  buildPrompt,
  buildVerifierPrompt,
  parseResponse,
} = require('./openai-compatible');

module.exports = {
  createLLMAgent,
  createVerifierAgent,
  generateSynthesis,
  buildPrompt,
  buildVerifierPrompt,
  parseResponse,
};
