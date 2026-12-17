const pino = require('pino');

const logger = pino();
const PORT = 3000;
const REQUIRED = ['DATABASE_URL', 'RABBITMQ_URL'];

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
  return {
    databaseUrl: process.env.DATABASE_URL,
    rabbitmqUrl: process.env.RABBITMQ_URL,
    port: PORT,
    apiKeys,
  };
}

module.exports = { logger, loadConfig, parseApiKeys, PORT };
