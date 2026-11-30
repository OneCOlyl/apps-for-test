// Frontend Lab — Vanilla JS. Эталон: прямые DOM-операции, переиспользование узлов, никакого фреймворка.
import '@lab/core/styles.css';
import {
  AccountTable, COMPUTE_SIZES, FEED_RATES, FRAMEWORKS, FeedClient, FeedState, NAIVE_LIMIT, PerfHud, ROW_HEIGHT,
  TABLE_SIZES, TABS, VIEWPORT_HEIGHT, animateJsDot, computeWindow, debounce, fmtBytes, fmtMoney, fmtMs, fmtNum,
  generateTransfers, isDetached, runCompute,
  type ComputeMode, type ComputeTiming, type FeedFormat, type FeedStrategy, type SortDir, type StorageMode,
  type TabId, type Transfers,
} from '@lab/core';

const hud = new PerfHud('Vanilla JS').mount();
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const h = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const options = <T extends string | number>(values: readonly T[], selected: T, label: (v: T) => string = String) =>
  values.map((v) => `<option value="${v}" ${v === selected ? 'selected' : ''}>${label(v)}</option>`).join('');

const app = $('#app');
app.innerHTML = `
  <div class="lab">
    <header class="lab-header">
      <h1>Frontend Lab · Vanilla JS</h1>
      <nav class="lab-switch">
        <a class="home" href="/">← хаб</a>
        ${FRAMEWORKS.map((f) => `<a href="/${f.id}/" class="${f.id === 'vanilla' ? 'active' : ''}">${f.title}</a>`).join('')}
      </nav>
    </header>
    <nav class="lab-tabs">${TABS.map((t) => `<button class="lab-tab" data-tab="${t.id}">${t.title}</button>`).join('')}</nav>
    <section class="lab-panel" id="panel"></section>
  </div>`;

