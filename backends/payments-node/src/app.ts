import Fastify, { type FastifyReply } from 'fastify';
import pg from 'pg';
import { Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';

const METRICS_PORT = 9100;
const workers = Number(process.env.WORKERS ?? 1);
// Пул делится между воркерами: суммарно DB_POOL_SIZE соединений на контейнер, как у других языков.
const poolSize = Math.max(1, Math.floor(Number(process.env.DB_POOL_SIZE ?? 32) / workers));

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: poolSize });

// ---------- metrics (одинаковые имена во всех языках) ----------
collectDefaultMetrics();
const buckets = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const reqTotal = new Counter({ name: 'http_requests_total', help: 'HTTP requests', labelNames: ['method', 'route', 'status'] });
const reqDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP latency',
  labelNames: ['method', 'route'],
  buckets,
});
new Gauge({
  name: 'db_pool_in_use',
  help: 'DB connections checked out',
  collect() {
    this.set(db.totalCount - db.idleCount);
  },
});

class HttpError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

const app = Fastify({ logger: false });

app.addHook('onResponse', async (req, reply) => {
  const route = req.routeOptions.url;
  if (!route || route === '/metrics' || route === '/health') return;
  const method = req.method;
  reqDuration.observe({ method, route }, reply.elapsedTime / 1000);
  reqTotal.inc({ method, route, status: String(reply.statusCode) });
});

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
  if (err.statusCode === 400) return reply.code(400).send({ error: 'bad_request' }); // невалидный JSON
  console.error('internal error', err);
  return reply.code(500).send({ error: 'internal' });
});

app.get('/health', async () => 'ok');

app.get('/metrics', async (_req, reply: FastifyReply) => {
  const res = await fetch(`http://127.0.0.1:${METRICS_PORT}/metrics`);
  reply.header('Content-Type', res.headers.get('content-type') ?? 'text/plain');
  return res.text();
});

const isInt = (v: unknown): v is number => Number.isSafeInteger(v);

app.post<{ Body: { balance?: unknown } }>('/accounts', async (req, reply) => {
  const balance = req.body?.balance;
  if (!isInt(balance) || balance < 0) throw new HttpError(400, 'bad_request');
  const { rows } = await db.query('INSERT INTO accounts(balance) VALUES ($1) RETURNING id', [balance]);
  return reply.code(201).send({ id: Number(rows[0].id), balance });
});

app.get<{ Params: { id: string } }>('/accounts/:id', async (req) => {
  if (!/^\d+$/.test(req.params.id)) throw new HttpError(400, 'bad_request');
  const id = Number(req.params.id);
  const { rows } = await db.query('SELECT balance FROM accounts WHERE id = $1', [id]);
  if (rows.length === 0) throw new HttpError(404, 'not_found');
  return { id, balance: Number(rows[0].balance) };
});

app.post<{ Body: { from?: unknown; to?: unknown; amount?: unknown } }>('/transfers', async (req, reply) => {
  const key = req.headers['idempotency-key'];
  const { from, to, amount } = req.body ?? {};
  if (typeof key !== 'string' || key.length === 0 || key.length > 64) throw new HttpError(400, 'bad_request');
  if (!isInt(from) || !isInt(to) || !isInt(amount) || amount <= 0 || from <= 0 || to <= 0 || from === to) {
    throw new HttpError(400, 'bad_request');
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // 1. Идемпотентность через UNIQUE(idempotency_key).
    const ins = await client.query(
      `INSERT INTO transfers(idempotency_key, from_id, to_id, amount) VALUES ($1,$2,$3,$4)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [key, from, to, amount],
    );
    if (ins.rows.length === 0) {
      const { rows } = await client.query(
        'SELECT id, from_id, to_id, amount FROM transfers WHERE idempotency_key = $1',
        [key],
      );
      await client.query('COMMIT');
      const t = rows[0];
      return reply.code(200).send({ id: Number(t.id), from: Number(t.from_id), to: Number(t.to_id), amount: Number(t.amount) });
    }

    // 2. Порядок блокировок по возрастанию id — защита от deadlock.
    for (const acc of from < to ? [from, to] : [to, from]) {
      const delta = acc === from ? -amount : amount;
      const upd = await client.query(
        'UPDATE accounts SET balance = balance + $2 WHERE id = $1 AND balance + $2 >= 0',
        [acc, delta],
      );
      if (upd.rowCount === 0) {
        const ex = await client.query('SELECT 1 FROM accounts WHERE id = $1', [acc]);
        throw new HttpError(ex.rowCount === 0 ? 404 : 422, ex.rowCount === 0 ? 'not_found' : 'insufficient_funds');
      }
    }
    await client.query('COMMIT');
    return reply.code(201).send({ id: Number(ins.rows[0].id), from, to, amount });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
});

/** Целый query-параметр: нет → def; не число или < min → null (400). */
function queryInt(v: unknown, def: number, min: number): number | null {
  if (v === undefined || v === '') return def;
  if (typeof v !== 'string' || !/^-?\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= min ? n : null;
}

// Keyset-пагинация: WHERE id > after ORDER BY id. Не деградирует на дальних страницах, в отличие от OFFSET.
app.get<{ Querystring: Record<string, string> }>('/accounts', async (req) => {
  const after = queryInt(req.query.after, 0, 0);
  const limit = queryInt(req.query.limit, 100, 1);
  if (after === null || limit === null || limit > 1000) throw new HttpError(400, 'bad_request');
  const { rows } = await db.query('SELECT id, balance FROM accounts WHERE id > $1 ORDER BY id LIMIT $2', [after, limit]);
  const items = rows.map((r) => ({ id: Number(r.id), balance: Number(r.balance) }));
  return { items, next_after: items.length === limit ? items[items.length - 1].id : null };
});

app.get<{ Querystring: Record<string, string> }>('/transfers', async (req) => {
  const before = queryInt(req.query.before, Number.MAX_SAFE_INTEGER, 1);
  const limit = queryInt(req.query.limit, 50, 1);
  if (before === null || limit === null || limit > 1000) throw new HttpError(400, 'bad_request');
  const { rows } = await db.query(
    `SELECT id, from_id, to_id, amount, (extract(epoch FROM created_at) * 1000)::bigint AS created_at
     FROM transfers WHERE id < $1 ORDER BY id DESC LIMIT $2`,
    [before, limit],
  );
  const items = rows.map((r) => ({
    id: Number(r.id),
    from: Number(r.from_id),
    to: Number(r.to_id),
    amount: Number(r.amount),
    created_at: Number(r.created_at),
  }));
  return { items, next_before: items.length === limit ? items[items.length - 1].id : null };
});

app.get('/stats', async () => {
  const { rows } = await db.query(
    `SELECT (SELECT count(*) FROM accounts) AS accounts,
            (SELECT coalesce(sum(balance),0) FROM accounts) AS total_balance,
            (SELECT count(*) FROM transfers) AS transfers`,
  );
  const r = rows[0];
  return { accounts: Number(r.accounts), total_balance: Number(r.total_balance), transfers: Number(r.transfers) };
});

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 8080), backlog: 4096 });
console.log(`payments-node worker ${process.pid} ready (pool=${poolSize})`);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
}
