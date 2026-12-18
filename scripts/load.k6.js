// k6 load script: POST /jobs at a constant arrival rate.
// Usage: k6 run -e RATE=<jobs per second> -e DURATION=<e.g. 60s> scripts/load.k6.js
// Optional: -e API=<base URL> (default http://localhost:3000).
// Executor options checked against k6's constant-arrival-rate docs for the installed k6 v2.4.0.
import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';

const RATE_RAW = String(__ENV.RATE ?? '').trim();
if (!/^[1-9]\d*$/.test(RATE_RAW)) {
  throw new Error('RATE must be a positive integer, e.g. -e RATE=20');
}
const RATE = Number(RATE_RAW);

const DURATION = String(__ENV.DURATION ?? '').trim();
if (DURATION === '') {
  throw new Error('DURATION must be set, e.g. -e DURATION=60s');
}

const API = __ENV.API || 'http://localhost:3000';
const KEY = 'bench-key';

// Fixed text set: the same texts, in the same order, in every run.
const TEXTS = [
  'Delivery was fast and the product works great',
  'The package arrived late and the box was damaged',
  'Excellent quality for the price, I would buy again',
  'The battery died after two days, very disappointing',
  'Customer support answered quickly and solved my problem',
  'It stopped working after a week and nobody replied to my emails',
  'Exactly as described, easy to set up and use',
  'The colours look cheap and the fabric feels thin',
];

export const options = {
  scenarios: {
    load: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
  },
  thresholds: {
    checks: ['rate==1.0'],
  },
};

export default function () {
  const text = TEXTS[exec.scenario.iterationInTest % TEXTS.length];
  const res = http.post(`${API}/jobs`, JSON.stringify({ text }), {
    headers: { 'Content-Type': 'application/json', 'X-API-Key': KEY },
  });
  check(res, { 'status is 202': (r) => r.status === 202 });
}