let cleanup: (() => void) | null = null;
function showTab(id: TabId) {
  cleanup?.();
  document.querySelectorAll<HTMLElement>('.lab-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  const panel = $('#panel');
  panel.innerHTML = '';
  cleanup = id === 'table' ? tableTab(panel) : id === 'feed' ? feedTab(panel) : computeTab(panel);
  location.hash = id;
}
document.querySelectorAll<HTMLElement>('.lab-tab').forEach((b) => (b.onclick = () => showTab(b.dataset.tab as TabId)));

// ───────────────────────── Таблица ─────────────────────────
function tableTab(panel: HTMLElement): () => void {
  let table: AccountTable | null = null;
  let size = 100_000;
  let storage: StorageMode = 'columnar';
  let render: 'virtual' | 'naive' = 'virtual';
  let sort: SortDir = 'none';
  let minBalance = 0;
  let useDebounce = true;

  panel.append(h(`<div>
    <div class="lab-controls">
      <label>Строк<select id="size" data-t="size">${options(TABLE_SIZES, size, fmtNum)}</select></label>
      <label>Хранение<select id="storage" data-t="storage">${options(['columnar', 'objects'], storage)}</select></label>
      <label>Рендер<select id="render" data-t="render">${options(['virtual', 'naive'], render)}</select></label>
      <button class="primary" id="gen" data-t="gen">Сгенерировать</button>
      <label>Сортировка<select id="sort" data-t="sort">${options(['none', 'asc', 'desc'], sort, (v) => ({ none: 'нет', asc: 'баланс ↑', desc: 'баланс ↓' })[v as SortDir])}</select></label>
      <label>Баланс от, ₽<input id="min" data-t="min" type="number" min="0" placeholder="0"></label>
      <label class="inline"><input id="deb" data-t="deb" type="checkbox" checked> debounce 250 мс</label>
    </div>
    <div class="lab-info" id="info" data-t="info">Нажми «Сгенерировать»</div>
    <div class="vt-head"><span>#</span><span>id</span><span>владелец</span><span class="c-bal">баланс</span></div>
    <div class="vt-viewport" id="vp" data-t="vp" style="height:${VIEWPORT_HEIGHT}px"><div class="vt-spacer" id="spacer"><div class="vt-rows" id="rows"></div></div></div>
  </div>`));

  const vp = $('#vp', panel), spacer = $('#spacer', panel), rowsEl = $('#rows', panel), info = $('#info', panel);
  const stats: Record<string, string> = {};
  const showInfo = () => (info.innerHTML = Object.entries(stats).map(([k, v]) => `<span>${k}: <b>${v}</b></span>`).join(''));

  // Пул строк: DOM-узлы создаются один раз и переиспользуются при скролле (только textContent меняется).
  const pool: HTMLElement[] = [];
  // Шаблон парсится ОДИН раз, дальше cloneNode — в разы быстрее, чем innerHTML на каждую строку
  // (так же делают Solid/Svelte/Vue-компилятор). Попробуй заменить на h(`...`) и сравни naive 10k.
  const rowTpl = h(`<div class="vt-row"><span class="c-idx"></span><span class="c-id"></span><span class="c-owner"></span><span class="c-bal"></span></div>`);
  const rowEl = () => rowTpl.cloneNode(true) as HTMLElement;
  function fill(el: HTMLElement, i: number) {
    const r = table!.row(i);
    const c = el.children;
    c[0].textContent = String(i + 1);
    c[1].textContent = String(r.id);
    c[2].textContent = r.owner;
    c[3].textContent = fmtMoney(r.balance);
  }

  function paintVirtual() {
    if (!table) return;
    const w = computeWindow(vp.scrollTop, VIEWPORT_HEIGHT, ROW_HEIGHT, table.length);
    spacer.style.height = `${w.totalHeight}px`;
    rowsEl.style.transform = `translateY(${w.offsetY}px)`;
    const n = w.end - w.start;
    while (pool.length < n) pool.push(rowsEl.appendChild(rowEl()));
    for (let k = 0; k < pool.length; k++) {
      if (k < n) {
        pool[k].style.display = '';
        fill(pool[k], w.start + k);
      } else pool[k].style.display = 'none';
    }
  }

  function paintNaive() {
    if (!table) return;
    spacer.style.height = '';
    rowsEl.style.transform = '';
    pool.length = 0;
    const n = Math.min(table.length, NAIVE_LIMIT);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const el = rowEl();
      fill(el, i);
      frag.appendChild(el);
    }
    rowsEl.replaceChildren(frag);
    rowsEl.style.position = 'static';
  }

  function paint(label: string) {
    const t0 = performance.now();
    if (render === 'virtual') {
      rowsEl.style.position = '';
      if (!pool.length) rowsEl.replaceChildren();
      paintVirtual();
    } else paintNaive();
    stats['строк в виде'] = fmtNum(table?.length ?? 0) + (render === 'naive' && (table?.length ?? 0) > NAIVE_LIMIT ? ` (naive: первые ${fmtNum(NAIVE_LIMIT)})` : '');
    hud.measureRender(label, t0).then((ms) => {
      stats['рендер'] = fmtMs(ms);
      showInfo();
    });
  }

  function applyView(label: string) {
    if (!table) return;
    stats['фильтр+сортировка'] = fmtMs(table.applyView({ sort, minBalance }));
    vp.scrollTop = 0;
    paint(label);
  }

  $('#gen', panel).onclick = () => {
    table = AccountTable.generate(size, storage);
    stats['генерация'] = fmtMs(table.generateMs);
    stats['память ~'] = fmtBytes(table.approxBytes());
    applyView(`generate ${fmtNum(size)}`);
  };
  $<HTMLSelectElement>('#size', panel).onchange = (e) => (size = +(e.target as HTMLSelectElement).value);
  $<HTMLSelectElement>('#storage', panel).onchange = (e) => (storage = (e.target as HTMLSelectElement).value as StorageMode);
  $<HTMLSelectElement>('#render', panel).onchange = (e) => {
    render = (e.target as HTMLSelectElement).value as 'virtual' | 'naive';
    vp.scrollTop = 0;
    paint(render);
  };
  $<HTMLSelectElement>('#sort', panel).onchange = (e) => {
    sort = (e.target as HTMLSelectElement).value as SortDir;
    applyView(`sort ${sort}`);
  };
  const filterNow = (v: string) => {
    minBalance = Math.max(0, Number(v) || 0) * 100;
    applyView('filter');
  };
  const filterDebounced = debounce(filterNow, 250);
  $<HTMLInputElement>('#min', panel).oninput = (e) => {
    const v = (e.target as HTMLInputElement).value;
    useDebounce ? filterDebounced(v) : filterNow(v);
  };
  $<HTMLInputElement>('#deb', panel).onchange = (e) => (useDebounce = (e.target as HTMLInputElement).checked);

  const onScroll = () => {
    if (render === 'virtual') paintVirtual();
  };
  vp.addEventListener('scroll', onScroll, { passive: true });
  return () => vp.removeEventListener('scroll', onScroll);
}

