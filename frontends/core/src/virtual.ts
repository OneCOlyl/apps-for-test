// Виртуальный скролл: рендерим только видимые строки + небольшой запас (overscan).
//
// Подвох на 1M строк: 1 000 000 × 28px = 28 000 000px. Браузеры ограничивают высоту элемента
// (Firefox ≈ 17.9M px, Chrome ≈ 33.5M px) — дальше скролл просто «кончается».
// Решение: ограничиваем реальную высоту MAX_SCROLL_PX и масштабируем позицию скролла.

export const MAX_SCROLL_PX = 10_000_000;

export interface VirtualWindow {
  start: number; // первая рендеримая строка (включительно)
  end: number; // последняя (не включительно)
  offsetY: number; // где поставить первую строку внутри контейнера, px
  totalHeight: number; // высота «распорки» внутри скролл-контейнера, px
}

export function computeWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  total: number,
  overscan = 6,
): VirtualWindow {
  const realHeight = total * rowHeight;
  const totalHeight = Math.min(realHeight, MAX_SCROLL_PX);
  const realScrollable = Math.max(0, realHeight - viewportHeight);
  const cappedScrollable = Math.max(0, totalHeight - viewportHeight);
  // Позиция в «настоящих» пикселях: при обрезанной высоте 1px скролла = несколько px контента.
  const ratio = cappedScrollable > 0 ? realScrollable / cappedScrollable : 1;
  const virtualTop = Math.min(scrollTop, cappedScrollable) * ratio;

  const first = Math.floor(virtualTop / rowHeight);
  const start = Math.max(0, first - overscan);
  const visible = Math.ceil(viewportHeight / rowHeight);
  const end = Math.min(total, first + visible + overscan);
  // Сдвиг так, чтобы строка `first` оказалась ровно на своём месте во вьюпорте.
  const offsetY = scrollTop - (virtualTop - start * rowHeight);
  return { start, end, offsetY, totalHeight };
}
