const request = require('supertest');
const express = require('express');
const { logger } = require('../src/config');
const app = require('../src/app');
const { errorHandler, notFound } = require('../src/middleware/errors');

beforeEach(() => {
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('app', () => {
  test('exports an express app without listening', () => {
    expect(typeof app).toBe('function');
    expect(typeof app.use).toBe('function');
  });

  test('unknown path returns 404 JSON {error}', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(typeof res.body.error).toBe('string');
    expect(res.body.error.length).toBeGreaterThan(0);
  });

  test('unknown POST path returns 404 JSON {error}', async () => {
    const res = await request(app).post('/nope').send({ a: 1 });
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(typeof res.body.error).toBe('string');
  });

  test('malformed JSON body returns 400 JSON {error}', async () => {
    const res = await request(app)
      .post('/nope')
      .set('Content-Type', 'application/json')
      .send('{"text": ');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(typeof res.body.error).toBe('string');
  });

  test('logs each request', async () => {
    await request(app).get('/nope');
    const call = logger.info.mock.calls.find(([, msg]) => msg === 'request');
    expect(call).toBeDefined();
    expect(call[0]).toMatchObject({ method: 'GET', url: '/nope', status: 404 });
    expect(typeof call[0].ms).toBe('number');
  });
});

describe('errorHandler', () => {
  function buildApp(thrower) {
    const a = express();
    a.get('/boom', thrower);
    a.use(notFound);
    a.use(errorHandler);
    return a;
  }

  test('returns 500 Internal Server Error for errors without status', async () => {
    const a = buildApp(() => {
      throw new Error('secret db detail');
    });
    const res = await request(a).get('/boom');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
    expect(logger.error).toHaveBeenCalled();
  });

  test('hides message for explicit 5xx status', async () => {
    const a = buildApp(() => {
      const e = new Error('upstream detail');
      e.status = 503;
      throw e;
    });
    const res = await request(a).get('/boom');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });

  test('uses err.statusCode and message for 4xx', async () => {
    const a = buildApp(() => {
      const e = new Error('bad thing');
      e.statusCode = 422;
      throw e;
    });
    const res = await request(a).get('/boom');
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'bad thing' });
    expect(logger.warn).toHaveBeenCalled();
  });

  test('route-less error with invalid status returns 500', async () => {
    const a = express();
    a.use((req, res, next) => {
      const e = new Error('bad status');
      e.status = 'abc';
      next(e);
    });
    a.use(errorHandler);
    const res = await request(a).get('/anything');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });

  test('delegates to next when headers already sent', () => {
    const err = new Error('late');
    const next = jest.fn();
    const res = { headersSent: true, status: jest.fn(), json: jest.fn() };
    errorHandler(err, {}, res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });
});
