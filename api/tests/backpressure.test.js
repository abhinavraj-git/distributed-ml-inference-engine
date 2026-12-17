const { EventEmitter } = require('events');
const request = require('supertest');

// f7-3: queue-depth backpressure. amqplib, src/db and the publisher are mocked,
// so nothing connects to RabbitMQ, Postgres or Redis. URLs are never printed.

const ENV_NAMES = [
  'DATABASE_URL',
  'RABBITMQ_URL',
  'API_KEYS',
  'REDIS_URL',
  'RATE_LIMIT_PER_MIN',
  'MAX_QUEUE_DEPTH',
];
const savedEnv = Object.fromEntries(ENV_NAMES.map((n) => [n, process.env[n]]));

afterEach(() => {
  jest.useRealTimers();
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

// ---------------------------------------------------------------- parsePositiveInt

describe('parsePositiveInt', () => {
  const { parsePositiveInt, parseRateLimit } = require('../src/config');

  test.each([
    ['1', 1],
    ['5', 5],
    ['5000', 5000],
    [' 42 ', 42],
    [7, 7],
  ])('%j -> %j', (raw, expected) => {
    expect(parsePositiveInt(raw)).toBe(expected);
  });

  test.each([
    ['0'],
    ['-1'],
    ['-5000'],
    ['1.5'],
    ['5000.0'],
    [''],
    ['   '],
    ['abc'],
    [undefined],
    [null],
    [0],
    [-3],
    [2.5],
  ])('%j -> null', (raw) => {
    expect(parsePositiveInt(raw)).toBeNull();
  });

  test('parseRateLimit is still exported and behaves the same', () => {
    expect(typeof parseRateLimit).toBe('function');
    for (const raw of ['1', '60', ' 9 ', '0', '-1', '1.5', '', undefined]) {
      expect(parseRateLimit(raw)).toBe(parsePositiveInt(raw));
    }
  });
});

// ---------------------------------------------------------------- loadConfig MAX_QUEUE_DEPTH

describe('loadConfig MAX_QUEUE_DEPTH', () => {
  let config;
  let exitSpy;
  let fatalSpy;

  beforeEach(() => {
    config = require('../src/config');
    process.env.DATABASE_URL = 'postgres://db';
    process.env.RABBITMQ_URL = 'amqp://mq';
    process.env.API_KEYS = 'k1';
    process.env.REDIS_URL = 'redis://cache:6379';
    process.env.RATE_LIMIT_PER_MIN = '60';
    process.env.MAX_QUEUE_DEPTH = '5000';
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
    fatalSpy = jest.spyOn(config.logger, 'fatal').mockImplementation(() => {});
  });

  test.each([[undefined], [''], ['0'], ['-1'], ['1.5'], ['   '], ['lots']])(
    'MAX_QUEUE_DEPTH=%j exits 1 with a fatal log naming the variable',
    (raw) => {
      if (raw === undefined) delete process.env.MAX_QUEUE_DEPTH;
      else process.env.MAX_QUEUE_DEPTH = raw;
      expect(() => config.loadConfig()).toThrow('process.exit called');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(fatalSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(fatalSpy.mock.calls)).toContain('MAX_QUEUE_DEPTH');
    },
  );

  test('valid value returns integer maxQueueDepth and logs nothing', () => {
    process.env.MAX_QUEUE_DEPTH = ' 5 ';
    const cfg = config.loadConfig();
    expect(cfg.maxQueueDepth).toBe(5);
    expect(cfg.rateLimitPerMin).toBe(60);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fatalSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- publisher.depth()

const URL = 'amqp://guest:hunter2-mq-pw@rabbit:5672';

function makeChannel(extra = {}) {
  const ch = new EventEmitter();
  ch.close = jest.fn(async () => {
    ch.emit('close');
  });
  Object.assign(ch, extra);
  return ch;
}

function makeFakeAmqp({ checkQueue } = {}) {
  const confirm = makeChannel({
    assertExchange: jest.fn(async () => ({})),
    assertQueue: jest.fn(async (q) => ({ queue: q })),
    bindQueue: jest.fn(async () => ({})),
    sendToQueue: jest.fn((q, buf, opts, cb) => {
      cb(null);
      return true;
    }),
    checkQueue: jest.fn(async () => {
      throw new Error('checkQueue must not run on the confirm channel');
    }),
  });
  const plainChannels = [];
  const conn = new EventEmitter();
  conn.createConfirmChannel = jest.fn(async () => confirm);
  conn.createChannel = jest.fn(async () => {
    const ch = makeChannel({
      checkQueue: jest.fn(
        checkQueue || (async (q) => ({ queue: q, messageCount: 7, consumerCount: 0 })),
      ),
    });
    plainChannels.push(ch);
    return ch;
  });
  conn.close = jest.fn(async () => {});
  const amqp = { connect: jest.fn(async () => conn) };
  return { amqp, conn, confirm, plainChannels };
}

async function loadPublisher(opts) {
  process.env.RABBITMQ_URL = URL;
  const fake = makeFakeAmqp(opts);
  let publisher;
  let logger;
  jest.isolateModules(() => {
    jest.doMock('amqplib', () => fake.amqp);
    ({ logger } = require('../src/config'));
    silence(logger);
    publisher = require('../src/queue/publisher');
  });
  await publisher.init();
  return { publisher, logger, ...fake };
}

// Lets pending promise callbacks run while fake timers are installed.
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('publisher.depth()', () => {
  test('exports depth alongside init, publish, close', async () => {
    const { publisher } = await loadPublisher();
    expect(Object.keys(publisher).sort()).toEqual(['close', 'depth', 'init', 'publish']);
  });

  test('returns messageCount from checkQueue(inference.jobs) on a separate createChannel channel', async () => {
    const { publisher, conn, confirm, plainChannels, logger } = await loadPublisher();
    await expect(publisher.depth()).resolves.toBe(7);
    expect(conn.createChannel).toHaveBeenCalledTimes(1);
    expect(conn.createConfirmChannel).toHaveBeenCalledTimes(1);
    expect(plainChannels).toHaveLength(1);
    expect(plainChannels[0]).not.toBe(confirm);
    expect(plainChannels[0].checkQueue).toHaveBeenCalledWith('inference.jobs');
    expect(confirm.checkQueue).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('caches for 1 s: a call within 1 s reuses the value, after >1 s it checks again', async () => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
    let n = 0;
    const { publisher, plainChannels } = await loadPublisher({
      checkQueue: async (q) => ({ queue: q, messageCount: ++n, consumerCount: 0 }),
    });
    await expect(publisher.depth()).resolves.toBe(1);
    jest.advanceTimersByTime(999);
    await expect(publisher.depth()).resolves.toBe(1);
    expect(plainChannels[0].checkQueue).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(2);
    await expect(publisher.depth()).resolves.toBe(2);
    expect(plainChannels[0].checkQueue).toHaveBeenCalledTimes(2);
    // Same depth channel is reused across checks.
    expect(plainChannels).toHaveLength(1);
  });

  test('concurrent calls share one checkQueue call', async () => {
    let release;
    const { publisher, plainChannels } = await loadPublisher({
      checkQueue: (q) =>
        new Promise((resolve) => {
          release = () => resolve({ queue: q, messageCount: 3, consumerCount: 0 });
        }),
    });
    const calls = [publisher.depth(), publisher.depth(), publisher.depth()];
    await flush();
    release();
    await expect(Promise.all(calls)).resolves.toEqual([3, 3, 3]);
    expect(plainChannels).toHaveLength(1);
    expect(plainChannels[0].checkQueue).toHaveBeenCalledTimes(1);
  });

  test('checkQueue rejection resolves null, logs one safe warn, and caches the failure for 1 s', async () => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
    let fail = true;
    const { publisher, plainChannels, logger } = await loadPublisher({
      checkQueue: async (q) => {
        if (fail) {
          const e = new Error(`NOT_FOUND - no queue '${q}' at ${URL}`);
          e.code = 404;
          throw e;
        }
        return { queue: q, messageCount: 4, consumerCount: 0 };
      },
    });
    await expect(publisher.depth()).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [obj, msg] = logger.warn.mock.calls[0];
    expect(obj).toEqual({ name: 'Error', code: 404 });
    expect(msg).toBe('queue depth unavailable, allowing request');
    const text = allLogText(logger);
    expect(text).not.toContain('amqp://');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('NOT_FOUND');

    fail = false;
    jest.advanceTimersByTime(500);
    await expect(publisher.depth()).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(plainChannels[0].checkQueue).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(600);
    await expect(publisher.depth()).resolves.toBe(4);
    expect(plainChannels[0].checkQueue).toHaveBeenCalledTimes(2);
  });

  test('times out after 1000 ms and resolves null', async () => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
    const { publisher, logger } = await loadPublisher({
      checkQueue: () => new Promise(() => {}),
    });
    const p = publisher.depth();
    await flush();
    jest.advanceTimersByTime(999);
    await flush();
    let settled = false;
    p.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    jest.advanceTimersByTime(1);
    await expect(p).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toEqual({ name: 'TimeoutError', code: undefined });
  });

  test('timeout timer is cleared on success (no pending timers)', async () => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
    const { publisher } = await loadPublisher();
    // Only count timers created by depth(), not by unrelated module setup.
    const before = jest.getTimerCount();
    const clearSpy = jest.spyOn(global, 'clearTimeout');
    await expect(publisher.depth()).resolves.toBe(7);
    expect(jest.getTimerCount()).toBe(before);
    expect(clearSpy).toHaveBeenCalled();
  });

  test('no connection resolves null without throwing', async () => {
    process.env.RABBITMQ_URL = URL;
    let publisher;
    let logger;
    jest.isolateModules(() => {
      jest.doMock('amqplib', () => makeFakeAmqp().amqp);
      ({ logger } = require('../src/config'));
      silence(logger);
      publisher = require('../src/queue/publisher');
    });
    await expect(publisher.depth()).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(allLogText(logger)).not.toContain('amqp://');
  });

  test('depth failure closing its channel does not affect the confirm channel or publish()', async () => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
    const fake = await loadPublisher({
      checkQueue: async () => {
        const e = new Error('NOT_FOUND');
        e.code = 404;
        throw e;
      },
    });
    const { publisher, confirm, conn } = fake;
    // Simulate the broker closing the channel the failed check ran on.
    const origCreate = conn.createChannel.getMockImplementation();
    conn.createChannel.mockImplementation(async () => {
      const ch = await origCreate();
      const cq = ch.checkQueue.getMockImplementation();
      ch.checkQueue.mockImplementation(async (q) => {
        try {
          return await cq(q);
        } catch (err) {
          ch.emit('error', err);
          ch.emit('close');
          throw err;
        }
      });
      return ch;
    });

    await expect(publisher.depth()).resolves.toBeNull();
    expect(confirm.close).not.toHaveBeenCalled();
    await expect(publisher.publish({ jobId: 'j1', text: 'hi' })).resolves.toBeUndefined();
    expect(confirm.sendToQueue).toHaveBeenCalledTimes(1);

    // Next check after the TTL opens a fresh depth channel.
    jest.advanceTimersByTime(1001);
    await expect(publisher.depth()).resolves.toBeNull();
    expect(conn.createChannel).toHaveBeenCalledTimes(2);
    await expect(publisher.publish({ jobId: 'j2', text: 'hi' })).resolves.toBeUndefined();
  });

  test('close() closes the depth channel and resets the cache', async () => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
    let n = 0;
    const { publisher, plainChannels, conn } = await loadPublisher({
      checkQueue: async (q) => ({ queue: q, messageCount: ++n, consumerCount: 0 }),
    });
    await expect(publisher.depth()).resolves.toBe(1);
    await publisher.close();
    expect(plainChannels[0].close).toHaveBeenCalledTimes(1);

    // Without a connection, the cache must not hand back the old value.
    await expect(publisher.depth()).resolves.toBeNull();

    await publisher.init();
    jest.advanceTimersByTime(1001);
    await expect(publisher.depth()).resolves.toBe(2);
    expect(conn.createChannel).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------- POST /jobs backpressure

describe('POST /jobs backpressure (mocked db and publisher)', () => {
  const KEY = 'bp-key-1';
  const ID = '44444444-4444-4444-8444-444444444444';

  function loadApp({ depth, limit = '5' }) {
    process.env.API_KEYS = KEY;
    process.env.MAX_QUEUE_DEPTH = limit;
    const order = [];
    const prisma = {
      job: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }) => {
          order.push('create');
          return { id: ID, text: data.text };
        }),
        update: jest.fn(async () => ({})),
      },
    };
    const publisher = {
      init: jest.fn(),
      publish: jest.fn(async () => {
        order.push('publish');
      }),
      depth: jest.fn(async () => {
        order.push('depth');
        return depth;
      }),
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
    return { app, prisma, publisher, order, logger };
  }

  const post = (app, body) =>
    request(app)
      .post('/jobs')
      .set('Content-Type', 'application/json')
      .set('X-API-Key', KEY)
      .send(body);

  test.each([[{}], [{ text: '' }], [{ text: 'x'.repeat(2001) }], [{ text: 5 }]])(
    'invalid body %j gets 400 and depth() is not called',
    async (body) => {
      const { app, publisher, prisma } = loadApp({ depth: 999 });
      const res = await post(app, body);
      expect(res.status).toBe(400);
      expect(publisher.depth).not.toHaveBeenCalled();
      expect(prisma.job.create).not.toHaveBeenCalled();
    },
  );

  test('depth above MAX_QUEUE_DEPTH gets 503 JSON with Retry-After: 5 and no insert', async () => {
    const { app, publisher, prisma } = loadApp({ depth: 6, limit: '5' });
    const res = await post(app, { text: 'hello' });
    expect(res.status).toBe(503);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.body).toHaveProperty('error');
    expect(publisher.depth).toHaveBeenCalledTimes(1);
    expect(prisma.job.create).not.toHaveBeenCalled();
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  test('depth equal to MAX_QUEUE_DEPTH gets 202 and inserts after the depth check', async () => {
    const { app, prisma, order } = loadApp({ depth: 5, limit: '5' });
    const res = await post(app, { text: 'hello' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ jobId: ID, status: 'queued' });
    expect(res.headers['retry-after']).toBeUndefined();
    expect(prisma.job.create).toHaveBeenCalledTimes(1);
    expect(order.slice(0, 3)).toEqual(['depth', 'create', 'publish']);
  });

  test('depth below the limit gets 202', async () => {
    const { app, prisma } = loadApp({ depth: 0, limit: '5' });
    const res = await post(app, { text: 'hello' });
    expect(res.status).toBe(202);
    expect(prisma.job.create).toHaveBeenCalledTimes(1);
  });

  test('depth null (unknown) fails open: 202 and insert', async () => {
    const { app, prisma, publisher } = loadApp({ depth: null, limit: '1' });
    const res = await post(app, { text: 'hello' });
    expect(res.status).toBe(202);
    expect(publisher.depth).toHaveBeenCalledTimes(1);
    expect(prisma.job.create).toHaveBeenCalledTimes(1);
  });
});
