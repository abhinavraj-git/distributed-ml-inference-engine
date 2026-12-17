const request = require('supertest');

// f7-2: Redis fixed-window rate limiter. Unit tests inject a fake client and
// clock into createRateLimiter. App tests mock ioredis, src/db and the publisher,
// so nothing connects to Redis, Postgres or RabbitMQ.

const ENV_NAMES = ['DATABASE_URL', 'RABBITMQ_URL', 'API_KEYS', 'REDIS_URL', 'RATE_LIMIT_PER_MIN'];
const savedEnv = Object.fromEntries(ENV_NAMES.map((n) => [n, process.env[n]]));

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetModules();
  for (const n of ENV_NAMES) {
    if (savedEnv[n] === undefined) delete process.env[n];
    else process.env[n] = savedEnv[n];
  }
});

function silence(logger) {
  for (const lvl of ['info', 'warn', 'error', 'fatal']) {
    jest.spyOn(logger, lvl).mockImplementation(() => {});
  }
}

function allLogText(logger) {
  return JSON.stringify(
    ['info', 'warn', 'error', 'fatal'].flatMap((lvl) => logger[lvl].mock.calls),
    (k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v),
  );
}

// ---------------------------------------------------------------- parseRateLimit

describe('parseRateLimit', () => {
  const { parseRateLimit } = require('../src/config');

  test.each([
    ['1', 1],
    ['60', 60],
    ['1000', 1000],
    [' 60 ', 60],
    ['\t42\n', 42],
    [60, 60],
  ])('%j -> %j', (raw, expected) => {
    expect(parseRateLimit(raw)).toBe(expected);
  });

  test.each([
    ['0'],
    ['00'],
    ['-1'],
    ['-60'],
    ['1.5'],
    ['60.0'],
    [''],
    ['   '],
    ['abc'],
    ['60abc'],
    ['6 0'],
    ['+60'],
    ['1e3'],
    ['0x10'],
    ['060'],
    [undefined],
    [null],
    [0],
    [-5],
    [1.5],
  ])('%j -> null', (raw) => {
    expect(parseRateLimit(raw)).toBeNull();
  });
});

// ---------------------------------------------------------------- loadConfig

