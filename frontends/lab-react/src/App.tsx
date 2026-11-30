// Frontend Lab — React 19. Идиоматичный React: useState/useRef/memo, без сторонних виртуализаторов.
import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  AccountTable, COMPUTE_SIZES, FEED_RATES, FRAMEWORKS, FeedClient, FeedState, NAIVE_LIMIT, PerfHud, ROW_HEIGHT,
  TABLE_SIZES, TABS, VIEWPORT_HEIGHT, animateJsDot, computeWindow, debounce, fmtBytes, fmtMoney, fmtMs, fmtNum,
  generateTransfers, isDetached, runCompute,
  type ComputeMode, type ComputeTiming, type FeedFormat, type FeedStrategy, type Row, type SortDir, type StorageMode,
  type TabId, type Transfers,
} from '@lab/core';

export const hud = new PerfHud('React').mount();

type Info = Record<string, string>;
const InfoLine = ({ info }: { info: Info | string }) => (
  <div className="lab-info" data-t="info">
    {typeof info === 'string'
      ? info
      : Object.entries(info).map(([k, v]) => (
          <span key={k}>
            {k}: <b>{v}</b>
          </span>
        ))}
  </div>
);

function Select<T extends string | number>(p: {
  t: string; label: string; value: T; values: readonly T[]; onChange: (v: T) => void; fmt?: (v: T) => string;
}) {
  return (
    <label>
      {p.label}
      <select data-t={p.t} value={p.value} onChange={(e) => p.onChange((typeof p.value === 'number' ? +e.target.value : e.target.value) as T)}>
        {p.values.map((v) => <option key={v} value={v}>{p.fmt ? p.fmt(v) : String(v)}</option>)}
      </select>
    </label>
  );
}

