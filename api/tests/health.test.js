const request = require('supertest');

// f9-1: GET /health. f9-3 adds deploy: 'f9-3' to every response. src/db, ioredis, the publisher and the rate limiter are mocked,
// so nothing connects to Postgres, Redis or RabbitMQ.

const mockState = {
  postgres: () => Promise.resolve([{ '?column?': 1 }]),
  ping: () => Promise.resolve('PONG'),
  depth: () => Promise.resolve(0),
};

jest.mock('../src/db', () => ({
  $queryRaw: jest.fn((...args) => mockState.postgres(...args)),
}));

jest.mock('ioredis', () => {
  class MockRedis {
    on() {
      return this;
    }

    ping() {
      return mockState.ping();
    }

    quit() {
      return Promise.resolve('OK');
    }

    disconnect() {}
  }
  return MockRedis;
});

jest.mock('../src/queue/publisher', () => ({
  depth: jest.fn(() => mockState.depth()),
}));

jest.mock('../src/middleware/rateLimit', () => ({
  rateLimit: jest.fn((req, res, next) => next()),
}));

const app = require('../src/app');
const healthRouter = require('../src/routes/health');
const prisma = require('../src/db');
const publisher = require('../src/queue/publisher');
const { rateLimit } = require('../src/middleware/rateLimit');
const { logger } = require('../src/config');

const OK = {
  postgres: () => Promise.resolve([{ '?column?': 1 }]),
  ping: () => Promise.resolve('PONG'),
  depth: () => Promise.resolve(0),
};

function fail(name) {
  return () => Promise.reject(Object.assign(new Error('secret://user:pw@host'), { name }));
}

beforeEach(() => {
  Object.assign(mockState, OK);
  jest.clearAllMocks();
  for (const lvl of ['info', 'warn', 'error', 'fatal']) {
    jest.spyOn(logger, lvl).mockImplementation(() => {});
  }
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  await healthRouter.close();
});

