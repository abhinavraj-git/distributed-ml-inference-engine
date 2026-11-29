const amqp = require('amqplib');
const { logger } = require('../config');

const JOBS_QUEUE = 'inference.jobs';
const DLX = 'jobs.dlx';
const DLQ = 'inference.jobs.dlq';

const MAX_ATTEMPTS = 10;
const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 5000;

let connection = null;
let channel = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Never log the URL or err.message: either may carry the credentials.
async function connectWithRetry(url) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await amqp.connect(url);
    } catch (err) {
      if (attempt === MAX_ATTEMPTS) {
        logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, code: err.code }, 'RabbitMQ connect failed');
        break;
      }
      const delayMs = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
      logger.warn(
        { attempt, maxAttempts: MAX_ATTEMPTS, delayMs, code: err.code },
        'RabbitMQ connect failed, retrying',
      );
      await sleep(delayMs);
    }
  }
  throw new Error(`RabbitMQ connection failed after ${MAX_ATTEMPTS} attempts`);
}

async function declareTopology(ch) {
  await ch.assertExchange(DLX, 'fanout', { durable: true });
  await ch.assertQueue(DLQ, { durable: true });
  await ch.bindQueue(DLQ, DLX, '');
  await ch.assertQueue(JOBS_QUEUE, {
    durable: true,
    arguments: { 'x-dead-letter-exchange': DLX },
  });
}

async function init() {
  if (channel) return;

  const url = process.env.RABBITMQ_URL;
  if (!url) throw new Error('RABBITMQ_URL is not set');

  const conn = await connectWithRetry(url);
  connection = conn;
  conn.on('error', (err) => logger.error({ code: err.code }, 'RabbitMQ connection error'));
  conn.on('close', () => {
    logger.warn('RabbitMQ connection closed');
    if (connection === conn) {
      connection = null;
      channel = null;
    }
  });

  let ch = null;
  try {
    ch = await conn.createConfirmChannel();
    channel = ch;
    ch.on('error', (err) => logger.error({ code: err.code }, 'RabbitMQ channel error'));
    ch.on('close', () => {
      logger.warn('RabbitMQ channel closed');
      if (channel === ch) channel = null;
    });

    await declareTopology(ch);
  } catch (err) {
    if (ch) {
      try {
        await ch.close();
      } catch {
        // ignore: the channel may already be closed by the broker
      }
    }
    try {
      await conn.close();
    } catch {
      // ignore
    }
    channel = null;
    connection = null;
    throw err;
  }

  logger.info('RabbitMQ publisher ready');
}

function publish({ jobId, text }) {
  return new Promise((resolve, reject) => {
    if (!channel) {
      reject(new Error('channel is closed'));
      return;
    }
    try {
      channel.sendToQueue(
        JOBS_QUEUE,
        Buffer.from(JSON.stringify({ jobId, text })),
        { persistent: true, contentType: 'application/json', headers: { 'x-attempt': 1 } },
        (err) => (err ? reject(err) : resolve()),
      );
    } catch (err) {
      reject(err);
    }
  });
}

async function close() {
  const ch = channel;
  const conn = connection;
  channel = null;
  connection = null;
  if (ch) {
    try {
      await ch.close();
    } catch {
      // ignore
    }
  }
  if (conn) {
    try {
      await conn.close();
    } catch {
      // ignore
    }
  }
}

module.exports = { init, publish, close };
