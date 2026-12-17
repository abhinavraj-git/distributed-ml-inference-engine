const request = require('supertest');

// f7-1: /jobs requires X-API-Key from API_KEYS.
const KEY = 'test-key-1';
const savedApiKeys = process.env.API_KEYS;
process.env.API_KEYS = `${KEY},other-key`;
afterAll(() => {
  if (savedApiKeys === undefined) delete process.env.API_KEYS;
  else process.env.API_KEYS = savedApiKeys;
});

// Gap tests for POST /jobs (f3-1). The unit suite mocks src/db and the
// publisher so it runs without any services. The integration suite uses the
// real Postgres and is skipped when DATABASE_URL is unset. URLs are never printed.

const SECRET = 'hunter2-supersecret-pw';

function loadApp({ create, update, publish }) {
  const prisma = { job: { create: jest.fn(create), update: jest.fn(update) } };
  const publisher = {
    init: jest.fn(),
    publish: jest.fn(publish),
    depth: jest.fn(async () => 0),
    close: jest.fn(),
  };
  let app;
  let logger;
  jest.isolateModules(() => {
    jest.doMock('../src/db', () => prisma);
    jest.doMock('../src/queue/publisher', () => publisher);
    ({ logger } = require('../src/config'));
    jest.spyOn(logger, 'info').mockImplementation(() => {});
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.spyOn(logger, 'error').mockImplementation(() => {});
    jest.spyOn(logger, 'fatal').mockImplementation(() => {});
    app = require('../src/app');
  });
  return { app, prisma, publisher, logger };
}

function allLogText(logger) {
  return JSON.stringify(
    ['info', 'warn', 'error', 'fatal'].flatMap((lvl) => logger[lvl].mock.calls),
    (k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v),
  );
}

const JOB = { id: '11111111-1111-4111-8111-111111111111', text: 'hello' };

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetModules();
});

