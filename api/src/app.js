const express = require('express');
const { logger } = require('./config');
const { notFound, errorHandler } = require('./middleware/errors');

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

// TEMPORARY dev stub until f7-1 (API keys): every request acts as key "dev".
app.use((req, res, next) => { req.apiKey = 'dev'; next(); });

app.use('/jobs', require('./routes/jobs'));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
