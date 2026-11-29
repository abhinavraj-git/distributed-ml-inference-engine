const { logger } = require('../config');

function notFound(req, res, next) {
  const err = new Error(`Not found: ${req.method} ${req.originalUrl}`);
  err.status = 404;
  next(err);
}

// Express 5 recognizes error handlers by their four-argument signature.
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }
  const isErrorStatus = (s) => Number.isInteger(s) && s >= 400 && s <= 599;
  const status = [err.status, err.statusCode].find(isErrorStatus) ?? 500;
  if (status >= 500) {
    logger.error({ err, status }, 'request failed');
  } else {
    logger.warn({ err, status }, err.message);
  }
  res.status(status).json({ error: status >= 500 ? 'Internal Server Error' : err.message });
}

module.exports = { notFound, errorHandler };
