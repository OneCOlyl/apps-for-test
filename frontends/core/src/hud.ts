// Perf HUD: FPS, long tasks, JS heap, число DOM-узлов, пользовательские метрики.
// Написан на чистом DOM и обновляется раз в секунду — измерительный прибор
// НЕ должен зависеть от фреймворка, который он измеряет.

interface ChromeMemory {
  usedJSHeapSize: number;
}

export class PerfHud {
  private el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private frames = 0;
  private fpsHistory: number[] = [];
  private longTasks: { start: number; duration: number }[] = [];
  private custom = new Map<string, string>();
  private lastRender: { label: string; ms: number } | null = null;
  private timer = 0;
  private raf = 0;

  constructor(private readonly framework: string) {
    this.el = document.createElement('div');
    this.el.className = 'lab-hud';
    this.canvas = document.createElement('canvas');
    this.canvas.width = 180;
    this.canvas.height = 36;
  }

  mount(parent: HTMLElement = document.body): this {
    parent.appendChild(this.el);
    const loop = () => {
      this.frames++;
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);

    // Long Tasks API (Chromium): любая задача > 50 мс на main thread.
    if (PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) this.longTasks.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: 'longtask', buffered: false });
    }
    this.timer = window.setInterval(() => this.tick(), 1000);
    this.tick();
    return this;
  }

  /** Произвольная метрика приложения, показывается в HUD. */
  set(key: string, value: string | number): void {
    this.custom.set(key, typeof value === 'number' ? fmtNum(value) : value);
  }

  delete(key: string): void {
    this.custom.delete(key);
  }

  /**
   * Время от изменения состояния до следующей отрисовки кадра.
   * Вызывать сразу после изменения состояния: двойной rAF ≈ «кадр с изменениями нарисован».
   */
  measureRender(label: string, startedAt = performance.now()): Promise<number> {
    return new Promise((resolve) => {
      requestAnimationFrame(() =>
        setTimeout(() => {
          const ms = performance.now() - startedAt;
          this.lastRender = { label, ms };
          resolve(ms);
        }),
      );
    });
  }

  private tick(): void {
    const fps = this.frames;
    this.frames = 0;
    this.fpsHistory.push(fps);
    if (this.fpsHistory.length > 60) this.fpsHistory.shift();
    const now = performance.now();
    this.longTasks = this.longTasks.filter((t) => now - t.start < 10_000);
    const ltMs = this.longTasks.reduce((s, t) => s + t.duration, 0);
    const mem = (performance as Performance & { memory?: ChromeMemory }).memory;
    const nodes = document.getElementsByTagName('*').length;

    const rows: [string, string, string?][] = [
      ['FPS', String(fps), fps < 30 ? 'bad' : fps < 55 ? 'warn' : 'ok'],
      ['Long tasks (10s)', `${this.longTasks.length} / ${fmtNum(ltMs)} ms`, this.longTasks.length ? 'warn' : 'ok'],
      ['JS heap', mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(0)} MB` : 'n/a (не Chromium)'],
      ['DOM nodes', fmtNum(nodes), nodes > 20_000 ? 'warn' : undefined],
    ];
    if (this.lastRender) rows.push([`Render: ${this.lastRender.label}`, `${this.lastRender.ms.toFixed(1)} ms`]);
    for (const [k, v] of this.custom) rows.push([k, v]);

    this.el.innerHTML =
      `<div class="lab-hud__title">${this.framework}</div>` +
      rows.map(([k, v, c]) => `<div class="lab-hud__row"><span>${k}</span><b class="${c ?? ''}">${v}</b></div>`).join('');
    this.el.appendChild(this.canvas);
    this.drawSparkline();
  }

  private drawSparkline(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { width: w, height: h } = this.canvas;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = '#3ddc97';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    this.fpsHistory.forEach((fps, i) => {
      const x = (i / 59) * w;
      const y = h - (Math.min(fps, 60) / 60) * (h - 2) - 1;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
  }

  destroy(): void {
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    this.el.remove();
  }
}

const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
export const fmtNum = (n: number): string => nf.format(n);

// Форматтер создаётся ОДИН раз: new Intl.NumberFormat на каждую строку — частая скрытая причина тормозов.
const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', minimumFractionDigits: 2 });
export const fmtMoney = (kopecks: number): string => money.format(kopecks / 100);

export const fmtMs = (ms: number): string => (ms < 10 ? ms.toFixed(2) : ms < 100 ? ms.toFixed(1) : fmtNum(ms)) + ' ms';

export const fmtBytes = (b: number): string =>
  b > 1048576 ? `${(b / 1048576).toFixed(0)} MB` : `${(b / 1024).toFixed(0)} KB`;
