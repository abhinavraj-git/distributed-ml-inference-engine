'use strict';
// Chaos test: submit 1,000 jobs while SIGKILLing a random worker every 5 s,
// then check every job finished exactly once.
// Node 24 built-ins only. Needs $H, the full API key header line, e.g. "X-API-Key: demo-key-1".
// Every printed number comes from Postgres or the worker logs; nothing is estimated.

const { execFileSync } = require('node:child_process');

const TOTAL = 1000;
const KILL_INTERVAL_MS = 5000;
const WORKERS = 3;
const CONCURRENCY = 20;
const TIMEOUT_MS = Number(process.env.CHAOS_TIMEOUT_S || 900) * 1000;
const API = process.env.API || 'http://localhost:3000';
const BODY = JSON.stringify({ text: 'Delivery was fast and the product works great' });

function parseHeader(h) {
  if (!h) throw new Error('$H is not set');
  const i = h.indexOf(':');
  if (i < 0) throw new Error('$H has no colon');
  const name = h.slice(0, i).trim();
  const value = h.slice(i + 1).trim();
  if (!name || !value) throw new Error('$H has no header name or value');
  return [name, value];
}

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function sql(query) {
  const out = sh('docker', [
    'compose',
    'exec',
    '-T',
    'postgres',
    'sh',
    '-c',
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -tA -F "|" -c "$1"',
    '_',
    query,
  ]);
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function dbNow() {
  const rows = sql('SELECT now()::text');
  if (rows.length !== 1) throw new Error('SELECT now() returned no single row');
  return rows[0];
}

function statusCounts(start) {
  const counts = { queued: 0, processing: 0, done: 0, failed: 0 };
  const rows = sql(
    `SELECT status, count(*) FROM jobs WHERE created_at > '${start}'::timestamptz GROUP BY status`,
  );
  for (const row of rows) {
    const [status, n] = row.split('|');
    counts[status] = Number(n);
  }
  return counts;
}

function sumAttempts(start) {
  const rows = sql(
    `SELECT COALESCE(SUM(attempts), 0) FROM jobs WHERE created_at > '${start}'::timestamptz`,
  );
  if (rows.length !== 1) throw new Error('SUM(attempts) returned no single row');
  return Number(rows[0]);
}

async function submitAll(header) {
  const [name, value] = header;
  const ids = [];
  const rejected = {};
  let next = 0;

  async function one() {
    let label;
    try {
      const res = await fetch(`${API}/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [name]: value },
        body: BODY,
      });
      if (res.status === 202) {
        const body = await res.json();
        ids.push(body.jobId);
        return;
      }
      await res.body?.cancel();
      label = String(res.status);
    } catch {
      label = 'network';
    }
    rejected[label] = (rejected[label] || 0) + 1;
  }

  async function pool() {
    while (next < TOTAL) {
      next += 1;
      await one();
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, pool));
  return { ids, rejected };
}

function workerIds() {
  return sh('docker', ['compose', 'ps', '-q', 'worker'])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function killOne() {
  const ids = workerIds();
  if (ids.length === 0) return null;
  const id = ids[Math.floor(Math.random() * ids.length)];
  sh('docker', ['kill', id]);
  return id;
}

function restore() {
  sh('docker', [
    'compose',
    'up',
    '-d',
    '--no-deps',
    '--no-recreate',
    '--scale',
    `worker=${WORKERS}`,
    'worker',
  ]);
}

function writtenCounts(ids) {
  const logs = sh('docker', ['compose', 'logs', '--no-color', '--no-log-prefix', 'worker']);
  const counts = new Map(ids.map((id) => [id, 0]));
  for (const m of logs.matchAll(/result_written job_id=([0-9a-f-]{36})/g)) {
    if (counts.has(m[1])) counts.set(m[1], counts.get(m[1]) + 1);
  }
  let twice = 0;
  let zero = 0;
  for (const n of counts.values()) {
    if (n > 1) twice += 1;
    if (n === 0) zero += 1;
  }
  return { twice, zero };
}

let timer = null;
let ticking = false;

function startChaos() {
  timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    try {
      const id = killOne();
      console.log(id ? `killed ${id.slice(0, 12)}` : 'no running worker to kill');
      restore();
    } catch (err) {
      console.error(`chaos tick failed: ${err.message}`);
    } finally {
      ticking = false;
    }
  }, KILL_INTERVAL_MS);
}

function stopChaos() {
  if (timer) clearInterval(timer);
  timer = null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let header;
  try {
    header = parseHeader(process.env.H);
  } catch (err) {
    console.error(err.message);
    return 1;
  }

  const t0 = Date.now();
  const start = dbNow();
  console.log(`start (db clock): ${start}`);

  startChaos();
  const { ids, rejected } = await submitAll(header);
  console.log(`accepted: ${ids.length}/${TOTAL}`);
  if (ids.length !== TOTAL) {
    stopChaos();
    restore();
    for (const [label, n] of Object.entries(rejected)) console.log(`rejected ${label}: ${n}`);
    return 1;
  }

  let timedOut = false;
  for (;;) {
    const c = statusCounts(start);
    console.log(`done ${c.done}, failed ${c.failed}, processing ${c.processing}, queued ${c.queued}`);
    if (c.done + c.failed === TOTAL) break;
    if (Date.now() - t0 > TIMEOUT_MS) {
      timedOut = true;
      break;
    }
    await wait(KILL_INTERVAL_MS);
  }

  stopChaos();
  restore();

  const c = statusCounts(start);
  const attempts = sumAttempts(start);
  const { twice, zero } = writtenCounts(ids);

  console.log(`done: ${c.done}/${TOTAL}`);
  console.log(`failed: ${c.failed}`);
  console.log(`written twice: ${twice}`);
  console.log(`written zero: ${zero}`);
  console.log(`SUM(attempts): ${attempts}`);
  if (timedOut) console.log('timed out');

  const ok = c.done === TOTAL && c.failed === 0 && twice === 0 && zero === 0 && attempts > TOTAL;
  return ok ? 0 : 1;
}

main().then(
  (code) => {
    stopChaos();
    process.exit(code);
  },
  (err) => {
    console.error(`chaos failed: ${err.message}`);
    if (err.stderr) console.error(String(err.stderr));
    stopChaos();
    try {
      restore();
    } catch (e) {
      console.error(`restore failed: ${e.message}`);
    }
    process.exit(1);
  },
);
