// Функциональная проверка контракта. Должен проходить на любой реализации.
import http from 'k6/http';
import { check, fail } from 'k6';
import { BASE_URL, createAccount, getAccount, transfer, stats, uniqueKey } from './lib.js';

// В smoke 4xx — ожидаемые ответы (проверяем именно их), не считаем их ошибками.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 499 }));

export const options = { vus: 1, iterations: 1, thresholds: { checks: ['rate==1'] } };

export default function () {
  const before = stats();
  const a = createAccount(1000);
  const b = createAccount(0);

  check(getAccount(a), { 'get 200': (r) => r.status === 200 && r.json('balance') === 1000 });
  check(getAccount(999999999), { 'get unknown 404': (r) => r.status === 404 });
  check(http.get(`${BASE_URL}/accounts/abc`), { 'get bad id 400': (r) => r.status === 400 });

  const key = uniqueKey('smoke');
  const t1 = transfer(a, b, 300, key);
  check(t1, { 'transfer 201': (r) => r.status === 201 && r.json('amount') === 300 });
  const t2 = transfer(a, b, 300, key);
  check(t2, {
    'repeat same key 200': (r) => r.status === 200,
    'repeat returns same id': (r) => r.json('id') === t1.json('id'),
  });

  check(transfer(a, b, 10_000), { 'insufficient 422': (r) => r.status === 422 });
  check(transfer(a, 999999999, 1), { 'unknown target 404': (r) => r.status === 404 });
  check(transfer(a, a, 1), { 'self transfer 400': (r) => r.status === 400 });
  check(transfer(a, b, -5), { 'negative amount 400': (r) => r.status === 400 });
  check(
    http.post(`${BASE_URL}/transfers`, JSON.stringify({ from: a, to: b, amount: 1 }), {
      headers: { 'Content-Type': 'application/json' },
    }),
    { 'missing key 400': (r) => r.status === 400 },
  );
  check(
    http.post(`${BASE_URL}/accounts`, '{not json', { headers: { 'Content-Type': 'application/json' } }),
    { 'bad json 400': (r) => r.status === 400 },
  );

  // Keyset-пагинация счетов: страница начиная после a-1 содержит a и b.
  const page = http.get(`${BASE_URL}/accounts?after=${a - 1}&limit=2`);
  check(page, {
    'list accounts 200': (r) => r.status === 200,
    'list accounts keyset': (r) => r.json('items.0.id') === a && r.json('items.1.id') === b && r.json('next_after') === b,
  });
  check(http.get(`${BASE_URL}/accounts?after=${b}&limit=1000`), {
    'last page next_after=null': (r) => r.status === 200 && r.json('next_after') === null,
  });
  check(http.get(`${BASE_URL}/accounts?limit=5000`), { 'list limit>1000 400': (r) => r.status === 400 });
  check(http.get(`${BASE_URL}/accounts?after=abc`), { 'list bad after 400': (r) => r.status === 400 });

  // Лента переводов: самый свежий сверху — наш t1.
  const feed = http.get(`${BASE_URL}/transfers?limit=1`);
  check(feed, {
    'list transfers 200': (r) => r.status === 200,
    'latest transfer first': (r) => r.json('items.0.id') === t1.json('id') && r.json('items.0.amount') === 300,
    'created_at is unix ms': (r) => Math.abs(r.json('items.0.created_at') - Date.now()) < 60_000,
  });

  check(getAccount(a), { 'a = 700': (r) => r.json('balance') === 700 });
  check(getAccount(b), { 'b = 300': (r) => r.json('balance') === 300 });

  const after = stats();
  if (!check(after, { 'money conserved': (s) => s.total_balance === before.total_balance + 1000 })) {
    fail(`total_balance ${before.total_balance} -> ${after.total_balance}`);
  }
}
