// server.js graceful shutdown tests (f8-2). The publisher, app, sweeper, rate
// limiter and db are mocked, process.once and process.exit are captured, so no
// real signal handlers, connections or ports are created.

const SECRET = 'hunter2-supersecret-pw';
const FAKE_DB = `postgresql://app:${SECRET}@127.0.0.1:1/inference`;
const FAKE_MQ = `amqp://app:${SECRET}@127.0.0.1:1/`;

const saved = {
  db: process.env.DATABASE_URL,
  mq: process.env.RABBITMQ_URL,
  keys: process.env.API_KEYS,
};

function flush() {
  return new Promise((r) => setImmediate(r));
}

async function flushMany(n = 5) {
  for (let i = 0; i < n; i += 1) await flush();
}

function makeServer({ listening = true, closeErr = null, holdClose = false } = {}) {
  const order = [];
  let releaseClose;
  const server = {
    listening,
    close: jest.fn((cb) => {
      order.push('http.close');
      if (holdClose) {
        releaseClose = () => cb(closeErr);
      } else {
        cb(closeErr);
      }
    }),
    closeIdleConnections: jest.fn(() => order.push('http.closeIdle')),
  };
  return { server, order, release: () => releaseClose() };
}

function loadServer({
  initImpl = async () => {},
  serverOpts = {},
  listenReturnsNull = false,
  fail = {},
} = {}) {
  const { server, order, release } = makeServer(serverOpts);
  const handlers = {};
  const step = (name) =>
    jest.fn(async () => {
      order.push(name);
      if (fail[name]) throw fail[name];
    });
  const publisher = {
    init: jest.fn(async () => {
      order.push('init');
      return initImpl();
    }),
    publish: jest.fn(),
    depth: jest.fn(),
    close: step('rabbitmq'),
  };
  const sweeper = { start: jest.fn(), stop: step('sweeper'), sweepOnce: jest.fn() };
  const rateLimitMod = {
    rateLimit: (req, res, next) => next(),
    createRateLimiter: jest.fn(),
    windowFor: jest.fn(),
    close: step('redis'),
  };
  const db = { $disconnect: step('prisma') };
  const app = {
    listen: jest.fn((port, cb) => {
      if (cb) cb();
      return listenReturnsNull ? null : server;
    }),
  };
  const exit = jest.spyOn(process, 'exit').mockImplementation((code) => {
    order.push(`exit:${code}`);
  });
  jest.spyOn(process, 'once').mockImplementation((event, fn) => {
    handlers[event] = fn;
    return process;
  });
  const timers = [];
  const realSetTimeout = global.setTimeout;
  const setTimeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms, ...rest) => {
    if (ms === 8000) {
      const t = { fn, ms, unref: jest.fn(() => t) };
      timers.push(t);
      return t;
    }
    return realSetTimeout(fn, ms, ...rest);
  });
  let logger;
  jest.isolateModules(() => {
    jest.doMock('../src/queue/publisher', () => publisher);
    jest.doMock('../src/app', () => app);
    jest.doMock('../src/jobs/sweeper', () => sweeper);
    jest.doMock('../src/middleware/rateLimit', () => rateLimitMod);
    jest.doMock('../src/db', () => db);
    ({ logger } = require('../src/config'));
    for (const lvl of ['info', 'warn', 'error', 'fatal']) {
      jest.spyOn(logger, lvl).mockImplementation((obj, msg) => {
        const m = typeof obj === 'string' ? obj : msg;
        if (m === 'shutdown started' || m === 'shutdown complete') order.push(`log:${m}`);
      });
    }
    require('../src/server');
  });
  return {
    server,
    order,
    release,
    handlers,
    exit,
    logger,
    timers,
    setTimeoutSpy,
    publisher,
    sweeper,
    rateLimitMod,
    db,
  };
}

function allLogText(logger) {
  return JSON.stringify(
    ['info', 'warn', 'error', 'fatal'].flatMap((lvl) => logger[lvl].mock.calls),
    (k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v),
  );
}

