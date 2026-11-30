// Frontend Lab — Solid. Fine-grained реактивность: компоненты выполняются один раз,
// при изменении сигнала обновляется ровно тот текстовый узел, который от него зависит.
import { For, Index, Match, Show, Switch, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import {
  AccountTable, COMPUTE_SIZES, FEED_RATES, FRAMEWORKS, FeedClient, FeedState, NAIVE_LIMIT, PerfHud, ROW_HEIGHT,
  TABLE_SIZES, TABS, VIEWPORT_HEIGHT, animateJsDot, computeWindow, debounce, fmtBytes, fmtMoney, fmtMs, fmtNum,
  generateTransfers, isDetached, runCompute,
  type ComputeMode, type ComputeTiming, type FeedFormat, type FeedStrategy, type Row, type SortDir, type StorageMode,
  type TabId, type Transfers,
} from '@lab/core';

const hud = new PerfHud('Solid').mount();
type Info = Record<string, string>;

function InfoLine(p: { info: Info | string }) {
  return (
    <div class="lab-info" data-t="info">
      <Show when={typeof p.info !== 'string'} fallback={p.info as string}>
        <For each={Object.entries(p.info as Info)}>{([k, v]) => <span>{k}: <b>{v}</b></span>}</For>
      </Show>
    </div>
  );
}

export function App() {
  const [tab, setTab] = createSignal<TabId>((location.hash.slice(1) as TabId) || 'table');
  createEffect(() => (location.hash = tab()));
  return (
    <div class="lab">
      <header class="lab-header">
        <h1>Frontend Lab · Solid</h1>
        <nav class="lab-switch">
          <a class="home" href="/">← хаб</a>
          <For each={FRAMEWORKS}>{(f) => <a href={`/${f.id}/`} classList={{ active: f.id === 'solid' }}>{f.title}</a>}</For>
        </nav>
      </header>
      <nav class="lab-tabs">
        <For each={TABS}>{(t) => <button class="lab-tab" classList={{ active: tab() === t.id }} onClick={() => setTab(t.id)}>{t.title}</button>}</For>
      </nav>
      <section class="lab-panel">
        <Switch>
          <Match when={tab() === 'table'}><TableTab /></Match>
          <Match when={tab() === 'feed'}><FeedTab /></Match>
          <Match when={tab() === 'compute'}><ComputeTab /></Match>
        </Switch>
      </section>
    </div>
  );
}

// ───────────────────────── Таблица ─────────────────────────
function TableTab() {
  const [size, setSize] = createSignal(100_000);
  const [storage, setStorage] = createSignal<StorageMode>('columnar');
  const [render, setRender] = createSignal<'virtual' | 'naive'>('virtual');
  const [sort, setSort] = createSignal<SortDir>('none');
  const [useDebounce, setUseDebounce] = createSignal(true);
  const [scrollTop, setScrollTop] = createSignal(0);
  // equals:false — таблица мутирует «вид» на месте, сигнал должен срабатывать и с тем же объектом.
  const [table, setTable] = createSignal<AccountTable | null>(null, { equals: false });
  const [stats, setStats] = createSignal<Info>({});
  let minBalance = 0;
  let vp!: HTMLDivElement;

  const info = createMemo<Info | string>(() => {
    const t = table();
    if (!t) return 'Нажми «Сгенерировать»';
    return {
      ...stats(),
      'строк в виде': fmtNum(t.length) + (render() === 'naive' && t.length > NAIVE_LIMIT ? ` (naive: первые ${fmtNum(NAIVE_LIMIT)})` : ''),
    };
  });

  const view = createMemo(() => {
    const t = table();
    const list: { i: number; row: Row }[] = [];
    if (!t) return { list, offsetY: 0, height: undefined as number | undefined };
    if (render() === 'virtual') {
      const w = computeWindow(scrollTop(), VIEWPORT_HEIGHT, ROW_HEIGHT, t.length);
      for (let i = w.start; i < w.end; i++) list.push({ i, row: t.row(i) });
      return { list, offsetY: w.offsetY, height: w.totalHeight };
    }
    const n = Math.min(t.length, NAIVE_LIMIT);
    for (let i = 0; i < n; i++) list.push({ i, row: t.row(i) });
    return { list, offsetY: 0, height: undefined };
  });

  // ВАЖНО: t0 берём ДО set-ов. Solid обновляет DOM синхронно внутри set(),
  // поэтому замер, начатый после set(), пропустил бы весь рендер (была такая ошибка — naive 10k «за 66 мс»).
  const measure = (label: string, t0: number) => {
    hud.measureRender(label, t0).then((ms) => setStats((s) => ({ ...s, рендер: fmtMs(ms) })));
  };
  const applyView = (label: string, t0 = performance.now()) => {
    const t = table();
    if (!t) return;
    const ms = t.applyView({ sort: sort(), minBalance });
    vp.scrollTop = 0;
    batch(() => {
      setScrollTop(0);
      setStats((s) => ({ ...s, 'фильтр+сортировка': fmtMs(ms) }));
      setTable(t);
    });
    measure(label, t0);
  };
  const generate = () => {
    const t0 = performance.now();
    const t = AccountTable.generate(size(), storage());
    batch(() => {
      setStats({ генерация: fmtMs(t.generateMs), 'память ~': fmtBytes(t.approxBytes()) });
      setTable(t);
    });
    applyView(`generate ${fmtNum(size())}`, t0);
  };
  const filterDebounced = debounce(() => applyView('filter'), 250);
  const onMin = (v: string) => {
    minBalance = Math.max(0, Number(v) || 0) * 100;
    useDebounce() ? filterDebounced() : applyView('filter');
  };

  return (
    <div>
      <div class="lab-controls">
        <label>Строк<select data-t="size" onChange={(e) => setSize(+e.currentTarget.value)}>
          <For each={TABLE_SIZES}>{(s) => <option value={s} selected={s === size()}>{fmtNum(s)}</option>}</For></select></label>
        <label>Хранение<select data-t="storage" onChange={(e) => setStorage(e.currentTarget.value as StorageMode)}>
          <option value="columnar">columnar</option><option value="objects">objects</option></select></label>
        <label>Рендер<select data-t="render" onChange={(e) => { const t0 = performance.now(); setRender(e.currentTarget.value as 'virtual' | 'naive'); vp.scrollTop = 0; setScrollTop(0); measure(render(), t0); }}>
          <option value="virtual">virtual</option><option value="naive">naive</option></select></label>
        <button class="primary" data-t="gen" onClick={generate}>Сгенерировать</button>
        <label>Сортировка<select data-t="sort" onChange={(e) => { setSort(e.currentTarget.value as SortDir); applyView(`sort ${sort()}`); }}>
          <option value="none">нет</option><option value="asc">баланс ↑</option><option value="desc">баланс ↓</option></select></label>
        <label>Баланс от, ₽<input data-t="min" type="number" min="0" placeholder="0" onInput={(e) => onMin(e.currentTarget.value)} /></label>
        <label class="inline"><input data-t="deb" type="checkbox" checked={useDebounce()} onChange={(e) => setUseDebounce(e.currentTarget.checked)} /> debounce 250 мс</label>
      </div>
      <InfoLine info={info()} />
      <div class="vt-head"><span>#</span><span>id</span><span>владелец</span><span class="c-bal">баланс</span></div>
      <div ref={vp} class="vt-viewport" style={{ height: `${VIEWPORT_HEIGHT}px` }}
        onScroll={(e) => render() === 'virtual' && setScrollTop(e.currentTarget.scrollTop)}>
        <div class="vt-spacer" style={{ height: view().height !== undefined ? `${view().height}px` : undefined }}>
          <div class="vt-rows" style={render() === 'virtual' ? { transform: `translateY(${view().offsetY}px)` } : { position: 'static' }}>
            {/* <Index>: DOM-узел привязан к позиции, при скролле меняется только текст (как пул в Vanilla).
                <For> ключует по ссылке — новые объекты строк пересоздавали бы весь DOM на каждом скролле. */}
            <Index each={view().list}>
              {(r) => (
                <div class="vt-row">
                  <span class="c-idx">{r().i + 1}</span><span class="c-id">{r().row.id}</span>
                  <span class="c-owner">{r().row.owner}</span><span class="c-bal">{fmtMoney(r().row.balance)}</span>
                </div>
              )}
            </Index>
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Live feed ─────────────────────────
function FeedTab() {
  const [rate, setRate] = createSignal(1000);
  const [format, setFormat] = createSignal<FeedFormat>('json');
  const [strategy, setStrategy] = createSignal<FeedStrategy>('raf');
  const [connected, setConnected] = createSignal(false);
  const [info, setInfo] = createSignal<Info>({});
  const state = new FeedState(50);
  const [latest, setLatest] = createSignal(state.latest);
  const [top, setTop] = createSignal(state.topHot(10));
  const [now, setNow] = createSignal(Date.now());
  let want = false;

  const client = new FeedClient(
    (events) => {
      state.apply(events);
      // Solid НЕ батчит автоматически: каждый set синхронно обновляет DOM.
      // per-event = тысячи синхронных обновлений на одно WS-сообщение (как в Vanilla).
      // Оберни в batch(() => ...) — получишь одно обновление, но порядок per-event это не спасёт.
      setLatest(state.latest);
      setTop(state.topHot(10));
      setNow(Date.now());
    },
    setConnected,
  );

  let prev = { received: 0, updates: 0, at: performance.now() };
  const timer = setInterval(() => {
    const t = performance.now();
    const dt = (t - prev.at) / 1000;
    const recvPs = (client.received - prev.received) / dt;
    const updPs = (state.updates - prev.updates) / dt;
    prev = { received: client.received, updates: state.updates, at: t };
    setInfo({
      'принято/с': fmtNum(recvPs), 'обновлений UI/с': fmtNum(updPs), 'задержка e2e': `${state.lastLatencyMs} ms`,
      'разбор (всего)': fmtMs(client.decodeMs), 'сервер dropped': fmtNum(client.server?.dropped ?? 0), всего: fmtNum(state.applied),
    });
    hud.set('feed recv/s', recvPs);
    hud.set('UI updates/s', updPs);
  }, 1000);
  onCleanup(() => {
    clearInterval(timer);
    client.disconnect();
    hud.delete('feed recv/s');
    hud.delete('UI updates/s');
  });

  const connect = () => {
    state.reset();
    client.connect(rate(), format(), strategy());
  };
  const reconnect = () => want && connect();

  return (
    <div>
      <div class="lab-controls">
        <label>Событий/с<select data-t="rate" onChange={(e) => { setRate(+e.currentTarget.value); reconnect(); }}>
          <For each={FEED_RATES}>{(r) => <option value={r} selected={r === rate()}>{fmtNum(r)}</option>}</For></select></label>
        <label>Формат<select data-t="format" onChange={(e) => { setFormat(e.currentTarget.value as FeedFormat); reconnect(); }}>
          <option value="json">json</option><option value="binary">binary</option></select></label>
        <label>Стратегия<select data-t="strategy" onChange={(e) => { setStrategy(e.currentTarget.value as FeedStrategy); reconnect(); }}>
          <option value="per-event">per-event</option><option value="per-message">per-message</option><option value="raf" selected>raf</option></select></label>
        <button class="primary" data-t="toggle" onClick={() => { want ? client.disconnect() : connect(); want = !want; }}>
          {connected() ? 'Отключиться' : 'Подключиться'}
        </button>
      </div>
      <InfoLine info={info()} />
      <div class="feed-grid">
        <div>
          <div class="feed-head"><span>id</span><span>from</span><span>to</span><span style={{ 'text-align': 'right' }}>сумма</span><span style={{ 'text-align': 'right' }}>возраст</span></div>
          <div data-t="list">
            <For each={latest()}>
              {(e) => (
                <div class="feed-row">
                  <span>{e.id}</span><span>{e.from}</span><span>{e.to}</span>
                  <span class="amt">{fmtMoney(e.amount)}</span><span class="age">{now() - Math.round(e.ts)} ms</span>
                </div>
              )}
            </For>
          </div>
        </div>
        <div>
          <div class="hot-row" style={{ color: 'var(--muted)', 'font-size': '12px' }}><span>счёт</span><span>событий</span><span style={{ 'text-align': 'right' }}>нетто</span></div>
          <div data-t="hot">
            <Index each={top()}>
              {(t) => (
                <div class="hot-row">
                  <span>#{t().id}</span><span>{fmtNum(t().count)}</span>
                  <span class={`net ${t().net >= 0 ? 'pos' : 'neg'}`}>{fmtMoney(t().net)}</span>
                </div>
              )}
            </Index>
          </div>
        </div>
      </div>
      <p class="lab-note">Solid: обновления синхронные и точечные. В per-event каждый set сразу трогает DOM — батчинга нет, пока не вызовешь batch().</p>
    </div>
  );
}

// ───────────────────────── Вычисления ─────────────────────────
function ComputeTab() {
  const [n, setN] = createSignal(5_000_000);
  const [data, setData] = createSignal<Transfers | null>(null, { equals: false });
  const [busy, setBusy] = createSignal(false);
  const [info, setInfo] = createSignal<Info | string>('Сначала сгенерируй данные');
  const [results, setResults] = createSignal<ComputeTiming[]>([]);
  let dot!: HTMLDivElement;
  onMount(() => onCleanup(animateJsDot(dot)));
  const disabled = () => busy() || !data() || isDetached(data()!);
  const modes: { id: ComputeMode; title: string }[] = [
    { id: 'main', title: 'Main thread' }, { id: 'worker-clone', title: 'Worker (копия)' }, { id: 'worker-transfer', title: 'Worker (transfer)' },
  ];

  const generate = () => {
    const t0 = performance.now();
    setData(generateTransfers(n()));
    setInfo({ данные: `${fmtNum(n())} переводов`, размер: fmtBytes(n() * 16), сгенерировано: fmtMs(performance.now() - t0) });
  };
  const run = async (mode: ComputeMode) => {
    const d = data();
    if (!d) return;
    setBusy(true);
    setInfo(`Вычисляю (${mode})… следи за анимациями`);
    const r = await runCompute(d, mode);
    batch(() => {
      setResults((prev) => [r, ...prev]);
      setBusy(false);
      setData(d); // буферы могли стать detached — пересчитать disabled
      setInfo(isDetached(d) ? 'Буферы переданы воркеру (detached) — сгенерируй данные снова' : 'Готово');
    });
  };

  return (
    <div>
      <div class="lab-controls">
        <label>Переводов<select data-t="n" onChange={(e) => setN(+e.currentTarget.value)}>
          <For each={COMPUTE_SIZES}>{(s) => <option value={s} selected={s === n()}>{fmtNum(s)}</option>}</For></select></label>
        <button data-t="gen" onClick={generate}>Сгенерировать данные</button>
        <For each={modes}>
          {(m) => <button class="primary" data-t="run" data-mode={m.id} disabled={disabled()} onClick={() => run(m.id)}>{m.title}</button>}
        </For>
      </div>
      <InfoLine info={info()} />
      <div class="anim-row">
        <div class="anim-box"><div class="spinner" />CSS-анимация (compositor)</div>
        <div class="anim-box"><div class="js-track"><div ref={dot} class="js-dot" /></div>JS-анимация (main thread)</div>
      </div>
      <table class="results">
        <thead><tr><th>режим</th><th>N</th><th>всего</th><th>postMessage</th><th>вычисление</th><th>макс. фриз UI</th><th>медиана</th><th>p99</th></tr></thead>
        <tbody data-t="res">
          <For each={results()}>
            {(x) => (
              <tr>
                <td>{x.mode}</td><td>{fmtNum(x.n)}</td><td>{fmtMs(x.totalMs)}</td><td>{fmtMs(x.postMs)}</td><td>{fmtMs(x.computeMs)}</td>
                <td class={x.maxFrameGapMs > 100 ? 'neg' : 'pos'}>{fmtMs(x.maxFrameGapMs)}</td>
                <td>{fmtMoney(x.result.median)}</td><td>{fmtMoney(x.result.p99)}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <p class="lab-note">Worker (transfer) передаёт буферы без копирования, но после этого данные в main thread недоступны (detached).</p>
    </div>
  );
}
