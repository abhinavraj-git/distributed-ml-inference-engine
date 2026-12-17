const { parseApiKeys } = require('../config');

// Keys are read on each request, so an empty API_KEYS rejects everything.
// Missing and unknown keys share one message; the key is never echoed or logged.
function requireApiKey(req, res, next) {
  const keys = parseApiKeys(process.env.API_KEYS);
  const key = req.get('X-API-Key');
  if (!key || !keys.includes(key)) {
    const err = new Error('Invalid or missing API key');
    err.status = 401;
    return next(err);
  }
  req.apiKey = key;
  next();
}

module.exports = { requireApiKey };
