// Клиент realtime-потока (backends/lab-feed) и состояние ленты.

export interface FeedEvent {
  id: number;
  from: number;
  to: number;
  amount: number;
  ts: number; // unix ms, время генерации на сервере
}

export type FeedFormat = 'json' | 'binary';
/**
 * Как приложение применяет события к UI:
 *  per-event   — отдельное обновление состояния на КАЖДОЕ событие (анти-паттерн; фреймворк может спасти батчингом);
 *  per-message — одно обновление на WS-сообщение (≈10 мс событий);
 *  raf         — копим, применяем раз в кадр (requestAnimationFrame).
 */
export type FeedStrategy = 'per-event' | 'per-message' | 'raf';

export interface ServerStats {
  sent: number;
  dropped: number;
  rate: number;
}

const BINARY_EVENT_SIZE = 24;

export function feedUrl(rate: number, format: FeedFormat): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/feed/ws?rate=${rate}&format=${format}`;
}

export function decodeBinary(buf: ArrayBuffer): FeedEvent[] {
  const v = new DataView(buf);
  const n = buf.byteLength / BINARY_EVENT_SIZE;
  const out = new Array<FeedEvent>(n);
  for (let i = 0, o = 0; i < n; i++, o += BINARY_EVENT_SIZE) {
    out[i] = {
      id: v.getUint32(o, true),
      from: v.getUint32(o + 4, true),
      to: v.getUint32(o + 8, true),
      amount: v.getUint32(o + 12, true),
      ts: v.getFloat64(o + 16, true),
    };
  }
  return out;
}

/**
 * WebSocket-клиент. Отдаёт события согласно стратегии, считает принятые/с и время разбора.
 * onApply вызывается: per-event — на каждое событие; per-message — на сообщение; raf — раз в кадр.
 */
export class FeedClient {
  private ws: WebSocket | null = null;
  private pending: FeedEvent[] = [];
  private rafId = 0;
  received = 0;
  decodeMs = 0;
  server: ServerStats | null = null;

  constructor(
    private readonly onApply: (events: FeedEvent[]) => void,
    private readonly onStatus?: (connected: boolean) => void,
  ) {}

  connect(rate: number, format: FeedFormat, strategy: FeedStrategy): void {
    this.disconnect();
    this.received = 0;
    this.decodeMs = 0;
    this.server = null;
    const ws = new WebSocket(feedUrl(rate, format));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => this.onStatus?.(true);
    ws.onclose = () => this.onStatus?.(false);
    ws.onmessage = (m) => {
      const t0 = performance.now();
      let events: FeedEvent[];
      if (typeof m.data === 'string') {
        const parsed = JSON.parse(m.data);
        if (!Array.isArray(parsed)) {
          this.server = parsed as ServerStats;
          return;
        }
        events = parsed;
      } else {
        events = decodeBinary(m.data as ArrayBuffer);
      }
      this.decodeMs += performance.now() - t0;
      this.received += events.length;

      if (strategy === 'per-event') {
        for (const e of events) this.onApply([e]);
      } else if (strategy === 'per-message') {
        this.onApply(events);
      } else {
        for (const e of events) this.pending.push(e);
        if (!this.rafId) {
          this.rafId = requestAnimationFrame(() => {
            this.rafId = 0;
            const batch = this.pending;
            this.pending = [];
            this.onApply(batch);
          });
        }
      }
    };
    this.ws = ws;
  }

  disconnect(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.pending = [];
    this.ws?.close();
    this.ws = null;
  }
}

/**
 * Состояние ленты, общее для всех фреймворков (мутабельное — фреймворк лишь перерисовывает).
 * Последние `keep` событий (новые сверху) + счётчики по 100 «горячим» счетам.
 */
export class FeedState {
  readonly keep: number;
  latest: FeedEvent[] = [];
  applied = 0; // сколько событий применено
  updates = 0; // сколько раз вызвано apply (≈ сколько раз UI просили обновиться)
  lastLatencyMs = 0;
  private hot = new Float64Array(101); // счётчик событий по счетам 1..100
  private hotSum = new Float64Array(101);

  constructor(keep = 50) {
    this.keep = keep;
  }

  apply(events: FeedEvent[]): void {
    this.updates++;
    this.applied += events.length;
    for (const e of events) {
      if (e.from <= 100) {
        this.hot[e.from]++;
        this.hotSum[e.from] -= e.amount;
      }
      if (e.to <= 100) {
        this.hot[e.to]++;
        this.hotSum[e.to] += e.amount;
      }
    }
    // Новые сверху, храним не больше keep (копия — чтобы фреймворки видели новую ссылку).
    const fresh = events.length >= this.keep ? events.slice(-this.keep) : events;
    const next = new Array<FeedEvent>(Math.min(this.keep, fresh.length + this.latest.length));
    let k = 0;
    for (let i = fresh.length - 1; i >= 0 && k < next.length; i--) next[k++] = fresh[i];
    for (let i = 0; k < next.length; i++) next[k++] = this.latest[i];
    this.latest = next;
    if (events.length) this.lastLatencyMs = Date.now() - events[events.length - 1].ts;
  }

  /** Топ-N горячих счетов по числу событий. */
  topHot(n = 10): { id: number; count: number; net: number }[] {
    const ids: number[] = [];
    for (let i = 1; i <= 100; i++) if (this.hot[i] > 0) ids.push(i);
    ids.sort((a, b) => this.hot[b] - this.hot[a]);
    return ids.slice(0, n).map((id) => ({ id, count: this.hot[id], net: this.hotSum[id] }));
  }

  reset(): void {
    this.latest = [];
    this.applied = 0;
    this.updates = 0;
    this.lastLatencyMs = 0;
    this.hot.fill(0);
    this.hotSum.fill(0);
  }
}
