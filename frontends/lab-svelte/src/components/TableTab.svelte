<script lang="ts">
  import { tick } from 'svelte';
  import {
    AccountTable, NAIVE_LIMIT, ROW_HEIGHT, TABLE_SIZES, VIEWPORT_HEIGHT, computeWindow, debounce, fmtBytes, fmtMoney,
    fmtMs, fmtNum, type Row, type SortDir, type StorageMode,
  } from '@lab/core';
  import { hud } from '../hud';
  import InfoLine from './InfoLine.svelte';

  let size = $state(100_000);
  let storage = $state<StorageMode>('columnar');
  let render = $state<'virtual' | 'naive'>('virtual');
  let sort = $state<SortDir>('none');
  let minBalance = 0;
  let useDebounce = $state(true);
  let scrollTop = $state(0);
  // $state.raw: без глубокого Proxy. Обычный $state обернул бы таблицу (и 1M объектов) в прокси.
  let table = $state.raw<AccountTable | null>(null);
  let version = $state(0); // таблица мутирует «вид» на месте → явный сигнал
  let stats = $state<Record<string, string>>({});
  let vp: HTMLDivElement;

  const info = $derived(
    table
      ? {
          ...stats,
          'строк в виде':
            fmtNum(table.length) + (render === 'naive' && table.length > NAIVE_LIMIT ? ` (naive: первые ${fmtNum(NAIVE_LIMIT)})` : ''),
        }
      : 'Нажми «Сгенерировать»',
  );

  const view = $derived.by(() => {
    void version;
    const t = table;
    const list: { i: number; row: Row }[] = [];
    if (!t) return { list, offsetY: 0, height: undefined as number | undefined };
    if (render === 'virtual') {
      const w = computeWindow(scrollTop, VIEWPORT_HEIGHT, ROW_HEIGHT, t.length);
      for (let i = w.start; i < w.end; i++) list.push({ i, row: t.row(i) });
      return { list, offsetY: w.offsetY, height: w.totalHeight };
    }
    const n = Math.min(t.length, NAIVE_LIMIT);
    for (let i = 0; i < n; i++) list.push({ i, row: t.row(i) });
    return { list, offsetY: 0, height: undefined };
  });

  function measure(label: string) {
    const t0 = performance.now();
    tick().then(() => hud.measureRender(label, t0).then((ms) => (stats = { ...stats, рендер: fmtMs(ms) })));
  }

  function applyView(label: string) {
    if (!table) return;
    const ms = table.applyView({ sort, minBalance });
    vp.scrollTop = 0;
    scrollTop = 0;
    stats = { ...stats, 'фильтр+сортировка': fmtMs(ms) };
    version++;
    measure(label);
  }

  function generate() {
    table = AccountTable.generate(size, storage);
    stats = { генерация: fmtMs(table.generateMs), 'память ~': fmtBytes(table.approxBytes()) };
    applyView(`generate ${fmtNum(size)}`);
  }

  const filterDebounced = debounce(() => applyView('filter'), 250);
  function onMin(e: Event) {
    minBalance = Math.max(0, Number((e.target as HTMLInputElement).value) || 0) * 100;
    useDebounce ? filterDebounced() : applyView('filter');
  }
  function onRender() {
    vp.scrollTop = 0;
    scrollTop = 0;
    measure(render);
  }
</script>

<div>
  <div class="lab-controls">
    <label>Строк<select bind:value={size} data-t="size">{#each TABLE_SIZES as s (s)}<option value={s}>{fmtNum(s)}</option>{/each}</select></label>
    <label>Хранение<select bind:value={storage} data-t="storage"><option value="columnar">columnar</option><option value="objects">objects</option></select></label>
    <label>Рендер<select bind:value={render} data-t="render" onchange={onRender}><option value="virtual">virtual</option><option value="naive">naive</option></select></label>
    <button class="primary" data-t="gen" onclick={generate}>Сгенерировать</button>
    <label>Сортировка
      <select bind:value={sort} data-t="sort" onchange={() => applyView(`sort ${sort}`)}>
        <option value="none">нет</option><option value="asc">баланс ↑</option><option value="desc">баланс ↓</option>
      </select>
    </label>
    <label>Баланс от, ₽<input data-t="min" type="number" min="0" placeholder="0" oninput={onMin} /></label>
    <label class="inline"><input bind:checked={useDebounce} data-t="deb" type="checkbox" /> debounce 250 мс</label>
  </div>
  <InfoLine {info} />
  <div class="vt-head"><span>#</span><span>id</span><span>владелец</span><span class="c-bal">баланс</span></div>
  <div bind:this={vp} class="vt-viewport" style:height="{VIEWPORT_HEIGHT}px"
    onscroll={(e) => render === 'virtual' && (scrollTop = e.currentTarget.scrollTop)}>
    <div class="vt-spacer" style:height={view.height !== undefined ? `${view.height}px` : undefined}>
      <div class="vt-rows" style={render === 'virtual' ? `transform: translateY(${view.offsetY}px)` : 'position: static'}>
        {#each view.list as r (r.i)}
          <div class="vt-row">
            <span class="c-idx">{r.i + 1}</span><span class="c-id">{r.row.id}</span>
            <span class="c-owner">{r.row.owner}</span><span class="c-bal">{fmtMoney(r.row.balance)}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>
</div>
