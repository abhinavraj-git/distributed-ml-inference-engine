// rateLimit.close() tests (f8-2). ioredis is the in-memory fake from
// tests/setup/redis.js, so no real Redis connection is opened.

const Redis = require('ioredis');

function loadModule() {
  let mod;
  jest.isolateModules(() => {
    mod = require('../src/middleware/rateLimit');
  });
  return mod;
}

function runLimiter(mod) {
  return new Promise((resolve) => {
    const req = { apiKey: 'close-test-key' };
    const res = { set: jest.fn() };
    mod.rateLimit(req, res, resolve);
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('rateLimit.close()', () => {
  test('is exported as a function', () => {
    const mod = loadModule();
    expect(typeof mod.close).toBe('function');
  });

  test('resolves without quitting when no client was created', async () => {
    const quit = jest.spyOn(Redis.prototype, 'quit');
    const mod = loadModule();
    await expect(mod.close()).resolves.toBeUndefined();
    expect(quit).not.toHaveBeenCalled();
  });

  test('quits the client once and a second close is a no-op', async () => {
    const quit = jest.spyOn(Redis.prototype, 'quit');
    const mod = loadModule();
    await runLimiter(mod);
    await mod.close();
    expect(quit).toHaveBeenCalledTimes(1);
    await mod.close();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  test('awaits quit before resolving', async () => {
    let releaseQuit;
    jest.spyOn(Redis.prototype, 'quit').mockImplementation(
      () =>
        new Promise((r) => {
          releaseQuit = r;
        }),
    );
    const mod = loadModule();
    await runLimiter(mod);
    let done = false;
    const p = mod.close().then(() => {
      done = true;
    });
    await new Promise((r) => setImmediate(r));
    expect(done).toBe(false);
    releaseQuit('OK');
    await p;
    expect(done).toBe(true);
  });

  test('falls back to disconnect when quit rejects, and still drops the client', async () => {
    const err = Object.assign(new Error('conn closed'), { code: 'ECONNRESET' });
    const quit = jest.spyOn(Redis.prototype, 'quit').mockRejectedValueOnce(err);
    const disconnect = jest.spyOn(Redis.prototype, 'disconnect');
    const mod = loadModule();
    await runLimiter(mod);
    await expect(mod.close()).resolves.toBeUndefined();
    expect(disconnect).toHaveBeenCalledTimes(1);
    await mod.close();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  test('a request after close creates a fresh client', async () => {
    const quit = jest.spyOn(Redis.prototype, 'quit');
    const mod = loadModule();
    await runLimiter(mod);
    await mod.close();
    await runLimiter(mod);
    await mod.close();
    expect(quit).toHaveBeenCalledTimes(2);
  });
});
