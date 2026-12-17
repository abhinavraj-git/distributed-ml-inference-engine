const { logger, loadConfig } = require('./config');

const config = loadConfig();
const app = require('./app');
const publisher = require('./queue/publisher');
const sweeper = require('./jobs/sweeper');
const rateLimit = require('./middleware/rateLimit');

const FORCE_EXIT_MS = 8000;

let server = null;
let shuttingDown = false;

function closeServer() {
  return new Promise((resolve, reject) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeIdleConnections();
  });
}

// Never log err.message, the whole err or a URL: they may carry credentials.
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutdown started');

  const force = setTimeout(() => {
    logger.fatal('shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_MS);
  force.unref();

  const steps = [
    ['http', closeServer],
    ['sweeper', () => sweeper.stop()],
    ['rabbitmq', () => publisher.close()],
    ['redis', () => rateLimit.close()],
    // Required here, not at the top: src/db.js throws on load without DATABASE_URL.
    ['prisma', () => require('./db').$disconnect()],
  ];

  let failed = false;
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (err) {
      failed = true;
      logger.error({ step, name: err?.name, code: err?.code }, 'shutdown step failed');
    }
  }

  logger.info('shutdown complete');
  process.exit(failed ? 1 : 0);
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

async function main() {
  try {
    await publisher.init();
  } catch (err) {
    // Never log the URL or err.message: either may carry the credentials.
    logger.fatal({ name: err.name, code: err.code }, 'publisher init failed');
    process.exit(1);
  }

  sweeper.start();

  server = app.listen(config.port, (err) => {
    if (err) {
      logger.fatal({ err }, 'listen failed');
      process.exit(1);
    }
    logger.info({ port: config.port }, `API listening on port ${config.port}`);
  });
}

main().catch((err) => {
  logger.fatal({ name: err?.name, code: err?.code }, 'fatal error');
  process.exit(1);
});
