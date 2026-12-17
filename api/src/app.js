const express = require('express');
const { logger } = require('./config');
const { notFound, errorHandler } = require('./middleware/errors');
const { requireApiKey } = require('./middleware/apiKey');
const { rateLimit } = require('./middleware/rateLimit');

const app = express();

app.use(express.json());

app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    logger.info(
      { method: req.method, url: req.originalUrl, status: res.statusCode, ms },
      'request',
    );
  });
  next();
});

app.use('/health', require('./routes/health'));

app.use('/jobs', requireApiKey, rateLimit, require('./routes/jobs'));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
