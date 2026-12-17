// server.js sweeper wiring tests (f8-1). The publisher, app and sweeper are
// mocked, and process.once is captured, so no real signal handlers, timers,
// connections or ports are created.

const FAKE_DB = 'postgresql://app:pw@127.0.0.1:1/inference';
const FAKE_MQ = 'amqp://app:pw@127.0.0.1:1/';

const saved = {
  db: process.env.DATABASE_URL,
  mq: process.env.RABBITMQ_URL,
  keys: process.env.API_KEYS,
};

function flush() {
  return new Promise((r) => setImmediate(r));
}

function loadServer({ initImpl = async () => {}, stopImpl = async () => {} } = {}) {
  const order = [];
  const handlers = {};
  const publisher = {
    init: jest.fn(async () => {
      order.push('init');
      return initImpl();
    }),
    publish: jest.fn(),
    depth: jest.fn(),
    close: jest.fn(),
  };
  const sweeper = {
    start: jest.fn(() => order.push('sweeper.start')),
    stop: jest.fn(async () => {
      order.push('sweeper.stop:begin');
      await stopImpl();
      order.push('sweeper.stop:end');
    }),
    sweepOnce: jest.fn(),
  };
  const app = {
    listen: jest.fn((port, cb) => {
      order.push('listen');
      if (cb) cb();
    }),
  };
  const exit = jest.spyOn(process, 'exit').mockImplementation((code) => {
    order.push(`exit:${code}`);
  });
  const once = jest.spyOn(process, 'once').mockImplementation((event, fn) => {
    handlers[event] = fn;
    return process;
  });
  let logger;
  jest.isolateModules(() => {
    jest.doMock('../src/queue/publisher', () => publisher);
    jest.doMock('../src/app', () => app);
    jest.doMock('../src/jobs/sweeper', () => sweeper);
    jest.doMock('../src/middleware/rateLimit', () => ({ close: jest.fn(async () => {}) }));
    jest.doMock('../src/db', () => ({ $disconnect: jest.fn(async () => {}) }));
    ({ logger } = require('../src/config'));
    for (const lvl of ['info', 'warn', 'error', 'fatal']) {
      jest.spyOn(logger, lvl).mockImplementation((obj, msg) => {
        const text = typeof obj === 'string' ? obj : msg;
        if (text === 'shutdown started' || text === 'shutdown complete') order.push(`log:${text}`);
      });
    }
    require('../src/server');
  });
  return { publisher, sweeper, app, exit, once, handlers, logger, order };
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

describe('src/server.js sweeper wiring', () => {
  test('starts the sweeper once, after publisher.init and before listen', async () => {
    const { sweeper, order, exit } = loadServer();
    await flush();
    expect(sweeper.start).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['init', 'sweeper.start', 'listen']);
    expect(exit).not.toHaveBeenCalled();
  });

  test('does not start the sweeper before publisher.init resolves', async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const { sweeper } = loadServer({ initImpl: () => gate });
    await flush();
    expect(sweeper.start).not.toHaveBeenCalled();
    release();
    await flush();
    expect(sweeper.start).toHaveBeenCalledTimes(1);
  });

  test('registers one-shot SIGTERM and SIGINT handlers', async () => {
    const { once, handlers } = loadServer();
    await flush();
    const events = once.mock.calls.map((c) => c[0]);
    expect(events).toEqual(expect.arrayContaining(['SIGTERM', 'SIGINT']));
    expect(typeof handlers.SIGTERM).toBe('function');
    expect(typeof handlers.SIGINT).toBe('function');
  });

  test.each(['SIGTERM', 'SIGINT'])(
    '%s logs shutdown started, awaits sweeper.stop, logs shutdown complete, then exits 0',
    async (signal) => {
      let release;
      const gate = new Promise((r) => {
        release = r;
      });
      const { sweeper, handlers, exit, logger, order } = loadServer({ stopImpl: () => gate });
      await flush();
      order.length = 0;

      handlers[signal]();
      await flush();
      expect(sweeper.stop).toHaveBeenCalledTimes(1);
      expect(exit).not.toHaveBeenCalled();

      release();
      await flush();
      expect(order).toEqual([
        'log:shutdown started',
        'sweeper.stop:begin',
        'sweeper.stop:end',
        'log:shutdown complete',
        'exit:0',
      ]);
      expect(exit).toHaveBeenCalledWith(0);
      const call = logger.info.mock.calls.find((c) => c[1] === 'shutdown started');
      expect(call[0]).toEqual({ signal });
    },
  );
});
