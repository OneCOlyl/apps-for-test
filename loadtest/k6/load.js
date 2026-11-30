// Стабильная нагрузка: фиксированный RPS (open model), смесь чтений и переводов.
// RATE=5000 DURATION=2m READ_RATIO=0.8 make load IMPL=go
import { check } from 'k6';
import { getAccount, randomPair, randInt, transfer, ACCOUNTS } from './lib.js';

const RATE = Number(__ENV.RATE || 1000);
const READ_RATIO = Number(__ENV.READ_RATIO || 0.8);

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate', // RPS не падает, если сервис тормозит → видно очередь
      rate: RATE,
      timeUnit: '1s',
      duration: __ENV.DURATION || '1m',
      preAllocatedVUs: Math.min(RATE, 2000),
      maxVUs: Number(__ENV.MAX_VUS || 5000),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:GET /accounts/{id}}': ['p(99)<50'],
    'http_req_duration{name:POST /transfers}': ['p(99)<100'],
  },
};

export default function () {
  if (Math.random() < READ_RATIO) {
    check(getAccount(randInt(1, ACCOUNTS)), { 'read ok': (r) => r.status === 200 });
  } else {
    const [from, to] = randomPair();
    check(transfer(from, to, randInt(1, 100)), { 'transfer ok': (r) => r.status === 201 || r.status === 422 });
  }
}
