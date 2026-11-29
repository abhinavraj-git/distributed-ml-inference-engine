const { logger, loadConfig } = require('./config');

const config = loadConfig();
const app = require('./app');

app.listen(config.port, (err) => {
  if (err) {
    logger.fatal({ err }, 'listen failed');
    process.exit(1);
  }
  logger.info({ port: config.port }, `API listening on port ${config.port}`);
});
