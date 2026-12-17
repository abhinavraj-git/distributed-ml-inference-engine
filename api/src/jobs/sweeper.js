const { logger } = require('../config');
const { publish } = require('../queue/publisher');

const INTERVAL_MS = 30_000;
const MIN_AGE_MS = 30_000;
const BATCH_SIZE = 100;

let timer = null;
let running = null;

// Never log err.message, the stack, the whole err or the URL: they may carry
// credentials. name, code and stage are enough to tell the failures apart.
async function sweepOnce() {
  let republished = 0;
  try {
    // Required here, not at the top: src/db.js throws on load without DATABASE_URL.
    const prisma = require('../db');

    let jobs;
    try {
      jobs = await prisma.job.findMany({
        where: {
          status: 'queued',
          publishedAt: null,
          createdAt: { lt: new Date(Date.now() - MIN_AGE_MS) },
        },
        orderBy: { createdAt: 'asc' },
        take: BATCH_SIZE,
        select: { id: true, text: true },
      });
    } catch (err) {
      logger.error({ stage: 'select', name: err.name, code: err.code }, 'sweeper run failed');
      return 0;
    }

    for (const job of jobs) {
      try {
        // Resolves only once the broker confirms.
        await publish({ jobId: job.id, text: job.text });
      } catch (err) {
        logger.error(
          { jobId: job.id, stage: 'publish', name: err.name, code: err.code },
          'sweeper republish failed',
        );
        break;
      }
      try {
        await prisma.job.updateMany({
          where: { id: job.id, publishedAt: null },
          data: { publishedAt: new Date() },
        });
        republished += 1;
      } catch (err) {
        logger.error(
          { jobId: job.id, stage: 'update', name: err.name, code: err.code },
          'sweeper republish failed',
        );
      }
    }
  } catch (err) {
    logger.error({ stage: 'run', name: err.name, code: err.code }, 'sweeper run failed');
  }

  logger.info({ republished }, 'sweeper run complete');
  return republished;
}

// Two runs never overlap: a tick while a run is in flight is skipped.
function tick() {
  if (running) return;
  running = sweepOnce().finally(() => {
    running = null;
  });
}

function start() {
  if (timer) return;
  timer = setInterval(tick, INTERVAL_MS);
  // The HTTP server keeps the process alive; the sweeper timer alone must not.
  timer.unref();
}

async function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (running) await running;
}

module.exports = { start, stop, sweepOnce };
