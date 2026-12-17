const request = require('supertest');

// f7-1: API keys and job ownership. Unit suites mock src/db and the publisher,
// so they run without services. The integration suite uses the real Postgres
// and is skipped when DATABASE_URL is unset.

const KEY_A = 'test-key-a';
const KEY_B = 'test-key-b';
const AUTH_ERROR = { error: 'Invalid or missing API key' };
const NOT_FOUND = { error: 'Job not found' };
const ID = '22222222-2222-4222-8222-222222222222';
const CREATED = new Date('2026-12-01T10:00:00.000Z');

const savedEnv = {
  API_KEYS: process.env.API_KEYS,
  DATABASE_URL: process.env.DATABASE_URL,
  RABBITMQ_URL: process.env.RABBITMQ_URL,
};

function restoreEnv(name) {
  if (savedEnv[name] === undefined) delete process.env[name];
  else process.env[name] = savedEnv[name];
}

beforeEach(() => {
  process.env.API_KEYS = `${KEY_A},${KEY_B}`;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetModules();
  for (const name of Object.keys(savedEnv)) restoreEnv(name);
});

function silence(logger) {
  for (const lvl of ['info', 'warn', 'error', 'fatal']) {
    jest.spyOn(logger, lvl).mockImplementation(() => {});
  }
}

function loadApp({ findUnique = async () => null, create } = {}) {
  const prisma = {
    job: {
      findUnique: jest.fn(findUnique),
      create: jest.fn(create || (async ({ data }) => ({ id: ID, text: data.text }))),
      update: jest.fn(async () => ({})),
    },
  };
  const publisher = {
    init: jest.fn(),
    publish: jest.fn(async () => {}),
    depth: jest.fn(async () => 0),
    close: jest.fn(),
  };
  let app;
  let logger;
  jest.isolateModules(() => {
    jest.doMock('../src/db', () => prisma);
    jest.doMock('../src/queue/publisher', () => publisher);
    ({ logger } = require('../src/config'));
    silence(logger);
    app = require('../src/app');
  });
  return { app, prisma, publisher, logger };
}

function row(apiKey) {
  return {
    id: ID,
    status: 'done',
    label: 'POSITIVE',
    score: 0.99,
    attempts: 1,
    createdAt: CREATED,
    completedAt: CREATED,
    apiKey,
  };
}

describe('parseApiKeys', () => {
  const { parseApiKeys } = require('../src/config');

  test.each([
    [undefined, []],
    ['', []],
    [',', []],
    [' , ,  ', []],
    ['a', ['a']],
    ['a,,b, ', ['a', 'b']],
    ['  demo-key-1 , bench-key  ', ['demo-key-1', 'bench-key']],
  ])('parseApiKeys(%j) -> %j', (raw, expected) => {
    expect(parseApiKeys(raw)).toEqual(expected);
  });
});

describe('loadConfig API_KEYS', () => {
  let exitSpy;
  let fatalSpy;
  let config;

  beforeEach(() => {
    config = require('../src/config');
    process.env.DATABASE_URL = 'postgres://db';
    process.env.RABBITMQ_URL = 'amqp://mq';
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
    fatalSpy = jest.spyOn(config.logger, 'fatal').mockImplementation(() => {});
  });

  test.each([[undefined], [''], [' , , ']])('API_KEYS=%j exits 1 without key values', (raw) => {
    if (raw === undefined) delete process.env.API_KEYS;
    else process.env.API_KEYS = raw;
    expect(() => config.loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(fatalSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fatalSpy.mock.calls[0])).toContain('API_KEYS');
  });

  test('returns trimmed apiKeys and never logs them', () => {
    process.env.API_KEYS = ' secret-a ,, secret-b ';
    const cfg = config.loadConfig();
    expect(cfg.apiKeys).toEqual(['secret-a', 'secret-b']);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fatalSpy).not.toHaveBeenCalled();
  });

  test('fatal log for empty API_KEYS does not include the raw value', () => {
    process.env.API_KEYS = ' ,  ';
    expect(() => config.loadConfig()).toThrow('process.exit called');
    const text = JSON.stringify(fatalSpy.mock.calls);
    expect(text).not.toContain(' ,  ');
  });
});

