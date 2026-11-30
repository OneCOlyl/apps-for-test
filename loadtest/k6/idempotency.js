// Идемпотентность под конкуренцией: КАЖДЫЙ ключ отправляется параллельно DUP раз.
// Ожидание: ровно один 201 на ключ, остальные 200 с тем же id, деньги списаны один раз.
import http from 'k6/http';
import { check, fail } from 'k6';
import { BASE_URL, createAccount, getAccount, stats, uniqueKey } from './lib.js';

const DUP = Number(__ENV.DUP || 20);
const KEYS = Number(__ENV.KEYS || 200);
const AMOUNT = 1;

export const options = {
  scenarios: { dup: { executor: 'shared-iterations', vus: 20, iterations: KEYS } },
  thresholds: { checks: ['rate==1'] },
};

export function setup() {
  return { from: createAccount(KEYS * AMOUNT * 10), to: createAccount(0), before: stats().transfers };
}

export default function ({ from, to }) {
  const key = uniqueKey('idem');
  const body = JSON.stringify({ from, to, amount: AMOUNT });
  const params = { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, tags: { name: 'POST /transfers' } };
  // http.batch шлёт запросы параллельно — настоящая гонка за один ключ.
  const res = http.batch(Array.from({ length: DUP }, () => ['POST', `${BASE_URL}/transfers`, body, params]));
  const created = res.filter((r) => r.status === 201).length;
  const ids = new Set(res.map((r) => r.json('id')));
  check(null, {
    'exactly one 201 per key': () => created === 1,
    'all responses share one id': () => ids.size === 1,
    'rest are 200': () => res.every((r) => r.status === 200 || r.status === 201),
  });
}

export function teardown({ to, before }) {
  const got = getAccount(to).json('balance');
  const created = stats().transfers - before;
  console.log(`receiver balance=${got} (expected ${KEYS * AMOUNT}), transfers created=${created} (expected ${KEYS})`);
  if (got !== KEYS * AMOUNT) fail('double spend detected!');
}
