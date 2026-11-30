<script lang="ts">
  import { onMount } from 'svelte';
  import {
    COMPUTE_SIZES, animateJsDot, fmtBytes, fmtMoney, fmtMs, fmtNum, generateTransfers, isDetached, runCompute,
    type ComputeMode, type ComputeTiming, type Transfers,
  } from '@lab/core';
  import InfoLine from './InfoLine.svelte';

  let n = $state(5_000_000);
  let data = $state.raw<Transfers | null>(null);
  let detachedTick = $state(0);
  let busy = $state(false);
  let info = $state<Record<string, string> | string>('Сначала сгенерируй данные');
  let results = $state.raw<ComputeTiming[]>([]);
  let dot: HTMLDivElement;
  const disabled = $derived((void detachedTick, busy || !data || isDetached(data)));
  const modes: { id: ComputeMode; title: string }[] = [
    { id: 'main', title: 'Main thread' }, { id: 'worker-clone', title: 'Worker (копия)' }, { id: 'worker-transfer', title: 'Worker (transfer)' },
  ];

  onMount(() => animateJsDot(dot));

  function generate() {
    const t0 = performance.now();
    data = generateTransfers(n);
    info = { данные: `${fmtNum(n)} переводов`, размер: fmtBytes(n * 16), сгенерировано: fmtMs(performance.now() - t0) };
  }
  async function run(mode: ComputeMode) {
    if (!data) return;
    busy = true;
    info = `Вычисляю (${mode})… следи за анимациями`;
    const r = await runCompute(data, mode);
    results = [r, ...results];
    busy = false;
    detachedTick++;
    info = isDetached(data) ? 'Буферы переданы воркеру (detached) — сгенерируй данные снова' : 'Готово';
  }
</script>

<div>
  <div class="lab-controls">
    <label>Переводов<select bind:value={n} data-t="n">{#each COMPUTE_SIZES as s (s)}<option value={s}>{fmtNum(s)}</option>{/each}</select></label>
    <button data-t="gen" onclick={generate}>Сгенерировать данные</button>
    {#each modes as m (m.id)}
      <button class="primary" data-t="run" data-mode={m.id} {disabled} onclick={() => run(m.id)}>{m.title}</button>
    {/each}
  </div>
  <InfoLine {info} />
  <div class="anim-row">
    <div class="anim-box"><div class="spinner"></div>CSS-анимация (compositor)</div>
    <div class="anim-box"><div class="js-track"><div bind:this={dot} class="js-dot"></div></div>JS-анимация (main thread)</div>
  </div>
  <table class="results">
    <thead><tr><th>режим</th><th>N</th><th>всего</th><th>postMessage</th><th>вычисление</th><th>макс. фриз UI</th><th>медиана</th><th>p99</th></tr></thead>
    <tbody data-t="res">
      {#each results as x, i (results.length - i)}
        <tr>
          <td>{x.mode}</td><td>{fmtNum(x.n)}</td><td>{fmtMs(x.totalMs)}</td><td>{fmtMs(x.postMs)}</td><td>{fmtMs(x.computeMs)}</td>
          <td class={x.maxFrameGapMs > 100 ? 'neg' : 'pos'}>{fmtMs(x.maxFrameGapMs)}</td>
          <td>{fmtMoney(x.result.median)}</td><td>{fmtMoney(x.result.p99)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
  <p class="lab-note">Worker (transfer) передаёт буферы без копирования, но после этого данные в main thread недоступны (detached).</p>
</div>
