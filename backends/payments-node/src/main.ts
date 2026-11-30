// payments-node — реализация Payments Lab API на Node.js.
// Один event loop = одно ядро. node:cluster форкает WORKERS процессов на один порт.
// Primary-процесс собирает метрики со всех воркеров (prom-client AggregatorRegistry).
import cluster from 'node:cluster';
import http from 'node:http';
import { AggregatorRegistry } from 'prom-client';

const METRICS_PORT = 9100; // совпадает с app.ts
const workers = Number(process.env.WORKERS ?? 1);

if (cluster.isPrimary) {
  const aggregator = new AggregatorRegistry();
  for (let i = 0; i < workers; i++) cluster.fork();
  let stopping = false;
  cluster.on('exit', (w, code) => {
    if (stopping) {
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(0);
      return;
    }
    console.error(`worker ${w.process.pid} died (code ${code}), restarting`);
    cluster.fork();
  });
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      stopping = true;
      for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGTERM');
    });
  }

  // Внутренний endpoint: воркер проксирует сюда GET /metrics.
  http
    .createServer(async (_req, res) => {
      try {
        const body = await aggregator.clusterMetrics();
        res.writeHead(200, { 'Content-Type': aggregator.contentType }).end(body);
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    })
    .listen(METRICS_PORT, '127.0.0.1');
  console.log(`payments-node primary ${process.pid}: ${workers} workers`);
} else {
  new AggregatorRegistry(); // регистрирует IPC-слушатель в воркере
  await import('./app.ts');
}
