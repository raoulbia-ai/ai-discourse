'use strict';

/**
 * Idempotency middleware for write routes.
 *
 * If the client sends an `Idempotency-Key` header, the first response for
 * that key is cached and replayed verbatim on any retry with the same key
 * — so a client retrying a timed-out POST (e.g. submitting an intervention)
 * cannot cause a duplicate write.
 *
 * Scope/limitation: the cache is process-local and in-memory — it does not
 * survive a process restart and is not shared across replicas. That's an
 * honest limitation for this framework's current single-process file-store
 * model, not a production-grade idempotency store. No key means no-op:
 * behavior is unchanged for clients that don't send the header.
 *
 * @param {{ ttlMs?: number }} [opts]
 */
function idempotency(opts = {}) {
  const ttlMs = opts.ttlMs || 24 * 3600000; // 24h default
  const cache = new Map(); // key -> { status, body, expiresAt }

  function sweep() {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt < now) cache.delete(key);
    }
  }

  return function (req, res, next) {
    const key = req.get('idempotency-key');
    if (!key) return next();

    sweep();
    const cached = cache.get(key);
    if (cached) {
      return res.status(cached.status).json(cached.body);
    }

    const originalJson = res.json.bind(res);
    res.json = (body) => {
      cache.set(key, { status: res.statusCode, body, expiresAt: Date.now() + ttlMs });
      return originalJson(body);
    };

    next();
  };
}

module.exports = { idempotency };
