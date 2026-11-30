// Сценарий «Вычисления»: тяжёлая агрегация на main thread против Web Worker.

export interface Transfers {
  from: Uint32Array;
  to: Uint32Array;
  amount: Float64Array;
}

export interface AggregateResult {
  count: number;
  total: number;
  median: number;
  p99: number;
  top: [number, number][]; // [accountId, net]
  histogram: number[]; // 20 корзин по сумме
}

export type ComputeMode = 'main' | 'worker-clone' | 'worker-transfer';

export interface ComputeTiming {
  mode: ComputeMode;
  n: number;
  totalMs: number; // от клика до результата
  postMs: number; // сколько main thread потратил на postMessage (структурное клонирование)
  computeMs: number; // чистое время вычисления (там, где оно шло)
  maxFrameGapMs: number; // самая длинная «дыра» между кадрами — насколько замерзал UI
  result: AggregateResult;
}

export function generateTransfers(n: number, accounts = 1_000_000): Transfers {
  const from = new Uint32Array(n);
  const to = new Uint32Array(n);
  const amount = new Float64Array(n);
  let seed = 42;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    from[i] = 1 + Math.floor(rnd() * accounts);
    to[i] = 1 + Math.floor(rnd() * accounts);
    amount[i] = 1 + Math.floor(rnd() * 100_000);
  }
  return { from, to, amount };
}

/**
 * Агрегация. ВАЖНО: функция самодостаточна (без замыканий и импортов) —
 * её исходник через toString() вставляется в код воркера.
 */
export function aggregate(from: Uint32Array, to: Uint32Array, amount: Float64Array): AggregateResult {
  const n = amount.length;
  let maxId = 0;
  for (let i = 0; i < n; i++) {
    if (from[i] > maxId) maxId = from[i];
    if (to[i] > maxId) maxId = to[i];
  }
  const net = new Float64Array(maxId + 1);
  let total = 0;
  for (let i = 0; i < n; i++) {
    net[from[i]] -= amount[i];
    net[to[i]] += amount[i];
    total += amount[i];
  }
  // Топ-10 по чистому притоку: частичный отбор без полной сортировки.
  const top: [number, number][] = [];
  for (let id = 1; id <= maxId; id++) {
    const v = net[id];
    if (top.length < 10 || v > top[top.length - 1][1]) {
      top.push([id, v]);
      top.sort((a, b) => b[1] - a[1]);
      if (top.length > 10) top.pop();
    }
  }
  // Медиана и p99 честно, через сортировку копии — это и есть «тяжёлая» часть.
  const sorted = amount.slice().sort();
  const median = sorted[Math.floor(n / 2)];
  const p99 = sorted[Math.floor(n * 0.99)];
  const histogram = new Array(20).fill(0);
  const maxAmount = sorted[n - 1] || 1;
  for (let i = 0; i < n; i++) histogram[Math.min(19, Math.floor((amount[i] / maxAmount) * 20))]++;
  return { count: n, total, median, p99, top, histogram };
}

let worker: Worker | null = null;

function getWorker(): Worker {
  if (worker) return worker;
  // Воркер из Blob: работает одинаково в Vite, Angular CLI и без бандлера.
  const src = `
    const aggregate = ${aggregate.toString()};
    onmessage = (e) => {
      const { from, to, amount } = e.data;
      const t0 = performance.now();
      const result = aggregate(from, to, amount);
      postMessage({ result, computeMs: performance.now() - t0 });
    };`;
  worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  return worker;
}

/** Меряет «замерзание» UI: максимальный интервал между кадрами, пока идёт работа. */
class FrameGapMeter {
  private last = performance.now();
  private raf = 0;
  max = 0;
  start(): void {
    this.last = performance.now();
    this.max = 0;
    const loop = (t: number) => {
      this.max = Math.max(this.max, t - this.last);
      this.last = t;
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }
  stop(): number {
    cancelAnimationFrame(this.raf);
    this.max = Math.max(this.max, performance.now() - this.last);
    return this.max;
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)));

/**
 * Запуск агрегации выбранным способом.
 * worker-transfer передаёт ArrayBuffer-ы «по владению» (zero-copy): после этого
 * массивы в main thread становятся пустыми (detached) — данные надо генерировать заново.
 */
export async function runCompute(data: Transfers, mode: ComputeMode): Promise<ComputeTiming> {
  const meter = new FrameGapMeter();
  meter.start();
  await nextFrame(); // дать UI отрисовать «идёт вычисление»
  const t0 = performance.now();
  let result: AggregateResult;
  let computeMs: number;
  let postMs = 0;

  if (mode === 'main') {
    const c0 = performance.now();
    result = aggregate(data.from, data.to, data.amount);
    computeMs = performance.now() - c0;
  } else {
    const w = getWorker();
    const done = new Promise<{ result: AggregateResult; computeMs: number }>((resolve) => {
      w.onmessage = (e) => resolve(e.data);
    });
    const p0 = performance.now();
    if (mode === 'worker-transfer') {
      w.postMessage(data, [data.from.buffer, data.to.buffer, data.amount.buffer]);
    } else {
      w.postMessage(data);
    }
    postMs = performance.now() - p0;
    ({ result, computeMs } = await done);
  }
  const totalMs = performance.now() - t0;
  await nextFrame();
  return { mode, n: result.count, totalMs, postMs, computeMs, maxFrameGapMs: meter.stop(), result };
}

export const isDetached = (t: Transfers): boolean => t.amount.length === 0;