describe('POST /jobs (mocked db and publisher)', () => {
  test('insert uses text and req.apiKey from X-API-Key; publish gets {jobId, text}; update sets publishedAt', async () => {
    const { app, prisma, publisher } = loadApp({
      create: async ({ data }) => ({ ...JOB, text: data.text }),
      update: async () => ({}),
      publish: async () => {},
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ jobId: JOB.id, status: 'queued' });
    expect(prisma.job.create).toHaveBeenCalledWith({ data: { text: 'hello', apiKey: KEY } });
    expect(publisher.publish).toHaveBeenCalledWith({ jobId: JOB.id, text: 'hello' });
    expect(prisma.job.update).toHaveBeenCalledTimes(1);
    const arg = prisma.job.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: JOB.id });
    expect(arg.data.publishedAt).toBeInstanceOf(Date);
  });

  test('order: create, then publish, then update', async () => {
    const order = [];
    const { app } = loadApp({
      create: async () => {
        order.push('create');
        return JOB;
      },
      publish: async () => {
        order.push('publish');
      },
      update: async () => {
        order.push('update');
        return {};
      },
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(202);
    expect(order).toEqual(['create', 'publish', 'update']);
  });

  test('exactly 2000 characters is accepted', async () => {
    const text = 'a'.repeat(2000);
    const { app, prisma } = loadApp({
      create: async () => ({ ...JOB, text }),
      update: async () => ({}),
      publish: async () => {},
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text });
    expect(res.status).toBe(202);
    expect(prisma.job.create).toHaveBeenCalledWith({ data: { text, apiKey: KEY } });
  });

  test('exactly 1 character is accepted', async () => {
    const { app } = loadApp({
      create: async () => ({ ...JOB, text: 'a' }),
      update: async () => ({}),
      publish: async () => {},
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'a' });
    expect(res.status).toBe(202);
  });

  test('400 does not touch the db or the publisher', async () => {
    const { app, prisma, publisher } = loadApp({
      create: async () => JOB,
      update: async () => ({}),
      publish: async () => {},
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: '' });
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe('string');
    expect(prisma.job.create).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  test('insert failing returns 500 {error} and never publishes or updates', async () => {
    const { app, prisma, publisher } = loadApp({
      create: async () => {
        throw new Error('insert exploded');
      },
      update: async () => ({}),
      publish: async () => {},
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
    expect(publisher.publish).not.toHaveBeenCalled();
    expect(prisma.job.update).not.toHaveBeenCalled();
  });

  test('published_at update failing still returns 202 and logs stage "update" with jobId', async () => {
    const { app, logger, publisher } = loadApp({
      create: async () => JOB,
      publish: async () => {},
      update: async () => {
        const e = new Error(`update failed for postgresql://app:${SECRET}@db/inference`);
        e.code = 'P1001';
        throw e;
      },
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ jobId: JOB.id, status: 'queued' });
    expect(publisher.publish).toHaveBeenCalledTimes(1);
    const call = logger.error.mock.calls.find(([o]) => o && o.stage === 'update');
    expect(call).toBeDefined();
    expect(call[0]).toMatchObject({ jobId: JOB.id, stage: 'update', name: 'Error', code: 'P1001' });
  });

  test('publish failing skips the update and logs stage "publish"', async () => {
    const { app, logger, prisma } = loadApp({
      create: async () => JOB,
      update: async () => ({}),
      publish: async () => {
        throw new Error('channel is closed');
      },
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(202);
    expect(prisma.job.update).not.toHaveBeenCalled();
    const call = logger.error.mock.calls.find(([o]) => o && o.stage === 'publish');
    expect(call[0]).toMatchObject({ jobId: JOB.id, stage: 'publish' });
  });

  test('publish failure logs never contain err.message, the stack, or the URL', async () => {
    const { app, logger } = loadApp({
      create: async () => JOB,
      update: async () => ({}),
      publish: async () => {
        throw new Error(`connect failed amqp://app:${SECRET}@rabbitmq:5672`);
      },
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(202);
    const text = allLogText(logger);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('amqp://');
    for (const [obj] of logger.error.mock.calls) {
      expect(obj).not.toHaveProperty('err');
      expect(obj).not.toHaveProperty('message');
      expect(obj).not.toHaveProperty('stack');
    }
  });

  test('update failure logs never contain err.message, the stack, or the URL', async () => {
    const { app, logger } = loadApp({
      create: async () => JOB,
      publish: async () => {},
      update: async () => {
        throw new Error(`postgresql://app:${SECRET}@postgres:5432/inference`);
      },
    });
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text: 'hello' });
    expect(res.status).toBe(202);
    const text = allLogText(logger);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('postgresql://');
  });
});

const HAS_DB = Boolean(process.env.DATABASE_URL);
const dbDescribe = HAS_DB
  ? describe
  : (name, fn) => describe.skip(`db (skipped: DATABASE_URL not set): ${name}`, fn);

// The tests read and delete rows through pg directly. Prisma reads inside Jest
// were checked on 2026-11-29 and work (findUnique with ASCII and unicode text).
// The route itself uses the real Prisma client for the insert.
dbDescribe('POST /jobs with real Postgres', () => {
  const { Pool } = require('pg');
  let pool;
  let realPrisma;
  let failUpdate = false;
  let failPublish = false;
  let app;
  let logger;
  const created = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    jest.dontMock('../src/db');
    jest.isolateModules(() => {
      realPrisma = require('../src/db');
      jest.doMock('../src/db', () => ({
        job: {
          create: (args) => realPrisma.job.create(args),
          update: (args) =>
            failUpdate ? Promise.reject(new Error('update down')) : realPrisma.job.update(args),
        },
      }));
      jest.doMock('../src/queue/publisher', () => ({
        init: jest.fn(),
        close: jest.fn(),
        depth: jest.fn(async () => 0),
        publish: jest.fn(async () => {
          if (failPublish) throw new Error('nack');
        }),
      }));
      ({ logger } = require('../src/config'));
      app = require('../src/app');
    });
  });

  beforeEach(() => {
    failUpdate = false;
    failPublish = false;
    jest.spyOn(logger, 'info').mockImplementation(() => {});
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterAll(async () => {
    if (created.length) await pool.query('DELETE FROM jobs WHERE id = ANY($1::uuid[])', [created]);
    await pool.end();
    await realPrisma.$disconnect();
  });

  async function row(id) {
    const r = await pool.query(
      'SELECT text, status::text AS status, api_key, published_at FROM jobs WHERE id = $1',
      [id],
    );
    return r.rows[0];
  }

  test('exactly 2000 characters is stored with status queued and the caller api_key', async () => {
    const text = 'b'.repeat(2000);
    const res = await request(app).post('/jobs').set('X-API-Key', KEY).send({ text });
    expect(res.status).toBe(202);
    created.push(res.body.jobId);
    const r = await row(res.body.jobId);
    expect(r.text).toBe(text);
    expect(r.status).toBe('queued');
    expect(r.api_key).toBe(KEY);
    expect(r.published_at).not.toBeNull();
  });

  test('published_at update failing returns 202 and leaves the row with published_at NULL', async () => {
    failUpdate = true;
    const res = await request(app)
      .post('/jobs')
      .set('X-API-Key', KEY)
      .send({ text: 'update will fail' });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('queued');
    created.push(res.body.jobId);
    const r = await row(res.body.jobId);
    expect(r).toBeDefined();
    expect(r.status).toBe('queued');
    expect(r.published_at).toBeNull();
  });

  test('publish rejecting returns 202 and leaves the row with published_at NULL', async () => {
    failPublish = true;
    const res = await request(app)
      .post('/jobs')
      .set('X-API-Key', KEY)
      .send({ text: 'publish will fail' });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('queued');
    created.push(res.body.jobId);
    const r = await row(res.body.jobId);
    expect(r).toBeDefined();
    expect(r.status).toBe('queued');
    expect(r.published_at).toBeNull();
    const call = logger.error.mock.calls.find(([o]) => o && o.stage === 'publish');
    expect(call[0]).toMatchObject({ jobId: res.body.jobId, stage: 'publish' });
  });
});

const HAS_MQ = Boolean(process.env.RABBITMQ_URL);
const dbMqDescribe =
  HAS_DB && HAS_MQ
    ? describe
    : (name, fn) =>
        describe.skip(`db+mq (skipped: DATABASE_URL or RABBITMQ_URL not set): ${name}`, fn);

// Real Postgres and the real publisher. Purges inference.jobs before and after.
dbMqDescribe('POST /jobs with real Postgres and RabbitMQ', () => {
  const amqp = require('amqplib');
  const { Pool } = require('pg');
  const JOBS_QUEUE = 'inference.jobs';
  let pool;
  let conn;
  let ch;
  let app;
  let publisher;
  let realPrisma;
  const created = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    jest.dontMock('../src/db');
    jest.dontMock('../src/queue/publisher');
    jest.isolateModules(() => {
      const { logger } = require('../src/config');
      jest.spyOn(logger, 'info').mockImplementation(() => {});
      jest.spyOn(logger, 'warn').mockImplementation(() => {});
      jest.spyOn(logger, 'error').mockImplementation(() => {});
      realPrisma = require('../src/db');
      // The route requires ../db lazily, so pin it to this one client.
      jest.doMock('../src/db', () => realPrisma);
      publisher = require('../src/queue/publisher');
      app = require('../src/app');
    });
    await publisher.init();
    conn = await amqp.connect(process.env.RABBITMQ_URL);
    ch = await conn.createChannel();
    await ch.purgeQueue(JOBS_QUEUE);
  });

  afterAll(async () => {
    if (created.length) await pool.query('DELETE FROM jobs WHERE id = ANY($1::uuid[])', [created]);
    await ch.purgeQueue(JOBS_QUEUE);
    await ch.close();
    await conn.close();
    await publisher.close();
    await pool.end();
    await realPrisma.$disconnect();
  });

  test('returns 202, sets published_at and enqueues exactly one {jobId, text} message', async () => {
    const res = await request(app)
      .post('/jobs')
      .set('X-API-Key', KEY)
      .send({ text: 'Delivery was fast' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ jobId: expect.any(String), status: 'queued' });
    created.push(res.body.jobId);

    const r = await pool.query(
      'SELECT status::text AS status, published_at FROM jobs WHERE id = $1',
      [res.body.jobId],
    );
    expect(r.rows[0].status).toBe('queued');
    expect(r.rows[0].published_at).not.toBeNull();

    const q = await ch.checkQueue(JOBS_QUEUE);
    expect(q.messageCount).toBe(1);
    const msg = await ch.get(JOBS_QUEUE, { noAck: false });
    expect(JSON.parse(msg.content.toString())).toEqual({
      jobId: res.body.jobId,
      text: 'Delivery was fast',
    });
    ch.ack(msg);
  });
});
