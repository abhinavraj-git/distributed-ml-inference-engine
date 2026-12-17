const request = require('supertest');

// f7-1: /jobs requires X-API-Key from API_KEYS.
const KEY = 'test-key-1';
const savedApiKeys = process.env.API_KEYS;
process.env.API_KEYS = `${KEY},other-key`;
afterAll(() => {
  if (savedApiKeys === undefined) delete process.env.API_KEYS;
  else process.env.API_KEYS = savedApiKeys;
});

// Tests for GET /jobs/:id (f3-2). The unit suite mocks src/db and the
// publisher so it runs without any services. The integration suite uses the
// real Postgres and is skipped when DATABASE_URL is unset.

function loadApp({ findUnique }) {
  const prisma = {
    job: {
      findUnique: jest.fn(findUnique),
      create: jest.fn(),
      update: jest.fn(),
    },
  };
  const publisher = {
    init: jest.fn(),
    publish: jest.fn(),
    depth: jest.fn(async () => 0),
    close: jest.fn(),
  };
  let app;
  jest.isolateModules(() => {
    jest.doMock('../src/db', () => prisma);
    jest.doMock('../src/queue/publisher', () => publisher);
    const { logger } = require('../src/config');
    jest.spyOn(logger, 'info').mockImplementation(() => {});
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    jest.spyOn(logger, 'error').mockImplementation(() => {});
    jest.spyOn(logger, 'fatal').mockImplementation(() => {});
    app = require('../src/app');
  });
  return { app, prisma };
}

const ID = '11111111-1111-4111-8111-111111111111';
const CREATED = new Date('2026-12-01T10:00:00.000Z');
const COMPLETED = new Date('2026-12-01T10:00:05.000Z');

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetModules();
});

describe('GET /jobs/:id (mocked db)', () => {
  test.each(['not-a-real-id', '123', '11111111-1111-4111-8111-11111111111z'])(
    'malformed id %s returns 404 {error:"Job not found"} without calling findUnique',
    async (id) => {
      const { app, prisma } = loadApp({ findUnique: async () => null });
      const res = await request(app).get(`/jobs/${id}`).set('X-API-Key', KEY);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Job not found' });
      expect(prisma.job.findUnique).not.toHaveBeenCalled();
    },
  );

  test('valid UUID with no row returns 404 {error:"Job not found"}', async () => {
    const { app, prisma } = loadApp({ findUnique: async () => null });
    const res = await request(app)
      .get('/jobs/00000000-0000-4000-8000-000000000000')
      .set('X-API-Key', KEY);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Job not found' });
    expect(prisma.job.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.job.findUnique.mock.calls[0][0].where).toEqual({
      id: '00000000-0000-4000-8000-000000000000',
    });
  });

  test('findUnique does not select text; selects apiKey for the ownership check', async () => {
    const { app, prisma } = loadApp({ findUnique: async () => null });
    await request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY);
    const { select } = prisma.job.findUnique.mock.calls[0][0];
    expect(select).toBeDefined();
    expect(select.text).toBeFalsy();
    expect(select.apiKey).toBe(true);
  });

  test('done row returns 200 with mapped shape and no text/apiKey', async () => {
    const { app } = loadApp({
      findUnique: async () => ({
        id: ID,
        status: 'done',
        label: 'POSITIVE',
        score: 0.9987,
        attempts: 1,
        createdAt: CREATED,
        completedAt: COMPLETED,
        text: 'secret text',
        apiKey: KEY,
      }),
    });
    const res = await request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      jobId: ID,
      status: 'done',
      result: { label: 'POSITIVE', score: 0.9987 },
      attempts: 1,
      createdAt: CREATED.toISOString(),
      completedAt: COMPLETED.toISOString(),
    });
    expect(res.body).not.toHaveProperty('text');
    expect(res.body).not.toHaveProperty('apiKey');
    expect(res.body).not.toHaveProperty('id');
  });

  test('queued row (label null) returns result null and completedAt null', async () => {
    const { app } = loadApp({
      findUnique: async () => ({
        id: ID,
        status: 'queued',
        label: null,
        score: null,
        attempts: 0,
        createdAt: CREATED,
        completedAt: null,
        apiKey: KEY,
      }),
    });
    const res = await request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      jobId: ID,
      status: 'queued',
      result: null,
      attempts: 0,
      createdAt: CREATED.toISOString(),
      completedAt: null,
    });
  });

  test('findUnique throwing returns 500 with the generic body', async () => {
    const { app } = loadApp({
      findUnique: async () => {
        throw new Error('db down');
      },
    });
    const res = await request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });
});

const HAS_DB = Boolean(process.env.DATABASE_URL);
const dbDescribe = HAS_DB
  ? describe
  : (name, fn) => describe.skip(`db (skipped: DATABASE_URL not set): ${name}`, fn);

dbDescribe('GET /jobs/:id with real Postgres', () => {
  const { Pool } = require('pg');
  let pool;
  let realPrisma;
  let app;
  const created = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    jest.dontMock('../src/db');
    jest.isolateModules(() => {
      const { logger } = require('../src/config');
      jest.spyOn(logger, 'info').mockImplementation(() => {});
      jest.spyOn(logger, 'warn').mockImplementation(() => {});
      jest.spyOn(logger, 'error').mockImplementation(() => {});
      realPrisma = require('../src/db');
      jest.doMock('../src/db', () => realPrisma);
      jest.doMock('../src/queue/publisher', () => ({
        init: jest.fn(),
        close: jest.fn(),
        publish: jest.fn(async () => {}),
        depth: jest.fn(async () => 0),
      }));
      app = require('../src/app');
    });
  });

  afterAll(async () => {
    if (created.length) await pool.query('DELETE FROM jobs WHERE id = ANY($1::uuid[])', [created]);
    await pool.end();
    await realPrisma.$disconnect();
  });

  test('POST then GET returns status queued and result null', async () => {
    const post = await request(app)
      .post('/jobs')
      .set('X-API-Key', KEY)
      .send({ text: 'Delivery was fast and the product works great' });
    expect(post.status).toBe(202);
    const id = post.body.jobId;
    created.push(id);

    const res = await request(app).get(`/jobs/${id}`).set('X-API-Key', KEY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      jobId: id,
      status: 'queued',
      result: null,
      attempts: 0,
      createdAt: expect.any(String),
      completedAt: null,
    });
    expect(Number.isNaN(Date.parse(res.body.createdAt))).toBe(false);
  });

  test('unknown valid UUID returns 404', async () => {
    const res = await request(app)
      .get('/jobs/00000000-0000-4000-8000-000000000000')
      .set('X-API-Key', KEY);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Job not found' });
  });
});
