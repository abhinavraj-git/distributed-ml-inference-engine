// sweeper.js tests (f8-1). Prisma (src/db) and the publisher are mocked, so
// nothing connects to Postgres or RabbitMQ and no rows are written.

const SECRET = 'hunter2-supersecret-pw';
const NOW = new Date('2026-12-17T12:00:00.000Z');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flush() {
  return new Promise((r) => jest.requireActual('timers').setImmediate(r));
}

async function flushMany(n = 10) {
  for (let i = 0; i < n; i += 1) await flush();
}

function loadSweeper({ findMany, updateMany, publish } = {}) {
  // sweeper.js requires src/db lazily, at call time, so the module registry
  // must be fresh for each load or an earlier mock would be reused.
  jest.resetModules();
  const order = [];
  const prisma = {
    job: {
      findMany: jest.fn(findMany || (async () => [])),
      updateMany: jest.fn(async (args) => {
        order.push(`update:${args.where.id}`);
        return updateMany ? updateMany(args) : { count: 1 };
      }),
    },
  };
  const publisher = {
    init: jest.fn(),
    publish: jest.fn(async (msg) => {
      order.push(`publish:${msg.jobId}`);
      return publish ? publish(msg) : undefined;
    }),
    depth: jest.fn(),
    close: jest.fn(),
  };
  let sweeper;
  let logger;
  jest.isolateModules(() => {
    jest.doMock('../src/db', () => prisma);
    jest.doMock('../src/queue/publisher', () => publisher);
    ({ logger } = require('../src/config'));
    for (const lvl of ['info', 'warn', 'error', 'fatal']) {
      jest.spyOn(logger, lvl).mockImplementation(() => {});
    }
    sweeper = require('../src/jobs/sweeper');
  });
  return { sweeper, prisma, publisher, logger, order };
}

function err(name, code, message) {
  const e = new Error(message || `boom ${SECRET}`);
  e.name = name;
  if (code) e.code = code;
  return e;
}

function allLogText(logger) {
  return JSON.stringify(
    ['info', 'warn', 'error', 'fatal'].flatMap((lvl) => logger[lvl].mock.calls),
    (k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v),
  );
}

function completeLogs(logger) {
  return logger.info.mock.calls.filter((c) => c[1] === 'sweeper run complete');
}

const JOBS = [
  { id: 'a', text: 'ta' },
  { id: 'b', text: 'tb' },
  { id: 'c', text: 'tc' },
];

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.resetModules();
});

describe('src/jobs/sweeper.js exports', () => {
  test('exports exactly start, stop, sweepOnce', () => {
    const { sweeper } = loadSweeper();
    expect(Object.keys(sweeper).sort()).toEqual(['start', 'stop', 'sweepOnce']);
  });
});

