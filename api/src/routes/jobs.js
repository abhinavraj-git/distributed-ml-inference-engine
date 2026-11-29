const express = require('express');
const { z } = require('zod');
const { logger } = require('../config');
const { publish } = require('../queue/publisher');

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

  // Required here, not at the top: src/db.js throws on load without DATABASE_URL.
  const prisma = require('../db');
  const job = await prisma.job.create({
    data: { text: parsed.data.text, apiKey: req.apiKey },
  });

  await publishJob(prisma, job);

  res.status(202).json({ jobId: job.id, status: 'queued' });
}

const router = express.Router();
router.post('/', createJob);

module.exports = router;
