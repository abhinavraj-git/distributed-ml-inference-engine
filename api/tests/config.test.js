const { loadConfig, logger, PORT } = require('../src/config');

describe('loadConfig', () => {
  const saved = {};
  let exitSpy;
  let fatalSpy;

  beforeEach(() => {
    saved.DATABASE_URL = process.env.DATABASE_URL;
    saved.RABBITMQ_URL = process.env.RABBITMQ_URL;
    saved.API_KEYS = process.env.API_KEYS;
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called');
    });
    fatalSpy = jest.spyOn(logger, 'fatal').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const k of ['DATABASE_URL', 'RABBITMQ_URL', 'API_KEYS']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    jest.restoreAllMocks();
  });

  test('exits 1 and names both vars when both are missing', () => {
    delete process.env.DATABASE_URL;
    delete process.env.RABBITMQ_URL;
    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(fatalSpy).toHaveBeenCalledTimes(1);
    const [obj, msg] = fatalSpy.mock.calls[0];
    expect(obj.missing).toEqual(['DATABASE_URL', 'RABBITMQ_URL']);
    expect(msg).toContain('DATABASE_URL');
    expect(msg).toContain('RABBITMQ_URL');
  });

  test('exits 1 and names only DATABASE_URL when it alone is missing', () => {
    delete process.env.DATABASE_URL;
    process.env.RABBITMQ_URL = 'amqp://x';
    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    const [obj, msg] = fatalSpy.mock.calls[0];
    expect(obj.missing).toEqual(['DATABASE_URL']);
    expect(msg).toContain('DATABASE_URL');
    expect(msg).not.toContain('RABBITMQ_URL');
  });

  test('exits 1 and names only RABBITMQ_URL when it alone is missing', () => {
    process.env.DATABASE_URL = 'postgres://x';
    delete process.env.RABBITMQ_URL;
    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
    const [obj, msg] = fatalSpy.mock.calls[0];
    expect(obj.missing).toEqual(['RABBITMQ_URL']);
    expect(msg).toContain('RABBITMQ_URL');
    expect(msg).not.toContain('DATABASE_URL');
  });

  test('treats empty strings as missing', () => {
    process.env.DATABASE_URL = '';
    process.env.RABBITMQ_URL = '';
    expect(() => loadConfig()).toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test('returns config when both vars are set', () => {
    process.env.DATABASE_URL = 'postgres://db';
    process.env.RABBITMQ_URL = 'amqp://mq';
    process.env.API_KEYS = 'k1,k2';
    expect(loadConfig()).toEqual({
      databaseUrl: 'postgres://db',
      rabbitmqUrl: 'amqp://mq',
      port: 3000,
      apiKeys: ['k1', 'k2'],
    });
    expect(PORT).toBe(3000);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fatalSpy).not.toHaveBeenCalled();
  });
});