export function App() {
  const [tab, setTab] = useState<TabId>((location.hash.slice(1) as TabId) || 'table');
  useEffect(() => void (location.hash = tab), [tab]);
  return (
    <div className="lab">
      <header className="lab-header">
        <h1>Frontend Lab · React</h1>
        <nav className="lab-switch">
          <a className="home" href="/">← хаб</a>
          {FRAMEWORKS.map((f) => <a key={f.id} href={`/${f.id}/`} className={f.id === 'react' ? 'active' : ''}>{f.title}</a>)}
        </nav>
      </header>
      <nav className="lab-tabs">
        {TABS.map((t) => <button key={t.id} className={`lab-tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.title}</button>)}
      </nav>
      <section className="lab-panel">
        {tab === 'table' ? <TableTab /> : tab === 'feed' ? <FeedTab /> : <ComputeTab />}
      </section>
    </div>
  );
}

// ───────────────────────── Таблица ─────────────────────────
// memo: строка перерисуется, только если поменялись её props (row-объект или индекс).
const TableRow = memo(function TableRow({ i, row }: { i: number; row: Row }) {
  return (
    <div className="vt-row">
      <span className="c-idx">{i + 1}</span>
      <span className="c-id">{row.id}</span>
      <span className="c-owner">{row.owner}</span>
      <span className="c-bal">{fmtMoney(row.balance)}</span>
    </div>
  );
});

function TableTab() {
  const [size, setSize] = useState(100_000);
  const [storage, setStorage] = useState<StorageMode>('columnar');
  const [render, setRender] = useState<'virtual' | 'naive'>('virtual');
  const [sort, setSort] = useState<SortDir>('none');
  const [minBalance, setMinBalance] = useState(0);
  const [useDebounce, setUseDebounce] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [version, setVersion] = useState(0); // таблица мутабельная и живёт в ref → «пинаем» React версией
  const [info, setInfo] = useState<Info | string>('Нажми «Сгенерировать»');
  const tableRef = useRef<AccountTable | null>(null);
  const vpRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ label: string; t0: number } | null>(null);

  const touch = (label: string, extra: Info = {}) => {
    pending.current = { label, t0: performance.now() };
    setInfo((prev) => ({ ...(typeof prev === 'string' ? {} : prev), ...extra }));
    setVersion((v) => v + 1);
  };

  // После коммита — меряем время до отрисовки кадра.
  useEffect(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    hud.measureRender(p.label, p.t0).then((ms) => setInfo((prev) => ({ ...(prev as Info), рендер: fmtMs(ms) })));
  });

  const applyView = (label: string, s = sort, min = minBalance) => {
    const t = tableRef.current;
    if (!t) return;
    const ms = t.applyView({ sort: s, minBalance: min });
    if (vpRef.current) vpRef.current.scrollTop = 0;
    setScrollTop(0);
    touch(label, { 'фильтр+сортировка': fmtMs(ms) });
  };

  const generate = () => {
    const t = AccountTable.generate(size, storage);
    tableRef.current = t;
    pending.current = null;
    setInfo({ генерация: fmtMs(t.generateMs), 'память ~': fmtBytes(t.approxBytes()) });
    applyView(`generate ${fmtNum(size)}`);
  };

  const filterDebounced = useMemo(() => debounce((min: number, s: SortDir) => applyView('filter', s, min), 250), []);
  const onMin = (v: string) => {
    const min = Math.max(0, Number(v) || 0) * 100;
    setMinBalance(min);
    useDebounce ? filterDebounced(min, sort) : applyView('filter', sort, min);
  };

  const table = tableRef.current;
  const total = table?.length ?? 0;
  let rows: ReactElement[] = [];
  let spacerH: number | undefined;
  let offsetY = 0;
  if (table) {
    if (render === 'virtual') {
      const w = computeWindow(scrollTop, VIEWPORT_HEIGHT, ROW_HEIGHT, total);
      spacerH = w.totalHeight;
      offsetY = w.offsetY;
      for (let i = w.start; i < w.end; i++) rows.push(<TableRow key={i} i={i} row={table.row(i)} />);
    } else {
      const n = Math.min(total, NAIVE_LIMIT);
      rows = new Array(n);
      for (let i = 0; i < n; i++) rows[i] = <TableRow key={i} i={i} row={table.row(i)} />;
    }
  }
  void version;

  return (
    <div>
      <div className="lab-controls">
        <Select t="size" label="Строк" value={size} values={TABLE_SIZES} onChange={setSize} fmt={fmtNum} />
        <Select t="storage" label="Хранение" value={storage} values={['columnar', 'objects'] as const} onChange={setStorage} />
        <Select t="render" label="Рендер" value={render} values={['virtual', 'naive'] as const}
          onChange={(v) => { setRender(v); if (vpRef.current) vpRef.current.scrollTop = 0; setScrollTop(0); touch(v); }} />
        <button className="primary" data-t="gen" onClick={generate}>Сгенерировать</button>
        <Select t="sort" label="Сортировка" value={sort} values={['none', 'asc', 'desc'] as const}
          fmt={(v) => ({ none: 'нет', asc: 'баланс ↑', desc: 'баланс ↓' })[v]}
          onChange={(v) => { setSort(v); applyView(`sort ${v}`, v); }} />
        <label>Баланс от, ₽<input data-t="min" type="number" min="0" placeholder="0" onInput={(e) => onMin(e.currentTarget.value)} /></label>
        <label className="inline"><input data-t="deb" type="checkbox" checked={useDebounce} onChange={(e) => setUseDebounce(e.target.checked)} /> debounce 250 мс</label>
      </div>
      <InfoLine info={typeof info === 'string' ? info : {
        ...info,
        'строк в виде': fmtNum(total) + (render === 'naive' && total > NAIVE_LIMIT ? ` (naive: первые ${fmtNum(NAIVE_LIMIT)})` : ''),
      }} />
      <div className="vt-head"><span>#</span><span>id</span><span>владелец</span><span className="c-bal">баланс</span></div>
      <div className="vt-viewport" ref={vpRef} style={{ height: VIEWPORT_HEIGHT }}
        onScroll={(e) => render === 'virtual' && setScrollTop(e.currentTarget.scrollTop)}>
        <div className="vt-spacer" style={{ height: spacerH }}>
          <div className="vt-rows" style={render === 'virtual' ? { transform: `translateY(${offsetY}px)` } : { position: 'static' }}>
            {rows}
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Live feed ─────────────────────────
function FeedTab() {
  const [rate, setRate] = useState(1000);
  const [format, setFormat] = useState<FeedFormat>('json');
  const [strategy, setStrategy] = useState<FeedStrategy>('raf');
  const [connected, setConnected] = useState(false);
  const [, setVersion] = useState(0);
  const [info, setInfo] = useState<Info>({});
  const state = useRef(new FeedState(50)).current;
  const clientRef = useRef<FeedClient | null>(null);

  if (!clientRef.current) {
    clientRef.current = new FeedClient(
      (events) => {
        state.apply(events);
        // per-event: setState вызывается тысячи раз за одно WS-сообщение,
        // но React 18+ батчит их автоматически → один рендер на задачу (сообщение).
        setVersion((v) => v + 1);
      },
      (up) => setConnected(up),
    );
  }
  const client = clientRef.current;

  useEffect(() => {
    let prev = { received: 0, updates: 0, at: performance.now() };
    const timer = setInterval(() => {
      const now = performance.now();
      const dt = (now - prev.at) / 1000;
      const recvPs = (client.received - prev.received) / dt;
      const updPs = (state.updates - prev.updates) / dt;
      prev = { received: client.received, updates: state.updates, at: now };
      setInfo({
        'принято/с': fmtNum(recvPs), 'обновлений UI/с': fmtNum(updPs), 'задержка e2e': `${state.lastLatencyMs} ms`,
        'разбор (всего)': fmtMs(client.decodeMs), 'сервер dropped': fmtNum(client.server?.dropped ?? 0), всего: fmtNum(state.applied),
      });
      hud.set('feed recv/s', recvPs);
      hud.set('UI updates/s', updPs);
    }, 1000);
    return () => {
      clearInterval(timer);
      client.disconnect();
      hud.delete('feed recv/s');
      hud.delete('UI updates/s');
    };
  }, []);

  const [want, setWant] = useState(false);
  const connect = (r = rate, f = format, s = strategy) => {
    state.reset();
    client.connect(r, f, s);
  };
  const toggle = () => {
    if (want) client.disconnect();
    else connect();
    setWant(!want);
  };

  const now = Date.now();
  const top = state.topHot(10);
  return (
    <div>
      <div className="lab-controls">
        <Select t="rate" label="Событий/с" value={rate} values={FEED_RATES} fmt={fmtNum} onChange={(v) => { setRate(v); want && connect(v); }} />
        <Select t="format" label="Формат" value={format} values={['json', 'binary'] as const} onChange={(v) => { setFormat(v); want && connect(rate, v); }} />
        <Select t="strategy" label="Стратегия" value={strategy} values={['per-event', 'per-message', 'raf'] as const}
          onChange={(v) => { setStrategy(v); want && connect(rate, format, v); }} />
        <button className="primary" data-t="toggle" onClick={toggle}>{connected ? 'Отключиться' : 'Подключиться'}</button>
      </div>
      <InfoLine info={info} />
      <div className="feed-grid">
        <div>
          <div className="feed-head"><span>id</span><span>from</span><span>to</span><span style={{ textAlign: 'right' }}>сумма</span><span style={{ textAlign: 'right' }}>возраст</span></div>
          <div data-t="list">
            {state.latest.map((e) => (
              <div className="feed-row" key={e.id}>
                <span>{e.id}</span><span>{e.from}</span><span>{e.to}</span>
                <span className="amt">{fmtMoney(e.amount)}</span><span className="age">{now - Math.round(e.ts)} ms</span>
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="hot-row" style={{ color: 'var(--muted)', fontSize: 12 }}><span>счёт</span><span>событий</span><span style={{ textAlign: 'right' }}>нетто</span></div>
          <div data-t="hot">
            {top.map((t) => (
              <div className="hot-row" key={t.id}>
                <span>#{t.id}</span><span>{fmtNum(t.count)}</span>
                <span className={`net ${t.net >= 0 ? 'pos' : 'neg'}`}>{fmtMoney(t.net)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <p className="lab-note">React: в режиме per-event тысячи setState за одно WS-сообщение сливаются в один рендер (automatic batching). Сравни с Vanilla и Solid.</p>
    </div>
  );
}

// ───────────────────────── Вычисления ─────────────────────────
function ComputeTab() {
  const [n, setN] = useState(5_000_000);
  const [data, setData] = useState<Transfers | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<Info | string>('Сначала сгенерируй данные');
  const [results, setResults] = useState<ComputeTiming[]>([]);
  const dotRef = useRef<HTMLDivElement>(null);
  useEffect(() => animateJsDot(dotRef.current!), []);

  const generate = () => {
    const t0 = performance.now();
    setData(generateTransfers(n));
    setInfo({ данные: `${fmtNum(n)} переводов`, размер: fmtBytes(n * 16), сгенерировано: fmtMs(performance.now() - t0) });
  };
  const run = async (mode: ComputeMode) => {
    if (!data) return;
    setBusy(true);
    setInfo(`Вычисляю (${mode})… следи за анимациями`);
    const r = await runCompute(data, mode);
    setResults((prev) => [r, ...prev]);
    setBusy(false);
    setInfo(isDetached(data) ? 'Буферы переданы воркеру (detached) — сгенерируй данные снова' : 'Готово');
  };
  const disabled = busy || !data || isDetached(data);

  return (
    <div>
      <div className="lab-controls">
        <Select t="n" label="Переводов" value={n} values={COMPUTE_SIZES} fmt={fmtNum} onChange={setN} />
        <button data-t="gen" onClick={generate}>Сгенерировать данные</button>
        {(['main', 'worker-clone', 'worker-transfer'] as const).map((m) => (
          <button key={m} className="primary" data-t="run" data-mode={m} disabled={disabled} onClick={() => run(m)}>
            {{ main: 'Main thread', 'worker-clone': 'Worker (копия)', 'worker-transfer': 'Worker (transfer)' }[m]}
          </button>
        ))}
      </div>
      <InfoLine info={info} />
      <div className="anim-row">
        <div className="anim-box"><div className="spinner" />CSS-анимация (compositor)</div>
        <div className="anim-box"><div className="js-track"><div className="js-dot" ref={dotRef} /></div>JS-анимация (main thread)</div>
      </div>
      <table className="results">
        <thead><tr><th>режим</th><th>N</th><th>всего</th><th>postMessage</th><th>вычисление</th><th>макс. фриз UI</th><th>медиана</th><th>p99</th></tr></thead>
        <tbody data-t="res">
          {results.map((x, i) => (
            <tr key={results.length - i}>
              <td>{x.mode}</td><td>{fmtNum(x.n)}</td><td>{fmtMs(x.totalMs)}</td><td>{fmtMs(x.postMs)}</td><td>{fmtMs(x.computeMs)}</td>
              <td className={x.maxFrameGapMs > 100 ? 'neg' : 'pos'}>{fmtMs(x.maxFrameGapMs)}</td>
              <td>{fmtMoney(x.result.median)}</td><td>{fmtMoney(x.result.p99)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="lab-note">Worker (transfer) передаёт буферы без копирования, но после этого данные в main thread недоступны (detached).</p>
    </div>
  );
}
