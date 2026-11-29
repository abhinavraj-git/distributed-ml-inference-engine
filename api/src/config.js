const pino = require('pino');

const logger = pino();
const PORT = 3000;
const REQUIRED = ['DATABASE_URL', 'RABBITMQ_URL'];

function loadConfig() {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    logger.fatal({ missing }, `Missing required env vars: ${missing.join(', ')}`);
    process.exit(1);
  }
  return {
    databaseUrl: process.env.DATABASE_URL,
    rabbitmqUrl: process.env.RABBITMQ_URL,
    port: PORT,
  };
}

module.exports = { logger, loadConfig, PORT };