describe('GET /health', () => {
  test('200 with all three ok when every check passes', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      postgres: 'ok',
      redis: 'ok',
      rabbitmq: 'ok',
      deploy: 'f9-3',
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(publisher.depth).toHaveBeenCalledTimes(1);
  });

  test('uses SELECT 1 for postgres', async () => {
    await request(app).get('/health');
    const [strings] = prisma.$queryRaw.mock.calls[0];
    expect(strings.join('').trim()).toBe('SELECT 1');
  });

  test('503 with only postgres marked when postgres fails', async () => {
    mockState.postgres = fail('PrismaClientKnownRequestError');
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'error',
      redis: 'ok',
      rabbitmq: 'ok',
      deploy: 'f9-3',
    });
  });

  test('503 with only redis marked when redis ping rejects', async () => {
    mockState.ping = fail('MaxRetriesPerRequestError');
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'ok',
      redis: 'error',
      rabbitmq: 'ok',
      deploy: 'f9-3',
    });
  });

  test('503 with only redis marked when ping reply is not PONG', async () => {
    mockState.ping = () => Promise.resolve('NOPE');
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'ok',
      redis: 'error',
      rabbitmq: 'ok',
      deploy: 'f9-3',
    });
  });

  test('503 with only rabbitmq marked when depth() returns null', async () => {
    mockState.depth = () => Promise.resolve(null);
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'ok',
      redis: 'ok',
      rabbitmq: 'error',
      deploy: 'f9-3',
    });
  });

  test('503 with only rabbitmq marked when depth() rejects', async () => {
    mockState.depth = fail('Error');
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'ok',
      redis: 'ok',
      rabbitmq: 'error',
      deploy: 'f9-3',
    });
  });

  test('depth 0 counts as ok (only null is a failure)', async () => {
    mockState.depth = () => Promise.resolve(0);
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.rabbitmq).toBe('ok');
  });

  test('503 with all three marked when everything fails', async () => {
    mockState.postgres = fail('E1');
    mockState.ping = fail('E2');
    mockState.depth = () => Promise.resolve(null);
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'error',
      redis: 'error',
      rabbitmq: 'error',
      deploy: 'f9-3',
    });
  });

  test('a synchronous throw in a check is marked error, not a 500', async () => {
    mockState.postgres = () => {
      throw Object.assign(new Error('boom'), { name: 'SyncError' });
    };
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.postgres).toBe('error');
  });

  test('needs no X-API-Key', async () => {
    const saved = process.env.API_KEYS;
    process.env.API_KEYS = 'demo-key-1';
    try {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      const bad = await request(app).get('/health').set('X-API-Key', 'wrong-key');
      expect(bad.status).toBe(200);
      // Sanity: /jobs still requires a key.
      const jobs = await request(app).get('/jobs/00000000-0000-0000-0000-000000000000');
      expect(jobs.status).toBe(401);
    } finally {
      if (saved === undefined) delete process.env.API_KEYS;
      else process.env.API_KEYS = saved;
    }
  });

  test('is not rate limited: the rate limiter is never invoked', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
    }
    expect(rateLimit).not.toHaveBeenCalled();
  });

  test('a hanging check is bounded by the 1 s timeout', async () => {
    mockState.ping = () => new Promise(() => {});
    const start = Date.now();
    const res = await request(app).get('/health');
    const elapsed = Date.now() - start;
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'ok',
      redis: 'error',
      rabbitmq: 'ok',
      deploy: 'f9-3',
    });
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(2000);
    const warned = logger.warn.mock.calls.find(([obj]) => obj && obj.check === 'redis');
    expect(warned[0]).toEqual(expect.objectContaining({ name: 'TimeoutError' }));
  });

  test('all checks hanging still answers in about 1 s (checks run in parallel)', async () => {
    mockState.postgres = () => new Promise(() => {});
    mockState.ping = () => new Promise(() => {});
    mockState.depth = () => new Promise(() => {});
    const start = Date.now();
    const res = await request(app).get('/health');
    const elapsed = Date.now() - start;
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'error',
      redis: 'error',
      rabbitmq: 'error',
      deploy: 'f9-3',
    });
    expect(elapsed).toBeLessThan(2000);
  });

  test('a late rejection after the timeout is not unhandled', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      mockState.postgres = () =>
        new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 1200));
      const res = await request(app).get('/health');
      expect(res.body.postgres).toBe('error');
      await new Promise((r) => setTimeout(r, 400));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', unhandled);
    }
  });

  test('failure logs carry only check, name and code, never the message', async () => {
    mockState.postgres = fail('PgError');
    await request(app).get('/health');
    const call = logger.warn.mock.calls.find(([obj]) => obj && obj.check === 'postgres');
    expect(Object.keys(call[0]).sort()).toEqual(['check', 'code', 'name']);
    expect(call[0].name).toBe('PgError');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret://');
  });
});

describe('GET /health deploy field (f9-3)', () => {
  test("200 body has deploy 'f9-3' after the four unchanged fields", async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['status', 'postgres', 'redis', 'rabbitmq', 'deploy']);
    expect(res.body.deploy).toBe('f9-3');
    expect(res.text).toContain('"deploy":"f9-3"');
  });

  test("503 body also has deploy 'f9-3' and unchanged check fields", async () => {
    mockState.postgres = fail('E1');
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(Object.keys(res.body)).toEqual(['status', 'postgres', 'redis', 'rabbitmq', 'deploy']);
    expect(res.body).toEqual({
      status: 'error',
      postgres: 'error',
      redis: 'ok',
      rabbitmq: 'ok',
      deploy: 'f9-3',
    });
  });

  test('deploy is a constant string on every response, timeouts included', async () => {
    mockState.depth = () => new Promise(() => {});
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.deploy).toBe('f9-3');
  });
});

describe('health router close()', () => {
  test('is safe to call twice', async () => {
    await request(app).get('/health');
    await expect(healthRouter.close()).resolves.toBeUndefined();
    await expect(healthRouter.close()).resolves.toBeUndefined();
  });
});
