// f7-2/f7-3: REDIS_URL, RATE_LIMIT_PER_MIN and MAX_QUEUE_DEPTH are required, and /jobs now runs the
// Redis rate limiter. Give every suite valid defaults and replace ioredis with an
// in-memory fake, so no test opens a real Redis connection or leaves rl:* keys.
// Suites that test these variables set or delete them explicitly.

if (process.env.REDIS_URL === undefined) process.env.REDIS_URL = 'redis://127.0.0.1:1';
if (process.env.RATE_LIMIT_PER_MIN === undefined) process.env.RATE_LIMIT_PER_MIN = '1000000';
if (process.env.MAX_QUEUE_DEPTH === undefined) process.env.MAX_QUEUE_DEPTH = '1000000';

jest.mock('ioredis', () => {
  class FakeRedis {
    constructor() {
      this.counts = new Map();
    }

    on() {
      return this;
    }

    multi() {
      const ops = [];
      const chain = {
        incr: (key) => {
          ops.push(() => {
            const n = (this.counts.get(key) || 0) + 1;
            this.counts.set(key, n);
            return n;
          });
          return chain;
        },
        expire: () => {
          ops.push(() => 1);
          return chain;
        },
        exec: async () => ops.map((op) => [null, op()]),
      };
      return chain;
    }

    quit() {
      return Promise.resolve('OK');
    }

    disconnect() {}
  }
  return FakeRedis;
});
