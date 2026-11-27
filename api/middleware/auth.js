'use strict';

/**
 * API key authentication middleware.
 *
 * Opt-in: only enforced when an API key is configured. This keeps local/dev
 * usage (and the existing test suite) working with zero setup, while giving
 * any deployment that sets an API key a real gate instead of relying solely
 * on SECURITY.md's "don't expose this publicly" note.
 *
 * Accepts the key via:
 *   Authorization: Bearer <key>
 *   X-API-Key: <key>
 *
 * @param {string|undefined} apiKey - expected key; if falsy, middleware is a no-op.
 */
function apiKeyAuth(apiKey) {
  return function (req, res, next) {
    if (!apiKey) return next(); // auth not configured — unchanged behavior

    const header = req.get('authorization') || '';
    const bearerMatch = header.match(/^Bearer\s+(.+)$/i);
    const provided = bearerMatch ? bearerMatch[1] : req.get('x-api-key');

    if (!provided || provided !== apiKey) {
      return res.status(401).json({ error: 'Unauthorized — missing or invalid API key' });
    }

    next();
  };
}

module.exports = { apiKeyAuth };
