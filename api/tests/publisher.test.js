const amqp = require('amqplib');

// Integration suites need RabbitMQ and the root .env loaded
// (set -a; . ../.env; set +a). Without RABBITMQ_URL they are skipped so plain
// `npm test` still passes on a clean checkout. The URL is never printed.
const HAS_MQ = Boolean(process.env.RABBITMQ_URL);
const mqDescribe = HAS_MQ
  ? describe
  : (name, fn) => describe.skip(`mq (skipped: RABBITMQ_URL not set): ${name}`, fn);

const JOBS_QUEUE = 'inference.jobs';
const DLQ = 'inference.jobs.dlq';
const DLX = 'jobs.dlx';

function loadPublisher() {
  let p;
  jest.isolateModules(() => {
    p = require('../src/queue/publisher.js');
  });
  return p;
}

describe('src/queue/publisher.js without RabbitMQ', () => {
  const saved = process.env.RABBITMQ_URL;

  afterEach(() => {
    if (saved === undefined) delete process.env.RABBITMQ_URL;
    else process.env.RABBITMQ_URL = saved;
  });

  test('exports exactly init, publish, depth, close', () => {
    const p = loadPublisher();
    expect(Object.keys(p).sort()).toEqual(['close', 'depth', 'init', 'publish']);
  });

  test('init() rejects with "RABBITMQ_URL is not set" when the var is missing', async () => {
    delete process.env.RABBITMQ_URL;
    const p = loadPublisher();
    await expect(p.init()).rejects.toThrow('RABBITMQ_URL is not set');
  });

  test('init() rejects with "RABBITMQ_URL is not set" when the var is empty', async () => {
    process.env.RABBITMQ_URL = '';
    const p = loadPublisher();
    await expect(p.init()).rejects.toThrow('RABBITMQ_URL is not set');
  });

  test('publish() before init rejects with "channel is closed"', async () => {
    const p = loadPublisher();
    await expect(p.publish({ jobId: 'x', text: 'y' })).rejects.toThrow('channel is closed');
  });

  test('close() before init resolves', async () => {
    const p = loadPublisher();
    await expect(p.close()).resolves.toBeUndefined();
    await expect(p.close()).resolves.toBeUndefined();
  });
});

mqDescribe('src/queue/publisher.js with RabbitMQ', () => {
  let conn;
  let ch;

  // Passive checks throw and close the channel on failure, so each check
  // uses a fresh channel on the separate test connection.
  async function withChannel(fn) {
    const c = await conn.createChannel();
    c.on('error', () => {});
    try {
      return await fn(c);
    } finally {
      try {
        await c.close();
      } catch {
        // already closed by the broker
      }
    }
  }

  beforeAll(async () => {
    conn = await amqp.connect(process.env.RABBITMQ_URL);
    conn.on('error', () => {});
  });

  afterAll(async () => {
    if (conn) {
      try {
        await withChannel((c) => c.purgeQueue(JOBS_QUEUE));
      } catch {
        // queue may not exist if init failed
      }
      await conn.close();
    }
  });

  test('init() then close() resolves', async () => {
    const p = loadPublisher();
    await expect(p.init()).resolves.toBeUndefined();
    await expect(p.close()).resolves.toBeUndefined();
    await expect(p.close()).resolves.toBeUndefined();
  }, 30000);

  test('init() declares inference.jobs, inference.jobs.dlq and jobs.dlx', async () => {
    const p = loadPublisher();
    await p.init();
    await p.close();

    const jobs = await withChannel((c) => c.checkQueue(JOBS_QUEUE));
    expect(jobs.queue).toBe(JOBS_QUEUE);
    const dlq = await withChannel((c) => c.checkQueue(DLQ));
    expect(dlq.queue).toBe(DLQ);
    await expect(withChannel((c) => c.checkExchange(DLX))).resolves.toBeDefined();
  }, 30000);

  test('inference.jobs has x-dead-letter-exchange=jobs.dlx and DLQ is bound to jobs.dlx', async () => {
    const p = loadPublisher();
    await p.init();
    await p.close();

    // Re-asserting with the same args succeeds only if the existing queue matches.
    await expect(
      withChannel((c) =>
        c.assertQueue(JOBS_QUEUE, {
          durable: true,
          arguments: { 'x-dead-letter-exchange': DLX },
        }),
      ),
    ).resolves.toMatchObject({ queue: JOBS_QUEUE });
    await expect(
      withChannel((c) => c.assertExchange(DLX, 'fanout', { durable: true })),
    ).resolves.toMatchObject({ exchange: DLX });

    // A message published to the fanout DLX must land in the DLQ.
    await withChannel(async (c) => {
      await c.purgeQueue(DLQ);
      c.publish(DLX, '', Buffer.from('dlx-probe'));
      let msg = false;
      for (let i = 0; i < 50 && !msg; i++) {
        msg = await c.get(DLQ, { noAck: false });
        if (!msg) await new Promise((r) => setTimeout(r, 50));
      }
      expect(msg).toBeTruthy();
      expect(msg.content.toString()).toBe('dlx-probe');
      c.ack(msg);
    });
  }, 30000);

  test('publish() resolves after confirm and the message is in inference.jobs', async () => {
    await withChannel((c) => c.purgeQueue(JOBS_QUEUE));

    const p = loadPublisher();
    await p.init();
    const jobId = `test-${Date.now()}`;
    try {
      await expect(p.publish({ jobId, text: 'hi' })).resolves.toBeUndefined();
    } finally {
      await p.close();
    }

    await withChannel(async (c) => {
      const msg = await c.get(JOBS_QUEUE, { noAck: false });
      expect(msg).toBeTruthy();
      expect(JSON.parse(msg.content.toString())).toEqual({ jobId, text: 'hi' });
      expect(msg.properties.deliveryMode).toBe(2);
      expect(msg.properties.contentType).toBe('application/json');
      expect(msg.properties.headers['x-attempt']).toBe(1);
      c.ack(msg);

      const after = await c.checkQueue(JOBS_QUEUE);
      expect(after.messageCount).toBe(0);
    });
  }, 30000);

  test('publish() after close() rejects with "channel is closed"', async () => {
    await withChannel((c) => c.purgeQueue(JOBS_QUEUE));

    const p = loadPublisher();
    await p.init();
    await p.close();
    await expect(p.publish({ jobId: 'after-close', text: 'hi' })).rejects.toThrow(
      'channel is closed',
    );

    const q = await withChannel((c) => c.checkQueue(JOBS_QUEUE));
    expect(q.messageCount).toBe(0);
  }, 30000);
});
