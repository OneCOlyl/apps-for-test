<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import {
  COMPUTE_SIZES, animateJsDot, fmtBytes, fmtMoney, fmtMs, fmtNum, generateTransfers, isDetached, runCompute,
  type ComputeMode, type ComputeTiming, type Transfers,
} from '@lab/core';
import InfoLine from './InfoLine.vue';

const n = ref(5_000_000);
const data = shallowRef<Transfers | null>(null); // typed arrays не нужно делать реактивными
const busy = ref(false);
const info = ref<Record<string, string> | string>('Сначала сгенерируй данные');
const results = shallowRef<ComputeTiming[]>([]);
const dot = ref<HTMLDivElement>();
const disabled = computed(() => busy.value || !data.value || isDetached(data.value));
const modes: { id: ComputeMode; title: string }[] = [
  { id: 'main', title: 'Main thread' }, { id: 'worker-clone', title: 'Worker (копия)' }, { id: 'worker-transfer', title: 'Worker (transfer)' },
];

let stop = () => {};
onMounted(() => (stop = animateJsDot(dot.value!)));
onUnmounted(() => stop());

function generate() {
  const t0 = performance.now();
  data.value = generateTransfers(n.value);
  info.value = { данные: `${fmtNum(n.value)} переводов`, размер: fmtBytes(n.value * 16), сгенерировано: fmtMs(performance.now() - t0) };
}
async function run(mode: ComputeMode) {
  const d = data.value;
  if (!d) return;
  busy.value = true;
  info.value = `Вычисляю (${mode})… следи за анимациями`;
  const r = await runCompute(d, mode);
  results.value = [r, ...results.value];
  busy.value = false;
  info.value = isDetached(d) ? 'Буферы переданы воркеру (detached) — сгенерируй данные снова' : 'Готово';
}
</script>

<template>
  <div>
    <div class="lab-controls">
      <label>Переводов<select v-model.number="n" data-t="n"><option v-for="s in COMPUTE_SIZES" :key="s" :value="s">{{ fmtNum(s) }}</option></select></label>
      <button data-t="gen" @click="generate">Сгенерировать данные</button>
      <button v-for="m in modes" :key="m.id" class="primary" data-t="run" :data-mode="m.id" :disabled="disabled" @click="run(m.id)">{{ m.title }}</button>
    </div>
    <InfoLine :info="info" />
    <div class="anim-row">
      <div class="anim-box"><div class="spinner"></div>CSS-анимация (compositor)</div>
      <div class="anim-box"><div class="js-track"><div ref="dot" class="js-dot"></div></div>JS-анимация (main thread)</div>
    </div>
    <table class="results">
      <thead><tr><th>режим</th><th>N</th><th>всего</th><th>postMessage</th><th>вычисление</th><th>макс. фриз UI</th><th>медиана</th><th>p99</th></tr></thead>
      <tbody data-t="res">
        <tr v-for="(x, i) in results" :key="results.length - i">
          <td>{{ x.mode }}</td><td>{{ fmtNum(x.n) }}</td><td>{{ fmtMs(x.totalMs) }}</td><td>{{ fmtMs(x.postMs) }}</td><td>{{ fmtMs(x.computeMs) }}</td>
          <td :class="x.maxFrameGapMs > 100 ? 'neg' : 'pos'">{{ fmtMs(x.maxFrameGapMs) }}</td>
          <td>{{ fmtMoney(x.result.median) }}</td><td>{{ fmtMoney(x.result.p99) }}</td>
        </tr>
      </tbody>
    </table>
    <p class="lab-note">Worker (transfer) передаёт буферы без копирования, но после этого данные в main thread недоступны (detached).</p>
  </div>
</template>
