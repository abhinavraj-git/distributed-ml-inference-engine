'use strict';
// Benchmark report: throughput and latency percentiles for jobs done since a start time.
// Usage: node scripts/report.js <start, ISO 8601, e.g. 2020-01-01T00:00:00Z>
// Node 24 built-ins only. Every printed value is exactly what Postgres returned.

const { execFileSync } = require('node:child_process');

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const LABELS = ['jobs', 'jobs_per_sec', 'p50_ms', 'p95_ms', 'p99_ms'];

// The start time reaches the SQL only as the psql variable :'start', which psql quotes.
const SQL = `WITH t AS (SELECT created_at, completed_at, EXTRACT(EPOCH FROM completed_at - created_at) * 1000 AS ms FROM jobs WHERE status = 'done' AND created_at >= :'start'::timestamptz) SELECT count(*) AS jobs, count(*) / EXTRACT(EPOCH FROM max(completed_at) - min(created_at)) AS jobs_per_sec, percentile_cont(0.50) WITHIN GROUP (ORDER BY ms) AS p50_ms,
percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95_ms,
percentile_cont(0.99) WITHIN GROUP (ORDER BY ms) AS p99_ms FROM t;
`;

class UsageError extends Error {}

function parseStart(arg) {
  if (typeof arg !== 'string' || !ISO_8601.test(arg) || Number.isNaN(Date.parse(arg))) {
    throw new UsageError('usage: node scripts/report.js <start time, ISO 8601>');
  }
  return arg;
}

function runQuery(start) {
  // SQL goes in on stdin: psql substitutes variables only in input it reads, not in -c.
  // The start time is a positional argument ($1 of sh -c), so no shell parses it.
  return execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v start="$1" -A -F "|" -P footer=off -f -',
      '_',
      start,
    ],
    { input: SQL, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

function parseOutput(stdout) {
  const lines = stdout.split('\n').filter((l) => l !== '');
  if (lines.length !== 2 || lines[0] !== LABELS.join('|')) {
    throw new Error('unexpected psql output');
  }
  const values = lines[1].split('|');
  if (values.length !== LABELS.length) throw new Error('unexpected psql output');
  return LABELS.map((label, i) => [label, values[i]]);
}

function main() {
  let start;
  try {
    start = parseStart(process.argv[2]);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }
  let stdout;
  try {
    stdout = runQuery(start);
  } catch (err) {
    const detail = err.stderr ? String(err.stderr).trim() : err.message;
    process.stderr.write(`report failed: ${detail}\n`);
    process.exit(1);
  }
  let pairs;
  try {
    pairs = parseOutput(stdout);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
  for (const [label, value] of pairs) process.stdout.write(`${label}: ${value}\n`);
}

if (require.main === module) main();

module.exports = { parseStart, parseOutput, SQL, LABELS };