// ───────────────────────── Live feed ─────────────────────────
function feedTab(panel: HTMLElement): () => void {
  let rate = 1000;
  let format: FeedFormat = 'json';
  let strategy: FeedStrategy = 'raf';
  const state = new FeedState(50);

  panel.append(h(`<div>
    <div class="lab-controls">
      <label>Событий/с<select id="rate" data-t="rate">${options(FEED_RATES, rate, fmtNum)}</select></label>
      <label>Формат<select id="format" data-t="format">${options(['json', 'binary'], format)}</select></label>
      <label>Стратегия<select id="strategy" data-t="strategy">${options(['per-event', 'per-message', 'raf'], strategy)}</select></label>
      <button class="primary" id="toggle" data-t="toggle">Подключиться</button>
    </div>
    <div class="lab-info" id="info" data-t="info"></div>
    <div class="feed-grid">
      <div>
        <div class="feed-head"><span>id</span><span>from</span><span>to</span><span style="text-align:right">сумма</span><span style="text-align:right">возраст</span></div>
        <div id="list" data-t="list"></div>
      </div>
      <div>
        <div class="hot-row" style="color:var(--muted);font-size:12px"><span>счёт</span><span>событий</span><span style="text-align:right">нетто</span></div>
        <div id="hot" data-t="hot"></div>
      </div>
    </div>
    <p class="lab-note">Vanilla: в режиме per-event DOM обновляется на КАЖДОЕ событие — никакого батчинга за тебя никто не сделает.</p>
  </div>`));

  const list = $('#list', panel), hot = $('#hot', panel), info = $('#info', panel), btn = $('#toggle', panel);
  // 50 строк ленты и 10 строк «горячих» создаём один раз, дальше только textContent.
  const feedRows = Array.from({ length: 50 }, () => list.appendChild(h(`<div class="feed-row"><span></span><span></span><span></span><span class="amt"></span><span class="age"></span></div>`)));
  const hotRows = Array.from({ length: 10 }, () => hot.appendChild(h(`<div class="hot-row"><span></span><span></span><span class="net"></span></div>`)));

  function render() {
    const now = Date.now();
    for (let i = 0; i < 50; i++) {
      const e = state.latest[i];
      const c = feedRows[i].children;
      if (!e) { feedRows[i].style.visibility = 'hidden'; continue; }
      feedRows[i].style.visibility = '';
      c[0].textContent = String(e.id);
      c[1].textContent = String(e.from);
      c[2].textContent = String(e.to);
      c[3].textContent = fmtMoney(e.amount);
      c[4].textContent = `${now - Math.round(e.ts)} ms`;
    }
    const top = state.topHot(10);
    for (let i = 0; i < 10; i++) {
      const t = top[i];
      const c = hotRows[i].children;
      c[0].textContent = t ? `#${t.id}` : '';
      c[1].textContent = t ? fmtNum(t.count) : '';
      c[2].textContent = t ? fmtMoney(t.net) : '';
      c[2].className = 'net ' + (t && t.net >= 0 ? 'pos' : 'neg');
    }
  }

  const client = new FeedClient(
    (events) => {
      state.apply(events);
      render();
    },
    (up) => (btn.textContent = up ? 'Отключиться' : 'Подключиться'),
  );

  let prev = { received: 0, applied: 0, updates: 0, at: performance.now() };
  const timer = window.setInterval(() => {
    const now = performance.now();
    const dt = (now - prev.at) / 1000;
    const recvPs = (client.received - prev.received) / dt;
    const updPs = (state.updates - prev.updates) / dt;
    prev = { received: client.received, applied: state.applied, updates: state.updates, at: now };
    info.innerHTML = [
      ['принято/с', fmtNum(recvPs)], ['обновлений UI/с', fmtNum(updPs)], ['задержка e2e', `${state.lastLatencyMs} ms`],
      ['разбор (всего)', fmtMs(client.decodeMs)], ['сервер dropped', fmtNum(client.server?.dropped ?? 0)], ['всего', fmtNum(state.applied)],
    ].map(([k, v]) => `<span>${k}: <b>${v}</b></span>`).join('');
    hud.set('feed recv/s', recvPs);
    hud.set('UI updates/s', updPs);
  }, 1000);

  let connected = false;
  btn.onclick = () => {
    connected = !connected;
    if (connected) {
      state.reset();
      client.connect(rate, format, strategy);
    } else client.disconnect();
  };
  const reconnect = () => {
    if (connected) {
      state.reset();
      client.connect(rate, format, strategy);
    }
  };
  $<HTMLSelectElement>('#rate', panel).onchange = (e) => { rate = +(e.target as HTMLSelectElement).value; reconnect(); };
  $<HTMLSelectElement>('#format', panel).onchange = (e) => { format = (e.target as HTMLSelectElement).value as FeedFormat; reconnect(); };
  $<HTMLSelectElement>('#strategy', panel).onchange = (e) => { strategy = (e.target as HTMLSelectElement).value as FeedStrategy; reconnect(); };

  return () => {
    client.disconnect();
    clearInterval(timer);
    hud.delete('feed recv/s');
    hud.delete('UI updates/s');
  };
}

