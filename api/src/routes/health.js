const express = require('express');
const Redis = require('ioredis');
const { logger } = require('../config');
const publisher = require('../queue/publisher');

const CHECK_TIMEOUT_MS = 1000;

let redisClient = null;

function getRedis() {
  if (redisClient === null) {
    redisClient = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      connectTimeout: 2000,
    });
    // Failures surface per check; never crash or flood the log.
    redisClient.on('error', () => {});
  }
  return redisClient;
}

function withTimeout(promise, ms) {
  // If the timer wins, a late rejection must not be unhandled.
  promise.catch(() => {});
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('check timed out'), { name: 'TimeoutError' })),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function checkPostgres() {
  // Required here: src/db.js throws on load without DATABASE_URL.
  const prisma = require('../db');
  await prisma.$queryRaw`SELECT 1`;
}

async function checkRedis() {
  const reply = await getRedis().ping();
  if (reply !== 'PONG') {
    throw Object.assign(new Error('unexpected ping reply'), { name: 'RedisPingError' });
  }
}

async function checkRabbit() {
  // depth() never rejects: it returns null when the queue check fails.
  const count = await publisher.depth();
  if (count === null) {
    throw Object.assign(new Error('queue check failed'), { name: 'RabbitCheckError' });
  }
}

// Never log the URL, err.message or the whole err: they may carry credentials.
async function run(check, fn) {
  try {
    await withTimeout(Promise.resolve().then(fn), CHECK_TIMEOUT_MS);
    return 'ok';
  } catch (err) {
    logger.warn({ check, name: err?.name, code: err?.code }, 'health check failed');
    return 'error';
  }
}

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const [postgres, redis, rabbitmq] = await Promise.all([
      run('postgres', checkPostgres),
      run('redis', checkRedis),
      run('rabbitmq', checkRabbit),
    ]);
    const healthy = postgres === 'ok' && redis === 'ok' && rabbitmq === 'ok';
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'error',
      postgres,
      redis,
      rabbitmq,
      deploy: 'f9-3',
    });
  } catch (err) {
    next(err);
  }
});

router.close = async function close() {
  const c = redisClient;
  redisClient = null;
  if (!c) return;
  try {
    await c.quit();
  } catch {
    c.disconnect();
  }
};

module.exports = router;
