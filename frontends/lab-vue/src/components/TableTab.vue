<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, triggerRef, markRaw } from 'vue';
import {
  AccountTable, NAIVE_LIMIT, ROW_HEIGHT, TABLE_SIZES, VIEWPORT_HEIGHT, computeWindow, debounce, fmtBytes, fmtMoney,
  fmtMs, fmtNum, type SortDir, type StorageMode,
} from '@lab/core';
import { hud } from '../hud';
import InfoLine from './InfoLine.vue';

const size = ref(100_000);
const storage = ref<StorageMode>('columnar');
const render = ref<'virtual' | 'naive'>('virtual');
const sort = ref<SortDir>('none');
const minBalance = ref(0);
const useDebounce = ref(true);
const scrollTop = ref(0);
// shallowRef + markRaw: Vue НЕ оборачивает 1M строк в Proxy. С обычным ref() генерация
// и каждое чтение строки шли бы через реактивные прокси — в разы медленнее и прожорливее.
const table = shallowRef<AccountTable | null>(null);
const stats = ref<Record<string, string>>({});
const vp = ref<HTMLDivElement>();

const info = computed(() =>
  table.value
    ? {
        ...stats.value,
        'строк в виде':
          fmtNum(table.value.length) +
          (render.value === 'naive' && table.value.length > NAIVE_LIMIT ? ` (naive: первые ${fmtNum(NAIVE_LIMIT)})` : ''),
      }
    : 'Нажми «Сгенерировать»',
);

const rows = computed(() => {
  const t = table.value;
  if (!t) return { list: [], offsetY: 0, height: undefined as number | undefined };
  if (render.value === 'virtual') {
    const w = computeWindow(scrollTop.value, VIEWPORT_HEIGHT, ROW_HEIGHT, t.length);
    const list = [];
    for (let i = w.start; i < w.end; i++) list.push({ i, row: t.row(i) });
    return { list, offsetY: w.offsetY, height: w.totalHeight };
  }
  const n = Math.min(t.length, NAIVE_LIMIT);
  const list = new Array(n);
  for (let i = 0; i < n; i++) list[i] = { i, row: t.row(i) };
  return { list, offsetY: 0, height: undefined };
});

function measure(label: string) {
  const t0 = performance.now();
  nextTick(() => hud.measureRender(label, t0).then((ms) => (stats.value = { ...stats.value, рендер: fmtMs(ms) })));
}

function applyView(label: string) {
  const t = table.value;
  if (!t) return;
  const ms = t.applyView({ sort: sort.value, minBalance: minBalance.value });
  if (vp.value) vp.value.scrollTop = 0;
  scrollTop.value = 0;
  stats.value = { ...stats.value, 'фильтр+сортировка': fmtMs(ms) };
  triggerRef(table); // объект тот же, но вид поменялся — сообщаем Vue вручную
  measure(label);
}

function generate() {
  const t = markRaw(AccountTable.generate(size.value, storage.value));
  table.value = t;
  stats.value = { генерация: fmtMs(t.generateMs), 'память ~': fmtBytes(t.approxBytes()) };
  applyView(`generate ${fmtNum(size.value)}`);
}

const filterDebounced = debounce(() => applyView('filter'), 250);
function onMin(e: Event) {
  minBalance.value = Math.max(0, Number((e.target as HTMLInputElement).value) || 0) * 100;
  useDebounce.value ? filterDebounced() : applyView('filter');
}
function onRender() {
  if (vp.value) vp.value.scrollTop = 0;
  scrollTop.value = 0;
  measure(render.value);
}
function onScroll(e: Event) {
  if (render.value === 'virtual') scrollTop.value = (e.target as HTMLElement).scrollTop;
}
</script>

<template>
  <div>
    <div class="lab-controls">
      <label>Строк<select v-model.number="size" data-t="size"><option v-for="s in TABLE_SIZES" :key="s" :value="s">{{ fmtNum(s) }}</option></select></label>
      <label>Хранение<select v-model="storage" data-t="storage"><option value="columnar">columnar</option><option value="objects">objects</option></select></label>
      <label>Рендер<select v-model="render" data-t="render" @change="onRender"><option value="virtual">virtual</option><option value="naive">naive</option></select></label>
      <button class="primary" data-t="gen" @click="generate">Сгенерировать</button>
      <label>Сортировка
        <select v-model="sort" data-t="sort" @change="applyView(`sort ${sort}`)">
          <option value="none">нет</option><option value="asc">баланс ↑</option><option value="desc">баланс ↓</option>
        </select>
      </label>
      <label>Баланс от, ₽<input data-t="min" type="number" min="0" placeholder="0" @input="onMin" /></label>
      <label class="inline"><input v-model="useDebounce" data-t="deb" type="checkbox" /> debounce 250 мс</label>
    </div>
    <InfoLine :info="info" />
    <div class="vt-head"><span>#</span><span>id</span><span>владелец</span><span class="c-bal">баланс</span></div>
    <div ref="vp" class="vt-viewport" :style="{ height: VIEWPORT_HEIGHT + 'px' }" @scroll.passive="onScroll">
      <div class="vt-spacer" :style="{ height: rows.height !== undefined ? rows.height + 'px' : undefined }">
        <div class="vt-rows" :style="render === 'virtual' ? { transform: `translateY(${rows.offsetY}px)` } : { position: 'static' }">
          <div v-for="r in rows.list" :key="r.i" class="vt-row">
            <span class="c-idx">{{ r.i + 1 }}</span><span class="c-id">{{ r.row.id }}</span>
            <span class="c-owner">{{ r.row.owner }}</span><span class="c-bal">{{ fmtMoney(r.row.balance) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
