// Checked against the installed ioredis 6.2.0 (README, built/*.d.ts, built/Redis.js):
// - multi().exec() resolves to [[err, value], ...], or null when the transaction is aborted.
// - enableOfflineQueue defaults to true: a command sent before `ready` waits in the
//   offline queue instead of failing, so the first request after startup is counted.
// - commandTimeout is armed in sendCommand before the readiness check, so it also covers
//   commands waiting in the offline queue; maxRetriesPerRequest rejects queued commands
//   after that many failed reconnects. Together they bound every wait.
const Redis = require('ioredis');
const { logger, parseRateLimit } = require('../config');

let client = null;

function getClient() {
  if (client === null) {
    client = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      connectTimeout: 2000,
    });
    // Connection errors surface per request as one warning; never crash or flood the log.
    client.on('error', () => {});
  }
  return client;
}

function windowFor(now) {
  return {
    minute: Math.floor(now / 60000),
    retryAfter: Math.ceil((60000 - (now % 60000)) / 1000),
  };
}

// Never log the API key, the rl: key, the URL, err.message or the whole err.
function createRateLimiter({ getClient: clientFor, getLimit, now = Date.now }) {
  return async function rateLimit(req, res, next) {
    const { minute, retryAfter } = windowFor(now());
    const key = `rl:${req.apiKey}:${minute}`;
    let count;
    try {
      // INCR and EXPIRE in one MULTI, so every key gets a TTL.
      const results = await clientFor().multi().incr(key).expire(key, 60).exec();
      if (results === null) {
        throw Object.assign(new Error('transaction aborted'), { name: 'AbortError' });
      }
      const failed = results.find(([err]) => err);
      if (failed) {
        throw failed[0];
      }
      count = results[0][1];
    } catch (err) {
      logger.warn({ name: err.name, code: err.code }, 'rate limiter unavailable, allowing request');
      return next();
    }
    if (count > getLimit()) {
      res.set('Retry-After', String(retryAfter));
      const err = new Error('Rate limit exceeded');
      err.status = 429;
      return next(err);
    }
    next();
  };
}

const rateLimit = createRateLimiter({
  getClient,
  getLimit: () => parseRateLimit(process.env.RATE_LIMIT_PER_MIN),
});

async function close() {
  const c = client;
  client = null;
  if (!c) return;
  try {
    await c.quit();
  } catch {
    c.disconnect();
  }
}

module.exports = { rateLimit, createRateLimiter, windowFor, close };