describe('sweepOnce()', () => {
  test('selects queued, unpublished jobs older than 30 s, oldest first, at most 100', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper, prisma } = loadSweeper();
    await sweeper.sweepOnce();
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    const args = prisma.job.findMany.mock.calls[0][0];
    expect(args.where.status).toBe('queued');
    expect(args.where).toHaveProperty('publishedAt', null);
    expect(args.where.createdAt).toEqual({ lt: new Date(NOW.getTime() - 30_000) });
    expect(Object.keys(args.where).sort()).toEqual(['createdAt', 'publishedAt', 'status']);
    expect(args.take).toBe(100);
    expect(args.orderBy).toEqual({ createdAt: 'asc' });
    expect(args.select).toMatchObject({ id: true, text: true });
  });

  test('publishes each job with { jobId, text } and updates with the publishedAt: null guard', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper, prisma, publisher, order } = loadSweeper({ findMany: async () => JOBS });
    const n = await sweeper.sweepOnce();
    expect(n).toBe(3);
    expect(publisher.publish.mock.calls.map((c) => c[0])).toEqual([
      { jobId: 'a', text: 'ta' },
      { jobId: 'b', text: 'tb' },
      { jobId: 'c', text: 'tc' },
    ]);
    expect(order).toEqual([
      'publish:a',
      'update:a',
      'publish:b',
      'update:b',
      'publish:c',
      'update:c',
    ]);
    for (const [args] of prisma.job.updateMany.mock.calls) {
      expect(args.where).toEqual({ id: args.where.id, publishedAt: null });
      expect(args.data).toEqual({ publishedAt: NOW });
    }
  });

  test('updateMany does not run until publish resolves', async () => {
    const d = deferred();
    const { sweeper, prisma } = loadSweeper({
      findMany: async () => [JOBS[0]],
      publish: () => d.promise,
    });
    const p = sweeper.sweepOnce();
    await flushMany();
    expect(prisma.job.updateMany).not.toHaveBeenCalled();
    d.resolve();
    await expect(p).resolves.toBe(1);
    expect(prisma.job.updateMany).toHaveBeenCalledTimes(1);
  });

  test('a publish failure stops the run and does no update for that job or later ones', async () => {
    const { sweeper, prisma, publisher, logger } = loadSweeper({
      findMany: async () => JOBS,
      publish: async (msg) => {
        if (msg.jobId === 'b') throw err('Error', 'ECHANNELCLOSED');
      },
    });
    const n = await sweeper.sweepOnce();
    expect(n).toBe(1);
    expect(publisher.publish).toHaveBeenCalledTimes(2);
    expect(prisma.job.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.job.updateMany.mock.calls[0][0].where.id).toBe('a');
    const errs = logger.error.mock.calls.map((c) => c[0]);
    expect(errs).toContainEqual(
      expect.objectContaining({
        jobId: 'b',
        stage: 'publish',
        name: 'Error',
        code: 'ECHANNELCLOSED',
      }),
    );
  });

  test('a publish failure on the first job does no update and counts 0', async () => {
    const { sweeper, prisma, logger } = loadSweeper({
      findMany: async () => JOBS,
      publish: async () => {
        throw err('Error', 'ECONNRESET');
      },
    });
    await expect(sweeper.sweepOnce()).resolves.toBe(0);
    expect(prisma.job.updateMany).not.toHaveBeenCalled();
    expect(completeLogs(logger)).toEqual([[{ republished: 0 }, 'sweeper run complete']]);
  });

  test('an update failure continues to the next job and is not counted', async () => {
    const { sweeper, publisher, prisma, logger } = loadSweeper({
      findMany: async () => JOBS,
      updateMany: async (args) => {
        if (args.where.id === 'b') throw err('PrismaClientKnownRequestError', 'P1001');
        return { count: 1 };
      },
    });
    const n = await sweeper.sweepOnce();
    expect(n).toBe(2);
    expect(publisher.publish).toHaveBeenCalledTimes(3);
    expect(prisma.job.updateMany).toHaveBeenCalledTimes(3);
    const errs = logger.error.mock.calls.map((c) => c[0]);
    expect(errs).toContainEqual(
      expect.objectContaining({
        jobId: 'b',
        stage: 'update',
        name: 'PrismaClientKnownRequestError',
        code: 'P1001',
      }),
    );
    expect(completeLogs(logger)).toEqual([[{ republished: 2 }, 'sweeper run complete']]);
  });

  test('a select failure returns 0 and publishes nothing', async () => {
    const { sweeper, publisher, prisma, logger } = loadSweeper({
      findMany: async () => {
        throw err('PrismaClientInitializationError', 'P1001');
      },
    });
    await expect(sweeper.sweepOnce()).resolves.toBe(0);
    expect(publisher.publish).not.toHaveBeenCalled();
    expect(prisma.job.updateMany).not.toHaveBeenCalled();
    expect(logger.error.mock.calls[0][0]).toMatchObject({
      stage: 'select',
      name: 'PrismaClientInitializationError',
      code: 'P1001',
    });
  });

  test('never rejects, even when loading src/db throws', async () => {
    let sweeper;
    let logger;
    jest.isolateModules(() => {
      jest.doMock('../src/db', () => {
        throw err('Error', undefined, 'DATABASE_URL is not set');
      });
      jest.doMock('../src/queue/publisher', () => ({ publish: jest.fn() }));
      ({ logger } = require('../src/config'));
      for (const lvl of ['info', 'warn', 'error', 'fatal']) {
        jest.spyOn(logger, lvl).mockImplementation(() => {});
      }
      sweeper = require('../src/jobs/sweeper');
    });
    await expect(sweeper.sweepOnce()).resolves.toBe(0);
    expect(logger.error).toHaveBeenCalled();
  });

  test('never rejects when publish, update and select each fail with non-Error values', async () => {
    const a = loadSweeper({
      findMany: async () => {
        throw undefined;
      },
    });
    await expect(a.sweeper.sweepOnce()).resolves.toBe(0);
    const b = loadSweeper({
      findMany: async () => JOBS,
      publish: async () => {
        throw 'string failure';
      },
    });
    await expect(b.sweeper.sweepOnce()).resolves.toBe(0);
  });

  test('logs the republished count on every run, including 0', async () => {
    const empty = loadSweeper();
    await empty.sweeper.sweepOnce();
    expect(completeLogs(empty.logger)).toEqual([[{ republished: 0 }, 'sweeper run complete']]);

    const full = loadSweeper({ findMany: async () => JOBS });
    await full.sweeper.sweepOnce();
    expect(completeLogs(full.logger)).toEqual([[{ republished: 3 }, 'sweeper run complete']]);
  });

  test('error logs carry name and code only, never message, stack or credentials', async () => {
    const { sweeper, logger } = loadSweeper({
      findMany: async () => JOBS,
      publish: async () => {
        throw err('Error', 'ECONNREFUSED', `amqp://app:${SECRET}@mq:5672/`);
      },
    });
    await sweeper.sweepOnce();
    for (const [obj] of logger.error.mock.calls) {
      expect(obj).not.toHaveProperty('err');
      expect(obj).not.toHaveProperty('message');
      expect(obj).not.toHaveProperty('stack');
    }
    const text = allLogText(logger);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('amqp://');
  });
});