// ───────────────────────── Вычисления ─────────────────────────
function computeTab(panel: HTMLElement): () => void {
  let n = 5_000_000;
  let data: Transfers | null = null;
  let busy = false;
  const results: ComputeTiming[] = [];

  panel.append(h(`<div>
    <div class="lab-controls">
      <label>Переводов<select id="n" data-t="n">${options(COMPUTE_SIZES, n, fmtNum)}</select></label>
      <button id="gen" data-t="gen">Сгенерировать данные</button>
      <button class="primary" data-t="run" data-mode="main">Main thread</button>
      <button class="primary" data-t="run" data-mode="worker-clone">Worker (копия)</button>
      <button class="primary" data-t="run" data-mode="worker-transfer">Worker (transfer)</button>
    </div>
    <div class="lab-info" id="info" data-t="info">Сначала сгенерируй данные</div>
    <div class="anim-row">
      <div class="anim-box"><div class="spinner"></div>CSS-анимация (compositor)</div>
      <div class="anim-box"><div class="js-track"><div class="js-dot" id="dot" data-t="dot"></div></div>JS-анимация (main thread)</div>
    </div>
    <table class="results"><thead><tr><th>режим</th><th>N</th><th>всего</th><th>postMessage</th><th>вычисление</th><th>макс. фриз UI</th><th>медиана</th><th>p99</th></tr></thead><tbody id="res" data-t="res"></tbody></table>
    <p class="lab-note">Worker (transfer) передаёт буферы без копирования, но после этого данные в main thread недоступны (detached) — их надо генерировать заново.</p>
  </div>`));

  const info = $('#info', panel), res = $('#res', panel);
  const stopDot = animateJsDot($('#dot', panel));
  const buttons = [...panel.querySelectorAll<HTMLButtonElement>('button[data-mode]')];
  const sync = () => buttons.forEach((b) => (b.disabled = busy || !data || isDetached(data)));
  sync();

  $<HTMLSelectElement>('#n', panel).onchange = (e) => (n = +(e.target as HTMLSelectElement).value);
  $('#gen', panel).onclick = () => {
    const t0 = performance.now();
    data = generateTransfers(n);
    info.innerHTML = `Данные: <b>${fmtNum(n)}</b> переводов, <b>${fmtBytes(n * 16)}</b>, сгенерировано за <b>${fmtMs(performance.now() - t0)}</b>`;
    sync();
  };
  for (const b of buttons) {
    b.onclick = async () => {
      if (!data) return;
      busy = true;
      sync();
      info.innerHTML = `<span class="lab-warn">Вычисляю (${b.dataset.mode})… следи за анимациями</span>`;
      const r = await runCompute(data, b.dataset.mode as ComputeMode);
      results.unshift(r);
      busy = false;
      info.innerHTML = isDetached(data) ? '<span class="lab-warn">Буферы переданы воркеру (detached) — сгенерируй данные снова</span>' : 'Готово';
      res.innerHTML = results.map((x) => `<tr><td>${x.mode}</td><td>${fmtNum(x.n)}</td><td>${fmtMs(x.totalMs)}</td><td>${fmtMs(x.postMs)}</td><td>${fmtMs(x.computeMs)}</td><td class="${x.maxFrameGapMs > 100 ? 'neg' : 'pos'}">${fmtMs(x.maxFrameGapMs)}</td><td>${fmtMoney(x.result.median)}</td><td>${fmtMoney(x.result.p99)}</td></tr>`).join('');
      sync();
    };
  }
  return stopDot;
}

showTab((location.hash.slice(1) as TabId) || 'table');
