const express = require('express');
const { z } = require('zod');
const { logger, parsePositiveInt } = require('../config');
const { publish, depth } = require('../queue/publisher');

const RETRY_AFTER_SECONDS = 5;

// Startup (loadConfig) guarantees MAX_QUEUE_DEPTH is a positive whole number.
function maxQueueDepth() {
  return parsePositiveInt(process.env.MAX_QUEUE_DEPTH);
}

const jobSchema = z.object({
  text: z.string().min(1).max(2000),
});

// Never log err.message, the stack, the whole err or the URL: they may carry
// credentials. name, code and stage are enough to tell the failures apart.
async function publishJob(prisma, job) {
  try {
    await publish({ jobId: job.id, text: job.text });
  } catch (err) {
    logger.error(
      { jobId: job.id, stage: 'publish', name: err.name, code: err.code },
      'job publish failed',
    );
    return;
  }
  try {
    await prisma.job.update({ where: { id: job.id }, data: { publishedAt: new Date() } });
  } catch (err) {
    logger.error(
      { jobId: job.id, stage: 'update', name: err.name, code: err.code },
      'job publish failed',
    );
  }
}

async function createJob(req, res, next) {
  const parsed = jobSchema.safeParse(req.body);
  if (!parsed.success) {
    const err = new Error(parsed.error.issues[0].message);
    err.status = 400;
    return next(err);
  }

  // Backpressure before the insert, so a rejected job leaves no row.
  // null means the depth is unknown: allow the request (fail open).
  const queued = await depth();
  if (queued !== null && queued > maxQueueDepth()) {
    res.set('Retry-After', String(RETRY_AFTER_SECONDS));
    const err = new Error('Queue is full');
    err.status = 503;
    return next(err);
  }

  // Required here, not at the top: src/db.js throws on load without DATABASE_URL.
  const prisma = require('../db');
  const job = await prisma.job.create({
    data: { text: parsed.data.text, apiKey: req.apiKey },
  });

  await publishJob(prisma, job);

  res.status(202).json({ jobId: job.id, status: 'queued' });
}

const idSchema = z.uuid();

// Unknown and malformed ids share one error; the id is never echoed back.
function notFoundError() {
  const err = new Error('Job not found');
  err.status = 404;
  return err;
}

function toJobResponse(job) {
  return {
    jobId: job.id,
    status: job.status,
    result: job.label === null ? null : { label: job.label, score: job.score },
    attempts: job.attempts,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
  };
}

async function getJob(req, res, next) {
  // Reject malformed ids before Prisma: Postgres would fail the uuid cast with a 500.
  const parsed = idSchema.safeParse(req.params.id);
  if (!parsed.success) {
    return next(notFoundError());
  }

  const prisma = require('../db');
  const job = await prisma.job.findUnique({
    where: { id: parsed.data },
    select: {
      id: true,
      status: true,
      label: true,
      score: true,
      attempts: true,
      createdAt: true,
      completedAt: true,
      apiKey: true,
    },
  });
  // Another key's job gets the same 404 as an unknown id: no ownership oracle.
  if (job === null || job.apiKey !== req.apiKey) {
    return next(notFoundError());
  }

  res.status(200).json(toJobResponse(job));
}

const router = express.Router();
router.post('/', createJob);
router.get('/:id', getJob);

module.exports = router;