describe('requireApiKey (unit)', () => {
  function run(headers) {
    const { requireApiKey } = require('../src/middleware/apiKey');
    const req = { get: (name) => headers[name.toLowerCase()] };
    const next = jest.fn();
    requireApiKey(req, {}, next);
    return { req, next };
  }

  test('missing key calls next with a 401 error', () => {
    const { req, next } = run({});
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(401);
    expect(err.message).toBe('Invalid or missing API key');
    expect(req.apiKey).toBeUndefined();
  });

  test('unknown key gets the same 401 error, without the key in the message', () => {
    const { req, next } = run({ 'x-api-key': 'nope-key' });
    const err = next.mock.calls[0][0];
    expect(err.status).toBe(401);
    expect(err.message).toBe('Invalid or missing API key');
    expect(err.message).not.toContain('nope-key');
    expect(req.apiKey).toBeUndefined();
  });

  test('valid key sets req.apiKey and calls next() with no error', () => {
    const { req, next } = run({ 'x-api-key': KEY_B });
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
    expect(req.apiKey).toBe(KEY_B);
  });

  test('comparison is exact: padded or case-changed keys are rejected', () => {
    expect(run({ 'x-api-key': ` ${KEY_A}` }).next.mock.calls[0][0].status).toBe(401);
    expect(run({ 'x-api-key': KEY_A.toUpperCase() }).next.mock.calls[0][0].status).toBe(401);
  });

  test.each([[''], [' , '], [undefined]])('API_KEYS=%j fails closed', (raw) => {
    if (raw === undefined) delete process.env.API_KEYS;
    else process.env.API_KEYS = raw;
    const { req, next } = run({ 'x-api-key': KEY_A });
    expect(next.mock.calls[0][0].status).toBe(401);
    expect(req.apiKey).toBeUndefined();
  });

  test('API_KEYS is read per request', () => {
    process.env.API_KEYS = 'later-key';
    expect(run({ 'x-api-key': 'later-key' }).req.apiKey).toBe('later-key');
    expect(run({ 'x-api-key': KEY_A }).next.mock.calls[0][0].status).toBe(401);
  });
});

