const path = require('node:path');
const { spawnSync } = require('node:child_process');

const API_DIR = path.join(__dirname, '..');

// Integration suites: they need Postgres, the applied migration and the root
// .env loaded (set -a; . ../.env; set +a). Without DATABASE_URL they are skipped
// so plain `npm test` still passes on a clean checkout.
const HAS_DB = Boolean(process.env.DATABASE_URL);
const dbDescribe = HAS_DB
  ? describe
  : (name, fn) => describe.skip(`db (skipped: DATABASE_URL not set): ${name}`, fn);

describe('src/db.js without DATABASE_URL', () => {
  const saved = process.env.DATABASE_URL;

  afterEach(() => {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  });

  test('throws "DATABASE_URL is not set" when the var is missing', () => {
    delete process.env.DATABASE_URL;
    jest.isolateModules(() => {
      expect(() => require('../src/db.js')).toThrow('DATABASE_URL is not set');
    });
  });

  test('throws "DATABASE_URL is not set" when the var is empty', () => {
    process.env.DATABASE_URL = '';
    jest.isolateModules(() => {
      expect(() => require('../src/db.js')).toThrow('DATABASE_URL is not set');
    });
  });
});

dbDescribe('src/db.js with DATABASE_URL', () => {
  test('requires without error and exports a PrismaClient', async () => {
    let prisma;
    jest.isolateModules(() => {
      prisma = require('../src/db.js');
    });
    // PrismaClient's constructor returns a proxied instance, so `instanceof`
    // is false even in plain Node; check the client surface instead.
    expect(typeof prisma.$connect).toBe('function');
    expect(typeof prisma.$disconnect).toBe('function');
    expect(typeof prisma.$queryRaw).toBe('function');
    expect(typeof prisma.job.findMany).toBe('function');
    await prisma.$disconnect();
  });

  test('node -e "require(\'./src/db.js\')" exits 0', () => {
    const r = spawnSync(process.execPath, ['-e', "require('./src/db.js')"], {
      cwd: API_DIR,
      env: process.env,
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
  });
});

dbDescribe('jobs table schema', () => {
  let prisma;

  beforeAll(() => {
    jest.isolateModules(() => {
      prisma = require('../src/db.js');
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test('has exactly the 12 expected columns', async () => {
    const rows = await prisma.$queryRaw`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'jobs'`;
    const cols = rows.map((r) => r.column_name).sort();
    expect(cols).toEqual(
      [
        'id',
        'text',
        'status',
        'label',
        'score',
        'attempts',
        'error',
        'api_key',
        'created_at',
        'published_at',
        'started_at',
        'completed_at',
      ].sort(),
    );
  });

  test('status column is the "JobStatus" enum with the four values', async () => {
    const [col] = await prisma.$queryRaw`
      SELECT data_type, udt_name, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'status'`;
    expect(col.data_type).toBe('USER-DEFINED');
    expect(col.udt_name).toBe('JobStatus');
    expect(col.column_default).toContain('queued');

    const labels = await prisma.$queryRaw`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'JobStatus' ORDER BY e.enumsortorder`;
    expect(labels.map((l) => l.enumlabel)).toEqual(['queued', 'processing', 'done', 'failed']);
  });

  test('column types and nullability match the model', async () => {
    const rows = await prisma.$queryRaw`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'jobs'`;
    const byName = Object.fromEntries(rows.map((r) => [r.column_name, r]));
    expect(byName.id.data_type).toBe('uuid');
    expect(byName.attempts.data_type).toBe('integer');
    expect(byName.score.data_type).toBe('double precision');
    for (const c of ['id', 'text', 'status', 'attempts', 'api_key', 'created_at']) {
      expect(byName[c].is_nullable).toBe('NO');
    }
    for (const c of ['label', 'score', 'error', 'published_at', 'started_at', 'completed_at']) {
      expect(byName[c].is_nullable).toBe('YES');
    }
  });

  test('has an index on (status, created_at)', async () => {
    const rows = await prisma.$queryRaw`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'jobs'`;
    const defs = rows.map((r) => r.indexdef);
    expect(defs.some((d) => /\(status, created_at\)/.test(d))).toBe(true);
  });
});

dbDescribe('prisma migrate status', () => {
  test('reports the database schema is up to date', () => {
    const r = spawnSync(path.join(API_DIR, 'node_modules/.bin/prisma'), ['migrate', 'status'], {
      cwd: API_DIR,
      env: process.env,
      encoding: 'utf8',
    });
    const out = `${r.stdout}\n${r.stderr}`;
    expect(out).toMatch(/Database schema is up to date/);
    expect(r.status).toBe(0);
  }, 60000);
});
