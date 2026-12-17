// server.js tests (f3-1). The publisher and app are mocked, so nothing
// connects to RabbitMQ and nothing listens on a port. URLs are never printed.

const SECRET = 'hunter2-supersecret-pw';
const FAKE_MQ = `amqp://app:${SECRET}@127.0.0.1:1/`;
const FAKE_DB = `postgresql://app:${SECRET}@127.0.0.1:1/inference`;

const saved = {
  db: process.env.DATABASE_URL,
  mq: process.env.RABBITMQ_URL,
  keys: process.env.API_KEYS,
};

function flush() {
  return new Promise((r) => setImmediate(r));
}

function loadServer(initImpl) {
  const order = [];
  const publisher = {
    init: jest.fn(async () => {
      order.push('init');
      return initImpl();
    }),
    publish: jest.fn(),
    close: jest.fn(),
  };
  const app = {
    listen: jest.fn((port, cb) => {
      order.push('listen');
      if (cb) cb();
    }),
  };
  const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
    order.push('exit');
  });
  let logger;
  jest.isolateModules(() => {
    jest.doMock('../src/queue/publisher', () => publisher);
    jest.doMock('../src/app', () => app);
    ({ logger } = require('../src/config'));
    for (const lvl of ['info', 'warn', 'error', 'fatal']) {
      jest.spyOn(logger, lvl).mockImplementation(() => {});
    }
    require('../src/server');
  });
  return { publisher, app, exit, logger, order };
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

describe('src/server.js', () => {
  test('calls publisher.init() before listen on port 3000', async () => {
    const { publisher, app, exit, order } = loadServer(async () => {});
    await flush();
    expect(publisher.init).toHaveBeenCalledTimes(1);
    expect(app.listen).toHaveBeenCalledTimes(1);
    expect(app.listen.mock.calls[0][0]).toBe(3000);
    expect(order).toEqual(['init', 'listen']);
    expect(exit).not.toHaveBeenCalled();
  });

  test('init throwing exits 1 before listen, and logs without the URL or err.message', async () => {
    const { exit, logger, order } = loadServer(async () => {
      const e = new Error(`RabbitMQ connection failed: ${FAKE_MQ}`);
      e.code = 'ECONNREFUSED';
      throw e;
    });
    await flush();
    expect(exit).toHaveBeenCalledWith(1);
    // process.exit is mocked here so execution continues; exit must come before any listen.
    expect(order.slice(0, 2)).toEqual(['init', 'exit']);
    expect(logger.fatal).toHaveBeenCalled();
    const [obj] = logger.fatal.mock.calls[0];
    expect(obj).toMatchObject({ name: 'Error', code: 'ECONNREFUSED' });
    expect(obj).not.toHaveProperty('err');
    expect(obj).not.toHaveProperty('message');
    const text = allLogText(logger);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('amqp://');
  });
});
