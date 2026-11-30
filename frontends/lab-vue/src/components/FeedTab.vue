<script setup lang="ts">
import { onUnmounted, ref, shallowRef } from 'vue';
import { FEED_RATES, FeedClient, FeedState, fmtMoney, fmtMs, fmtNum, type FeedFormat, type FeedStrategy } from '@lab/core';
import { hud } from '../hud';
import InfoLine from './InfoLine.vue';

const rate = ref(1000);
const format = ref<FeedFormat>('json');
const strategy = ref<FeedStrategy>('raf');
const connected = ref(false);
const want = ref(false);
const info = ref<Record<string, string>>({});
const state = new FeedState(50); // НЕ реактивный: мутации каждые миллисекунды через Proxy — дорого
const latest = shallowRef(state.latest);
const top = shallowRef(state.topHot(10));
const now = ref(Date.now());

const client = new FeedClient(
  (events) => {
    state.apply(events);
    // per-event: присваиваем тысячи раз за сообщение, но Vue копит изменения
    // и перерисовывает один раз в microtask (scheduler) — батчинг «бесплатно».
    latest.value = state.latest;
    top.value = state.topHot(10);
    now.value = Date.now();
  },
  (up) => (connected.value = up),
);

let prev = { received: 0, updates: 0, at: performance.now() };
const timer = setInterval(() => {
  const t = performance.now();
  const dt = (t - prev.at) / 1000;
  const recvPs = (client.received - prev.received) / dt;
  const updPs = (state.updates - prev.updates) / dt;
  prev = { received: client.received, updates: state.updates, at: t };
  info.value = {
    'принято/с': fmtNum(recvPs), 'обновлений UI/с': fmtNum(updPs), 'задержка e2e': `${state.lastLatencyMs} ms`,
    'разбор (всего)': fmtMs(client.decodeMs), 'сервер dropped': fmtNum(client.server?.dropped ?? 0), всего: fmtNum(state.applied),
  };
  hud.set('feed recv/s', recvPs);
  hud.set('UI updates/s', updPs);
}, 1000);

onUnmounted(() => {
  clearInterval(timer);
  client.disconnect();
  hud.delete('feed recv/s');
  hud.delete('UI updates/s');
});

function connect() {
  state.reset();
  client.connect(rate.value, format.value, strategy.value);
}
function toggle() {
  want.value ? client.disconnect() : connect();
  want.value = !want.value;
}
const reconnect = () => want.value && connect();
</script>

<template>
  <div>
    <div class="lab-controls">
      <label>Событий/с<select v-model.number="rate" data-t="rate" @change="reconnect"><option v-for="r in FEED_RATES" :key="r" :value="r">{{ fmtNum(r) }}</option></select></label>
      <label>Формат<select v-model="format" data-t="format" @change="reconnect"><option value="json">json</option><option value="binary">binary</option></select></label>
      <label>Стратегия
        <select v-model="strategy" data-t="strategy" @change="reconnect">
          <option value="per-event">per-event</option><option value="per-message">per-message</option><option value="raf">raf</option>
        </select>
      </label>
      <button class="primary" data-t="toggle" @click="toggle">{{ connected ? 'Отключиться' : 'Подключиться' }}</button>
    </div>
    <InfoLine :info="info" />
    <div class="feed-grid">
      <div>
        <div class="feed-head"><span>id</span><span>from</span><span>to</span><span style="text-align: right">сумма</span><span style="text-align: right">возраст</span></div>
        <div data-t="list">
          <div v-for="e in latest" :key="e.id" class="feed-row">
            <span>{{ e.id }}</span><span>{{ e.from }}</span><span>{{ e.to }}</span>
            <span class="amt">{{ fmtMoney(e.amount) }}</span><span class="age">{{ now - Math.round(e.ts) }} ms</span>
          </div>
        </div>
      </div>
      <div>
        <div class="hot-row" style="color: var(--muted); font-size: 12px"><span>счёт</span><span>событий</span><span style="text-align: right">нетто</span></div>
        <div data-t="hot">
          <div v-for="t in top" :key="t.id" class="hot-row">
            <span>#{{ t.id }}</span><span>{{ fmtNum(t.count) }}</span>
            <span class="net" :class="t.net >= 0 ? 'pos' : 'neg'">{{ fmtMoney(t.net) }}</span>
          </div>
        </div>
      </div>
    </div>
    <p class="lab-note">Vue: изменения копятся и применяются в microtask (scheduler) — per-event превращается в один рендер на WS-сообщение.</p>
  </div>
</template>