beforeEach(() => {
  process.env.DATABASE_URL = FAKE_DB;
  process.env.RABBITMQ_URL = FAKE_MQ;
  process.env.API_KEYS = 'test-key-1';
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetModules();
  if (saved.db === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved.db;
  if (saved.mq === undefined) delete process.env.RABBITMQ_URL;
  else process.env.RABBITMQ_URL = saved.mq;
  if (saved.keys === undefined) delete process.env.API_KEYS;
  else process.env.API_KEYS = saved.keys;
});

describe('src/server.js shutdown sequence', () => {
  test.each(['SIGTERM', 'SIGINT'])(
    '%s closes http, sweeper, rabbitmq, redis, prisma in order, then exits 0',
    async (signal) => {
      const ctx = loadServer();
      await flushMany();
      ctx.order.length = 0;

      ctx.handlers[signal]();
      await flushMany();

      expect(ctx.order).toEqual([
        'log:shutdown started',
        'http.close',
        'http.closeIdle',
        'sweeper',
        'rabbitmq',
        'redis',
        'prisma',
        'log:shutdown complete',
        'exit:0',
      ]);
      expect(ctx.exit).toHaveBeenCalledTimes(1);
      const started = ctx.logger.info.mock.calls.find((c) => c[1] === 'shutdown started');
      expect(started[0]).toEqual({ signal });
    },
  );

  test('waits for in-flight http requests before stopping the sweeper', async () => {
    const ctx = loadServer({ serverOpts: { holdClose: true } });
    await flushMany();
    ctx.handlers.SIGTERM();
    await flushMany();
    expect(ctx.server.close).toHaveBeenCalledTimes(1);
    expect(ctx.server.closeIdleConnections).toHaveBeenCalledTimes(1);
    expect(ctx.sweeper.stop).not.toHaveBeenCalled();
    expect(ctx.exit).not.toHaveBeenCalled();

    ctx.release();
    await flushMany();
    expect(ctx.sweeper.stop).toHaveBeenCalledTimes(1);
    expect(ctx.db.$disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.exit).toHaveBeenCalledWith(0);
  });

  test('skips server.close when the server is not listening', async () => {
    const ctx = loadServer({ serverOpts: { listening: false } });
    await flushMany();
    ctx.handlers.SIGTERM();
    await flushMany();
    expect(ctx.server.close).not.toHaveBeenCalled();
    expect(ctx.server.closeIdleConnections).not.toHaveBeenCalled();
    expect(ctx.rateLimitMod.close).toHaveBeenCalledTimes(1);
    expect(ctx.exit).toHaveBeenCalledWith(0);
  });

  test('resolves closeServer when shutdown happens before listen', async () => {
    let releaseInit;
    const gate = new Promise((r) => {
      releaseInit = r;
    });
    const ctx = loadServer({ initImpl: () => gate });
    await flushMany();
    ctx.handlers.SIGTERM();
    await flushMany();
    expect(ctx.server.close).not.toHaveBeenCalled();
    expect(ctx.publisher.close).toHaveBeenCalledTimes(1);
    expect(ctx.exit).toHaveBeenCalledWith(0);
    releaseInit();
    await flushMany();
  });

  test('a second signal is a no-op', async () => {
    const ctx = loadServer();
    await flushMany();
    ctx.handlers.SIGTERM();
    ctx.handlers.SIGINT();
    await flushMany();
    expect(ctx.sweeper.stop).toHaveBeenCalledTimes(1);
    expect(ctx.publisher.close).toHaveBeenCalledTimes(1);
    expect(ctx.rateLimitMod.close).toHaveBeenCalledTimes(1);
    expect(ctx.db.$disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.exit).toHaveBeenCalledTimes(1);
    const starts = ctx.logger.info.mock.calls.filter((c) => c[1] === 'shutdown started');
    expect(starts).toHaveLength(1);
  });

  test.each(['sweeper', 'rabbitmq', 'redis', 'prisma'])(
    'a failing %s step is logged safely, later steps still run, exit 1',
    async (failing) => {
      const err = new Error(`boom ${FAKE_MQ}`);
      err.code = 'ECONNRESET';
      const ctx = loadServer({ fail: { [failing]: err } });
      await flushMany();
      ctx.handlers.SIGTERM();
      await flushMany();

      expect(ctx.sweeper.stop).toHaveBeenCalledTimes(1);
      expect(ctx.publisher.close).toHaveBeenCalledTimes(1);
      expect(ctx.rateLimitMod.close).toHaveBeenCalledTimes(1);
      expect(ctx.db.$disconnect).toHaveBeenCalledTimes(1);
      expect(ctx.exit).toHaveBeenCalledTimes(1);
      expect(ctx.exit).toHaveBeenCalledWith(1);
      expect(ctx.order.slice(-2)).toEqual(['log:shutdown complete', 'exit:1']);

      const errCall = ctx.logger.error.mock.calls.find((c) => c[1] === 'shutdown step failed');
      expect(errCall[0]).toEqual({ step: failing, name: 'Error', code: 'ECONNRESET' });
      const text = allLogText(ctx.logger);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('amqp://');
      expect(text).not.toContain('boom');
    },
  );

  test('a failing http close is logged as step http and exits 1', async () => {
    const err = new Error('not running');
    err.code = 'ERR_SERVER_NOT_RUNNING';
    const ctx = loadServer({ serverOpts: { closeErr: err } });
    await flushMany();
    ctx.handlers.SIGTERM();
    await flushMany();
    const errCall = ctx.logger.error.mock.calls.find((c) => c[1] === 'shutdown step failed');
    expect(errCall[0]).toEqual({ step: 'http', name: 'Error', code: 'ERR_SERVER_NOT_RUNNING' });
    expect(ctx.sweeper.stop).toHaveBeenCalledTimes(1);
    expect(ctx.exit).toHaveBeenCalledWith(1);
  });

  test('arms an unref’d 8 s force-exit timer that logs fatal and exits 1', async () => {
    const ctx = loadServer({ serverOpts: { holdClose: true } });
    await flushMany();
    ctx.handlers.SIGTERM();
    await flushMany();
    expect(ctx.timers).toHaveLength(1);
    expect(ctx.timers[0].ms).toBe(8000);
    expect(ctx.timers[0].unref).toHaveBeenCalledTimes(1);
    expect(ctx.exit).not.toHaveBeenCalled();

    ctx.timers[0].fn();
    expect(ctx.exit).toHaveBeenCalledWith(1);
    expect(ctx.logger.fatal).toHaveBeenCalled();
    const text = allLogText(ctx.logger);
    expect(text).not.toContain(SECRET);
  });
});

describe('src/server.js main().catch', () => {
  test('a rejection after init logs fatal with name/code only and exits 1', async () => {
    // sweeper.start throws inside main(), after the init try/catch.
    const err = new Error(`start failed ${FAKE_DB}`);
    err.code = 'EFATAL';
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    jest.spyOn(process, 'once').mockImplementation(() => process);
    let logger;
    jest.isolateModules(() => {
      jest.doMock('../src/queue/publisher', () => ({
        init: jest.fn(async () => {}),
        close: jest.fn(),
      }));
      jest.doMock('../src/app', () => ({ listen: jest.fn() }));
      jest.doMock('../src/jobs/sweeper', () => ({
        start: jest.fn(() => {
          throw err;
        }),
        stop: jest.fn(),
      }));
      jest.doMock('../src/middleware/rateLimit', () => ({ close: jest.fn() }));
      ({ logger } = require('../src/config'));
      for (const lvl of ['info', 'warn', 'error', 'fatal']) {
        jest.spyOn(logger, lvl).mockImplementation(() => {});
      }
      require('../src/server');
    });
    await flushMany();

    expect(exit).toHaveBeenCalledWith(1);
    const call = logger.fatal.mock.calls.find((c) => c[1] === 'fatal error');
    expect(call).toBeDefined();
    expect(call[0]).toEqual({ name: 'Error', code: 'EFATAL' });
    const text = allLogText(logger);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('postgresql://');
  });
});
