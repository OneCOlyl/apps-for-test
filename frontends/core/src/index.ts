export * from './table.js';
export * from './virtual.js';
export * from './feed.js';
export * from './compute.js';
export * from './hud.js';

/** Общие константы UI: одинаковые во всех фреймворках, чтобы сравнение было честным. */
export const ROW_HEIGHT = 28;
export const VIEWPORT_HEIGHT = 480;
/** Наивный режим рендерит не больше стольких строк — дальше вкладка браузера может умереть. */
export const NAIVE_LIMIT = 50_000;
export const TABLE_SIZES = [10_000, 100_000, 1_000_000];
export const FEED_RATES = [100, 1_000, 5_000, 20_000, 50_000];
export const COMPUTE_SIZES = [1_000_000, 5_000_000, 10_000_000];

export const TABS = [
  { id: 'table', title: 'Таблица 1M' },
  { id: 'feed', title: 'Live feed' },
  { id: 'compute', title: 'Вычисления' },
] as const;
export type TabId = (typeof TABS)[number]['id'];

export const FRAMEWORKS = [
  { id: 'vanilla', title: 'Vanilla JS' },
  { id: 'angular', title: 'Angular' },
  { id: 'react', title: 'React' },
  { id: 'vue', title: 'Vue' },
  { id: 'svelte', title: 'Svelte' },
  { id: 'solid', title: 'Solid' },
] as const;

/**
 * Шарик, который двигает JavaScript (rAF + style.transform) — замирает, когда main thread занят.
 * Рядом CSS-спиннер: его крутит compositor, он продолжает вращаться даже при блокировке JS.
 */
export function animateJsDot(dot: HTMLElement, trackWidth = 220): () => void {
  let raf = 0;
  const loop = (t: number) => {
    const x = ((Math.sin(t / 400) + 1) / 2) * (trackWidth - 26);
    dot.style.transform = `translateX(${x}px)`;
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(raf);
}

/** Простая debounce — для фильтра (сравни поведение с ней и без неё). */
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): (...a: A) => void {
  let t = 0;
  return (...a: A) => {
    clearTimeout(t);
    t = window.setTimeout(() => fn(...a), ms);
  };
}