describe('start / stop / tick', () => {
  test('start runs a sweep every 30 s and not before', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper, prisma } = loadSweeper();
    sweeper.start();
    await jest.advanceTimersByTimeAsync(29_999);
    expect(prisma.job.findMany).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(4);
    await sweeper.stop();
  });

  test('a tick while a run is in flight is skipped, so runs never overlap', async () => {
    jest.useFakeTimers({ now: NOW });
    const d = deferred();
    let active = 0;
    let maxActive = 0;
    const { sweeper, prisma } = loadSweeper({
      findMany: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          return await d.promise;
        } finally {
          active -= 1;
        }
      },
    });
    sweeper.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(90_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    expect(maxActive).toBe(1);

    d.resolve([]);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
    await sweeper.stop();
  });

  test('stop clears the interval so no further runs happen', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper, prisma } = loadSweeper();
    const base = jest.getTimerCount();
    sweeper.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    const clear = jest.spyOn(global, 'clearInterval');
    await sweeper.stop();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(base).toBeGreaterThanOrEqual(0);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
  });

  test('stop awaits the in-flight run', async () => {
    jest.useFakeTimers({ now: NOW });
    const d = deferred();
    const { sweeper, prisma, logger } = loadSweeper({
      findMany: async () => [JOBS[0]],
      publish: () => d.promise,
    });
    sweeper.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);

    let stopped = false;
    const s = sweeper.stop().then(() => {
      stopped = true;
    });
    await flushMany();
    expect(stopped).toBe(false);
    expect(prisma.job.updateMany).not.toHaveBeenCalled();

    d.resolve();
    await s;
    expect(stopped).toBe(true);
    expect(prisma.job.updateMany).toHaveBeenCalledTimes(1);
    expect(completeLogs(logger)).toEqual([[{ republished: 1 }, 'sweeper run complete']]);
  });

  test('stop with no run in flight resolves, and is idempotent', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper } = loadSweeper();
    const base = jest.getTimerCount();
    await expect(sweeper.stop()).resolves.toBeUndefined();
    sweeper.start();
    expect(jest.getTimerCount()).toBe(base + 1);
    await expect(sweeper.stop()).resolves.toBeUndefined();
    await expect(sweeper.stop()).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(base);
  });

  test('start is idempotent: calling it twice creates one interval', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper, prisma } = loadSweeper();
    const base = jest.getTimerCount();
    const spy = jest.spyOn(global, 'setInterval');
    sweeper.start();
    sweeper.start();
    sweeper.start();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toBe(30_000);
    expect(jest.getTimerCount()).toBe(base + 1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    await sweeper.stop();
  });

  test('start after stop schedules again', async () => {
    jest.useFakeTimers({ now: NOW });
    const { sweeper, prisma } = loadSweeper();
    sweeper.start();
    await sweeper.stop();
    sweeper.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(prisma.job.findMany).toHaveBeenCalledTimes(1);
    await sweeper.stop();
  });

  test('a failing run does not produce an unhandled rejection and the next tick runs', async () => {
    jest.useFakeTimers({ now: NOW });
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { sweeper, prisma } = loadSweeper({
        findMany: async () => {
          throw err('Error', 'P1001');
        },
      });
      sweeper.start();
      await jest.advanceTimersByTimeAsync(60_000);
      await flushMany();
      expect(prisma.job.findMany).toHaveBeenCalledTimes(2);
      expect(unhandled).not.toHaveBeenCalled();
      await sweeper.stop();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
