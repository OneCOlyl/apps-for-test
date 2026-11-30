// Резкий всплеск x10 и обратно. Вопросы: выдерживает ли сервис, как быстро восстанавливается latency?
import { getAccount, randomPair, randInt, transfer, ACCOUNTS } from './lib.js';

const BASE = Number(__ENV.RATE || 500);

export const options = {
  scenarios: {
    spike: {
      executor: 'ramping-arrival-rate',
      startRate: BASE,
      timeUnit: '1s',
      preAllocatedVUs: 500,
      maxVUs: Number(__ENV.MAX_VUS || 10000),
      stages: [
        { target: BASE, duration: '30s' },
        { target: BASE * 10, duration: '5s' }, // всплеск
        { target: BASE * 10, duration: '30s' },
        { target: BASE, duration: '5s' },
        { target: BASE, duration: '60s' }, // восстановление
      ],
    },
  },
};

export default function () {
  if (Math.random() < 0.8) getAccount(randInt(1, ACCOUNTS));
  else transfer(...randomPair(), randInt(1, 100));
}
