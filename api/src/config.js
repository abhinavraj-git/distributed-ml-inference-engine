const pino = require('pino');

const logger = pino();
const PORT = 3000;
const REQUIRED = ['DATABASE_URL', 'RABBITMQ_URL', 'REDIS_URL'];

// A positive whole number, or null for anything else (0, negatives, decimals, empty).
function parsePositiveInt(raw) {
  const text = String(raw ?? '').trim();
  return /^[1-9]\d*$/.test(text) ? Number(text) : null;
}

const parseRateLimit = parsePositiveInt;

// Comma-separated keys; entries are trimmed and empty entries are dropped.
function parseApiKeys(raw) {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

function loadConfig() {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    logger.fatal({ missing }, `Missing required env vars: ${missing.join(', ')}`);
    process.exit(1);
  }
  // No keys means no auth: refuse to start. Never log the key values.
  const apiKeys = parseApiKeys(process.env.API_KEYS);
  if (apiKeys.length === 0) {
    logger.fatal('API_KEYS has no keys');
    process.exit(1);
  }
  const rateLimitPerMin = parseRateLimit(process.env.RATE_LIMIT_PER_MIN);
  if (rateLimitPerMin === null) {
    logger.fatal('RATE_LIMIT_PER_MIN must be a positive whole number');
    process.exit(1);
  }
  const maxQueueDepth = parsePositiveInt(process.env.MAX_QUEUE_DEPTH);
  if (maxQueueDepth === null) {
    logger.fatal('MAX_QUEUE_DEPTH must be a positive whole number');
    process.exit(1);
  }
  return {
    databaseUrl: process.env.DATABASE_URL,
    rabbitmqUrl: process.env.RABBITMQ_URL,
    redisUrl: process.env.REDIS_URL,
    port: PORT,
    apiKeys,
    rateLimitPerMin,
    maxQueueDepth,
  };
}

module.exports = { logger, loadConfig, parseApiKeys, parsePositiveInt, parseRateLimit, PORT };