describe('loadConfig REDIS_URL and RATE_LIMIT_PER_MIN', () => {
  const SECRET = 'hunter2-redis-pw';
  let config;
  let exitSpy;
  let fatalSpy;

  beforeEach(() => {
    config = require('../src/config');
    process.env.DATABASE_URL = 'postgres://db';
    process.env.RABBITMQ_URL = 'amqp://mq';
    process.env.API_KEYS = 'k1';
    process.env.REDIS_URL = `redis://:${SECRET}@cache:6379`;
    process.env.RATE_LIMIT_PER_MIN = '60';
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
    fatalSpy = jest.spyOn(config.logger, 'fatal').mockImplementation(() => {});
  });

  test.each([[undefined], ['']])('REDIS_URL=%j exits 1 naming REDIS_URL', (raw) => {
    if (raw === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = raw;
    expect(() => config.loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(fatalSpy).toHaveBeenCalledTimes(1);
    const [obj, msg] = fatalSpy.mock.calls[0];
    expect(obj.missing).toEqual(['REDIS_URL']);
    expect(msg).toContain('REDIS_URL');
    const text = JSON.stringify(fatalSpy.mock.calls);
    expect(text).not.toContain('postgres://');
    expect(text).not.toContain('amqp://');
  });

  test.each([['0'], ['-1'], ['1.5'], [''], ['   '], ['junk-value-77'], [undefined]])(
    'RATE_LIMIT_PER_MIN=%j exits 1 naming the variable without logging the value',
    (raw) => {
      if (raw === undefined) delete process.env.RATE_LIMIT_PER_MIN;
      else process.env.RATE_LIMIT_PER_MIN = raw;
      expect(() => config.loadConfig()).toThrow('process.exit called');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(fatalSpy).toHaveBeenCalledTimes(1);
      const text = JSON.stringify(fatalSpy.mock.calls);
      expect(text).toContain('RATE_LIMIT_PER_MIN');
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('redis://');
      if (raw && raw.trim()) expect(text).not.toContain(JSON.stringify(raw).slice(1, -1));
    },
  );

  test('valid values return redisUrl and an integer rateLimitPerMin, logging nothing', () => {
    process.env.RATE_LIMIT_PER_MIN = ' 25 ';
    const cfg = config.loadConfig();
    expect(cfg.redisUrl).toBe(`redis://:${SECRET}@cache:6379`);
    expect(cfg.rateLimitPerMin).toBe(25);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fatalSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- windowFor

describe('windowFor', () => {
  const { windowFor } = require('../src/middleware/rateLimit');

  test.each([
    [0, 0, 60],
    [1, 0, 60],
    [999, 0, 60],
    [1000, 0, 59],
    [30500, 0, 30],
    [58999, 0, 2],
    [59000, 0, 1],
    [59001, 0, 1],
    [59999, 0, 1],
    [60000, 1, 60],
    [1797506760000, 29958446, 60],
    [1797506760000 + 45250, 29958446, 15],
  ])('now=%d -> minute %d, retryAfter %d', (now, minute, retryAfter) => {
    expect(windowFor(now)).toEqual({ minute, retryAfter });
  });

  test('retryAfter is always a whole number from 1 to 60', () => {
    for (let now = 1797506760000; now < 1797506760000 + 120000; now += 37) {
      const { minute, retryAfter } = windowFor(now);
      expect(Number.isInteger(minute)).toBe(true);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
    }
  });
});

// ---------------------------------------------------------------- createRateLimiter

function fakeClient(execImpl) {
  const calls = [];
  const multiSpy = jest.fn(() => {
    const chain = {
      incr: jest.fn((key) => {
        calls.push(['incr', key]);
        return chain;
      }),
      expire: jest.fn((key, secs) => {
        calls.push(['expire', key, secs]);
        return chain;
      }),
      exec: jest.fn(async () => {
        calls.push(['exec']);
        return execImpl();
      }),
    };
    return chain;
  });
  return { client: { multi: multiSpy }, multiSpy, calls };
}

function fakeRes() {
  return { set: jest.fn() };
}

describe('createRateLimiter', () => {
  const NOW = 1797506760000 + 45250; // minute 29958446, 15 s left
  const KEY = 'secret-api-key-xyz';
  const RL_KEY = `rl:${KEY}:29958446`;
  let createRateLimiter;
  let logger;

  beforeEach(() => {
    ({ createRateLimiter } = require('../src/middleware/rateLimit'));
    ({ logger } = require('../src/config'));
    silence(logger);
  });

  function run({ exec, limit = 3, now = () => NOW, getClient } = {}) {
    const fake = fakeClient(exec);
    const mw = createRateLimiter({
      getClient: getClient || (() => fake.client),
      getLimit: () => limit,
      now,
    });
    const res = fakeRes();
    const next = jest.fn();
    return mw({ apiKey: KEY }, res, next).then(() => ({ ...fake, res, next }));
  }

  test('key is rl:<apiKey>:<minute>; INCR then EXPIRE key 60 in one MULTI', async () => {
    const { multiSpy, calls } = await run({
      exec: () => [
        [null, 1],
        [null, 1],
      ],
    });
    expect(multiSpy).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([['incr', RL_KEY], ['expire', RL_KEY, 60], ['exec']]);
  });

  test('reads the clock once', async () => {
    const now = jest.fn(() => NOW);
    await run({
      exec: () => [
        [null, 1],
        [null, 1],
      ],
      now,
    });
    expect(now).toHaveBeenCalledTimes(1);
  });

  test('key rolls over with the minute', async () => {
    const a = await run({
      exec: () => [
        [null, 1],
        [null, 1],
      ],
      now: () => 1797506760000 + 59999,
    });
    const b = await run({
      exec: () => [
        [null, 1],
        [null, 1],
      ],
      now: () => 1797506760000 + 60000,
    });
    expect(a.calls[0]).toEqual(['incr', `rl:${KEY}:29958446`]);
    expect(b.calls[0]).toEqual(['incr', `rl:${KEY}:29958447`]);
  });

  test.each([[1], [2], [3]])(
    'count %d <= limit 3 calls next() with no args and no header',
    async (count) => {
      const { next, res } = await run({
        exec: () => [
          [null, count],
          [null, 1],
        ],
      });
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0]).toEqual([]);
      expect(res.set).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  test('count above limit calls next(err) with status 429 and sets Retry-After', async () => {
    const { next, res } = await run({
      exec: () => [
        [null, 4],
        [null, 1],
      ],
    });
    expect(next).toHaveBeenCalledTimes(1);
    const [err] = next.mock.calls[0];
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(429);
    expect(err.message).toBe('Rate limit exceeded');
    expect(res.set).toHaveBeenCalledWith('Retry-After', '15');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('Retry-After is a whole-second string in 1..60', async () => {
    for (const offset of [0, 1, 59000, 59999, 30500]) {
      const { res } = await run({
        exec: () => [
          [null, 99],
          [null, 1],
        ],
        now: () => 1797506760000 + offset,
      });
      const value = res.set.mock.calls[0][1];
      expect(value).toMatch(/^\d+$/);
      expect(Number(value)).toBeGreaterThanOrEqual(1);
      expect(Number(value)).toBeLessThanOrEqual(60);
    }
  });

  const URL = 'redis://:hunter2-redis-pw@cache:6379';
  const failures = {
    'exec rejects': () => {
      const e = new Error(`connect ECONNREFUSED ${URL} for ${RL_KEY}`);
      e.code = 'ECONNREFUSED';
      throw e;
    },
    'exec returns null (aborted)': () => null,
    'INCR per-command error': () => {
      const e = new Error(`WRONGTYPE ${RL_KEY} ${URL}`);
      e.name = 'ReplyError';
      return [
        [e, null],
        [null, 1],
      ];
    },
    'EXPIRE per-command error': () => {
      const e = new Error(`ERR ${RL_KEY} ${URL}`);
      e.name = 'ReplyError';
      return [
        [null, 1],
        [e, null],
      ];
    },
  };

  test.each(Object.keys(failures))('%s: fails open with exactly one safe warn', async (name) => {
    const { next, res } = await run({ exec: failures[name], limit: 0 });
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
    expect(res.set).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [obj, msg] = logger.warn.mock.calls[0];
    expect(msg).toBe('rate limiter unavailable, allowing request');
    expect(Object.keys(obj).sort()).toEqual(['code', 'name']);
    const text = allLogText(logger);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('rl:');
    expect(text).not.toContain('redis://');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('ECONNREFUSED redis');
    expect(text).not.toContain('WRONGTYPE');
  });

  test('exec rejects: warn carries name and code only', async () => {
    await run({ exec: failures['exec rejects'] });
    expect(logger.warn.mock.calls[0][0]).toEqual({ name: 'Error', code: 'ECONNREFUSED' });
  });

  test('getClient throwing also fails open with one warn', async () => {
    const { next } = await run({
      exec: () => [
        [null, 1],
        [null, 1],
      ],
      getClient: () => {
        throw new Error(`bad url ${URL}`);
      },
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(allLogText(logger)).not.toContain('redis://');
  });
});

// ---------------------------------------------------------------- real getClient

describe('default rateLimit client', () => {
  function loadWithSpyRedis() {
    const instances = [];
    class SpyRedis {
      constructor(url, opts) {
        this.url = url;
        this.opts = opts;
        this.on = jest.fn(() => this);
        instances.push(this);
      }

      multi() {
        const chain = {
          incr: () => chain,
          expire: () => chain,
          exec: async () => [
            [null, 1],
            [null, 1],
          ],
        };
        return chain;
      }
    }
    let mod;
    jest.isolateModules(() => {
      jest.doMock('ioredis', () => SpyRedis);
      mod = require('../src/middleware/rateLimit');
    });
    return { mod, instances };
  }

  test('lazily builds one cached client from REDIS_URL with bounded options and a silent error listener', async () => {
    process.env.REDIS_URL = 'redis://cache-host:6379';
    process.env.RATE_LIMIT_PER_MIN = '5';
    const { mod, instances } = loadWithSpyRedis();
    expect(instances).toHaveLength(0);
    const next = jest.fn();
    await mod.rateLimit({ apiKey: 'k' }, fakeRes(), next);
    await mod.rateLimit({ apiKey: 'k' }, fakeRes(), next);
    expect(instances).toHaveLength(1);
    const [c] = instances;
    expect(c.url).toBe('redis://cache-host:6379');
    expect(c.opts).toEqual({ maxRetriesPerRequest: 1, commandTimeout: 1000, connectTimeout: 2000 });
    expect(c.opts).not.toHaveProperty('enableOfflineQueue');
    expect(c.on).toHaveBeenCalledWith('error', expect.any(Function));
    const handler = c.on.mock.calls.find(([ev]) => ev === 'error')[1];
    expect(() => handler(new Error('boom'))).not.toThrow();
    expect(next).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------- app wiring

describe('app wiring /jobs: key check, then limiter, then validation', () => {
  const KEY = 'wire-key-secret';
  const ID = '33333333-3333-4333-8333-333333333333';

  function loadApp(limit) {
    process.env.API_KEYS = KEY;
    process.env.RATE_LIMIT_PER_MIN = String(limit);
    process.env.REDIS_URL = 'redis://127.0.0.1:1';
    const counts = new Map();
    const multi = jest.fn(() => {
      let k;
      const chain = {
        incr: (key) => {
          k = key;
          return chain;
        },
        expire: () => chain,
        exec: async () => {
          const n = (counts.get(k) || 0) + 1;
          counts.set(k, n);
          return [
            [null, n],
            [null, 1],
          ];
        },
      };
      return chain;
    });
    class FakeRedis {
      constructor() {
        this.multi = multi;
      }

      on() {
        return this;
      }
    }
    const prisma = {
      job: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }) => ({ id: ID, text: data.text })),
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
      jest.doMock('ioredis', () => FakeRedis);
      jest.doMock('../src/db', () => prisma);
      jest.doMock('../src/queue/publisher', () => publisher);
      ({ logger } = require('../src/config'));
      silence(logger);
      app = require('../src/app');
    });
    return { app, prisma, publisher, multi, counts, logger };
  }

  const post = (app, body, key = KEY) => {
    const r = request(app).post('/jobs').set('Content-Type', 'application/json');
    if (key) r.set('X-API-Key', key);
    return r.send(body);
  };

  test('missing or wrong key gets 401 and never reaches the limiter', async () => {
    const { app, multi } = loadApp(1);
    const a = await post(app, { text: 'hi' }, null);
    const b = await post(app, { text: 'hi' }, 'wrong-key');
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(multi).not.toHaveBeenCalled();
  });

  test('over the limit: 401 still wins for a bad key', async () => {
    const { app } = loadApp(1);
    await post(app, { text: 'hi' });
    const res = await post(app, { text: 'hi' }, 'wrong-key');
    expect(res.status).toBe(401);
  });

  test('under the limit an invalid body gets 400 (validation runs after the limiter)', async () => {
    const { app, multi, prisma } = loadApp(5);
    const res = await post(app, {});
    expect(res.status).toBe(400);
    expect(multi).toHaveBeenCalledTimes(1);
    expect(prisma.job.create).not.toHaveBeenCalled();
  });

  test('limit+1th request gets 429 with Retry-After and JSON body; limiter key is rl:<key>:<minute>', async () => {
    const { app, prisma, counts } = loadApp(2);
    expect((await post(app, { text: 'one' })).status).toBe(202);
    expect((await post(app, { text: 'two' })).status).toBe(202);
    const res = await post(app, { text: 'three' });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'Rate limit exceeded' });
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    const ra = Number(res.headers['retry-after']);
    expect(ra).toBeGreaterThanOrEqual(1);
    expect(ra).toBeLessThanOrEqual(60);
    expect(prisma.job.create).toHaveBeenCalledTimes(2);
    const keys = [...counts.keys()];
    expect(keys.length).toBeGreaterThanOrEqual(1);
    for (const k of keys) expect(k).toMatch(new RegExp(`^rl:${KEY}:\\d+$`));
  });

  test('over the limit an invalid body gets 429, not 400, and never touches the db', async () => {
    const { app, prisma, publisher } = loadApp(1);
    expect((await post(app, { text: 'ok' })).status).toBe(202);
    prisma.job.create.mockClear();
    publisher.publish.mockClear();
    for (const body of [{}, { text: '' }, { text: 'x'.repeat(2001) }]) {
      const res = await post(app, body);
      expect(res.status).toBe(429);
      expect(res.body).toEqual({ error: 'Rate limit exceeded' });
    }
    expect(prisma.job.create).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  test('GET /jobs/:id is limited too', async () => {
    const { app, prisma } = loadApp(1);
    const get = () => request(app).get(`/jobs/${ID}`).set('X-API-Key', KEY);
    expect((await get()).status).toBe(404);
    const res = await get();
    expect(res.status).toBe(429);
    expect(prisma.job.findUnique).toHaveBeenCalledTimes(1);
  });

  test('routes outside /jobs do not hit the limiter', async () => {
    const { app, multi } = loadApp(1);
    const res = await request(app).get('/nope').set('X-API-Key', KEY);
    expect(res.status).toBe(404);
    expect(multi).not.toHaveBeenCalled();
  });

  test('logs never contain the API key or the rl: key', async () => {
    const { app, logger } = loadApp(1);
    await post(app, { text: 'ok' });
    await post(app, { text: 'ok' });
    const text = allLogText(logger);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('rl:');
  });
});
