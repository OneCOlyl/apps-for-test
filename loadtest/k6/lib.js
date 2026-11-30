// Общие хелперы для всех сценариев.
import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';

export const BASE_URL = __ENV.BASE_URL || 'http://payments-go:8080';
// Сколько счетов засеяно через `make seed` (id 1..ACCOUNTS).
export const ACCOUNTS = Number(__ENV.ACCOUNTS || 100000);

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// 422 (insufficient_funds) — нормальный бизнес-ответ, не ошибка.
http.setResponseCallback(http.expectedStatuses(200, 201, 422));

export const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

let seq = 0;
export function uniqueKey(prefix = 'k') {
  // Уникально в рамках прогона: run-id + VU + счётчик.
  return `${prefix}-${__ENV.RUN_ID || 'r'}-${exec.vu.idInTest}-${++seq}`;
}

export function createAccount(balance) {
  const res = http.post(`${BASE_URL}/accounts`, JSON.stringify({ balance }), {
    headers: JSON_HEADERS,
    tags: { name: 'POST /accounts' },
  });
  check(res, { 'account created': (r) => r.status === 201 });
  return res.json('id');
}

export function getAccount(id) {
  return http.get(`${BASE_URL}/accounts/${id}`, { tags: { name: 'GET /accounts/{id}' } });
}

export function transfer(from, to, amount, key = uniqueKey()) {
  return http.post(`${BASE_URL}/transfers`, JSON.stringify({ from, to, amount }), {
    headers: { ...JSON_HEADERS, 'Idempotency-Key': key },
    tags: { name: 'POST /transfers' },
  });
}

export function stats() {
  return http.get(`${BASE_URL}/stats`, { tags: { name: 'GET /stats' } }).json();
}

// Случайная пара разных счетов из засеянного диапазона.
export function randomPair(n = ACCOUNTS) {
  const from = randInt(1, n);
  let to = randInt(1, n - 1);
  if (to >= from) to++;
  return [from, to];
}
