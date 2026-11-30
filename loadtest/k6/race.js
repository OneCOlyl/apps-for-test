// Гонки и блокировки: много параллельных переводов между МАЛЫМ числом «горячих» счетов.
// Проверяет: баланс не уходит в минус, сумма денег сохраняется, нет deadlock (500).
// HOT=2 — максимальная конкуренция за одну пару строк.
import { check, fail } from 'k6';
import { createAccount, getAccount, randInt, stats, transfer } from './lib.js';

const HOT = Number(__ENV.HOT || 10);
const START_BALANCE = 1000;

export const options = {
  scenarios: {
    race: { executor: 'constant-vus', vus: Number(__ENV.VUS || 200), duration: __ENV.DURATION || '30s' },
  },
  thresholds: { 'checks{type:transfer}': ['rate==1'], 'checks{type:invariant}': ['rate==1'] },
};

export function setup() {
  const ids = Array.from({ length: HOT }, () => createAccount(START_BALANCE));
  return { ids };
}

export default function ({ ids }) {
  const i = randInt(0, ids.length - 1);
  let j = randInt(0, ids.length - 2);
  if (j >= i) j++;
  // Суммы крупные, чтобы часто упираться в insufficient_funds.
  const r = transfer(ids[i], ids[j], randInt(1, 400));
  check(r, { 'no 5xx (deadlock/serialization)': (res) => res.status === 201 || res.status === 422 }, { type: 'transfer' });
}

export function teardown({ ids }) {
  const balances = ids.map((id) => getAccount(id).json('balance'));
  const sum = balances.reduce((a, b) => a + b, 0);
  console.log(`hot balances: ${balances.join(', ')}`);
  const ok = check(null, {
    'no negative balance': () => balances.every((b) => b >= 0),
    'money conserved on hot accounts': () => sum === HOT * START_BALANCE,
  }, { type: 'invariant' });
  if (!ok) fail(`invariant broken: sum=${sum}, expected ${HOT * START_BALANCE}`);
  console.log(`global stats: ${JSON.stringify(stats())}`);
}
