const { logger, loadConfig } = require('./config');

const config = loadConfig();
const app = require('./app');
const publisher = require('./queue/publisher');

async function main() {
  try {
    await publisher.init();
  } catch (err) {
    // Never log the URL or err.message: either may carry the credentials.
    logger.fatal({ name: err.name, code: err.code }, 'publisher init failed');
    process.exit(1);
  }

  app.listen(config.port, (err) => {
    if (err) {
      logger.fatal({ err }, 'listen failed');
      process.exit(1);
    }
    logger.info({ port: config.port }, `API listening on port ${config.port}`);
  });
}

main();