describe('app with requireApiKey', () => {
  test('unknown paths still return 404 without a key', async () => {
    const { app } = loadApp();
    for (const res of [await request(app).get('/nope'), await request(app).get('/nope/deeper')]) {
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toMatch(/application\/json/);
    }
  });

  test('POST /jobs without a key returns 401 JSON and never touches the db', async () => {
    const { app, prisma, publisher } = loadApp();
    const res = await request(app).post('/jobs').send({ text: 'hello' });
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual(AUTH_ERROR);
    expect(prisma.job.create).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  test('POST /jobs with an unknown key returns the same 401 body', async () => {
    const { app, prisma } = loadApp();
    const res = await request(app).post('/jobs').set('X-API-Key', 'nope').send({ text: 'hello' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual(AUTH_ERROR);
    expect(prisma.job.create).not.toHaveBeenCalled();
  });

  test('GET /jobs/:id without a key returns 401 and never queries', async () => {
    const { app, prisma } = loadApp({ findUnique: async () => row(KEY_A) });
    const res = await request(app).get(`/jobs/${ID}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(AUTH_ERROR);
    expect(prisma.job.findUnique).not.toHaveBeenCalled();
  });

  test('duplicate X-API-Key headers are rejected', async () => {
    const { app } = loadApp();
    const res = await request(app)
      .post('/jobs')
      .set('X-API-Key', [KEY_A, KEY_B])
      .send({ text: 'hello' });
    expect(res.status).toBe(401);
  });

  test('POST /jobs with a valid key stores that key as apiKey', async () => {
    const { app, prisma } = loadApp();
    const res = await request(app).post('/jobs').set('X-API-Key', KEY_B).send({ text: 'hi' });
    expect(res.status).toBe(202);
    expect(prisma.job.create).toHaveBeenCalledWith({ data: { text: 'hi', apiKey: KEY_B } });
  });

  test('empty API_KEYS rejects every /jobs request', async () => {
    process.env.API_KEYS = '';
    const { app, prisma } = loadApp();
    const res = await request(app).post('/jobs').set('X-API-Key', KEY_A).send({ text: 'hi' });
    expect(res.status).toBe(401);
    expect(prisma.job.create).not.toHaveBeenCalled();
  });

  test('401 logs never contain the presented key', async () => {
    const { app, logger } = loadApp();
    await request(app).post('/jobs').set('X-API-Key', 'leaky-key-123').send({ text: 'x' });
    const text = JSON.stringify(
      ['info', 'warn', 'error', 'fatal'].flatMap((l) => logger[l].mock.calls),
      (k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v),
    );
    expect(text).not.toContain('leaky-key-123');
  });
});

describe('GET /jobs/:id ownership (mocked db)', () => {
  test('own job returns 200 without apiKey in the body', async () => {
    const { app } = loadApp({ findUnique: async () => row(KEY_A) });
    const res = await request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY_A);
    expect(res.status).toBe(200);
    expect(res.body.jobId).toBe(ID);
    expect(res.body).not.toHaveProperty('apiKey');
    expect(res.body).not.toHaveProperty('api_key');
  });

  test("another key's job returns the identical 404 to an unknown id", async () => {
    const other = loadApp({ findUnique: async () => row(KEY_A) });
    const foreign = await request(other.app).get(`/jobs/${ID}`).set('X-API-Key', KEY_B);
    jest.resetModules();
    const none = loadApp({ findUnique: async () => null });
    const unknown = await request(none.app).get(`/jobs/${ID}`).set('X-API-Key', KEY_B);
    const malformed = await request(none.app).get('/jobs/not-a-uuid').set('X-API-Key', KEY_B);

    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(NOT_FOUND);
    for (const r of [unknown, malformed]) {
      expect(r.status).toBe(foreign.status);
      expect(r.text).toBe(foreign.text);
      expect(r.headers['content-type']).toBe(foreign.headers['content-type']);
    }
  });

  test('row with a null or legacy "dev" apiKey is not visible to a real key', async () => {
    for (const apiKey of [null, 'dev']) {
      jest.resetModules();
      const { app } = loadApp({ findUnique: async () => row(apiKey) });
      const res = await request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY_A);
      expect(res.status).toBe(404);
      expect(res.body).toEqual(NOT_FOUND);
    }
  });
});

const HAS_DB = Boolean(process.env.DATABASE_URL);
const dbDescribe = HAS_DB
  ? describe
  : (name, fn) => describe.skip(`db (skipped: DATABASE_URL not set): ${name}`, fn);

dbDescribe('GET /jobs/:id ownership with real Postgres', () => {
  const { Pool } = require('pg');
  let pool;
  let realPrisma;
  let app;
  const created = [];

  beforeAll(() => {
    process.env.API_KEYS = `${KEY_A},${KEY_B}`;
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    jest.dontMock('../src/db');
    jest.isolateModules(() => {
      const { logger } = require('../src/config');
      silence(logger);
      realPrisma = require('../src/db');
      jest.doMock('../src/db', () => realPrisma);
      jest.doMock('../src/queue/publisher', () => ({
        init: jest.fn(),
        close: jest.fn(),
        depth: jest.fn(async () => 0),
        publish: jest.fn(async () => {}),
      }));
      app = require('../src/app');
    });
  });

  afterAll(async () => {
    if (created.length) await pool.query('DELETE FROM jobs WHERE id = ANY($1::uuid[])', [created]);
    await pool.end();
    await realPrisma.$disconnect();
  });

  test('job is stored with the caller key, visible to it, and 404 to another key', async () => {
    const post = await request(app)
      .post('/jobs')
      .set('X-API-Key', KEY_A)
      .send({ text: 'Delivery was fast and the product works great' });
    expect(post.status).toBe(202);
    const id = post.body.jobId;
    created.push(id);

    const r = await pool.query('SELECT api_key FROM jobs WHERE id = $1', [id]);
    expect(r.rows[0].api_key).toBe(KEY_A);

    const own = await request(app).get(`/jobs/${id}`).set('X-API-Key', KEY_A);
    expect(own.status).toBe(200);
    expect(own.body.jobId).toBe(id);
    expect(own.body).not.toHaveProperty('apiKey');

    const foreign = await request(app).get(`/jobs/${id}`).set('X-API-Key', KEY_B);
    const unknown = await request(app)
      .get('/jobs/00000000-0000-4000-8000-000000000000')
      .set('X-API-Key', KEY_B);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(NOT_FOUND);
    expect(foreign.text).toBe(unknown.text);
  });
});
