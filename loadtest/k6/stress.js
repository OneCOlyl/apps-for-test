// Поиск точки насыщения: RPS растёт ступенями, пока latency/ошибки не взлетят.
// Смотри в Grafana, на каком RPS p99 «ломается» — это и есть capacity.
import { getAccount, randomPair, randInt, transfer, ACCOUNTS } from './lib.js';

const MAX = Number(__ENV.MAX_RATE || 20000);
const STEP = __ENV.STEP || '30s';

export const options = {
  scenarios: {
    ramp: {
      executor: 'ramping-arrival-rate',
      startRate: Math.round(MAX / 10),
      timeUnit: '1s',
      preAllocatedVUs: 1000,
      maxVUs: Number(__ENV.MAX_VUS || 10000),
      stages: [0.25, 0.5, 0.75, 1].flatMap((f) => [
        { target: Math.round(MAX * f), duration: '10s' },
        { target: Math.round(MAX * f), duration: STEP },
      ]),
    },
  },
  // Не прерываем тест — цель увидеть деградацию.
  thresholds: { http_req_failed: [{ threshold: 'rate<0.5', abortOnFail: false }] },
};

export default function () {
  if (Math.random() < Number(__ENV.READ_RATIO || 0.8)) getAccount(randInt(1, ACCOUNTS));
  else transfer(...randomPair(), randInt(1, 100));
}
