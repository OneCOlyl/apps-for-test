<script lang="ts">
  import { onDestroy } from 'svelte';
  import { FEED_RATES, FeedClient, FeedState, fmtMoney, fmtMs, fmtNum, type FeedFormat, type FeedStrategy } from '@lab/core';
  import { hud } from '../hud';
  import InfoLine from './InfoLine.svelte';

  let rate = $state(1000);
  let format = $state<FeedFormat>('json');
  let strategy = $state<FeedStrategy>('raf');
  let connected = $state(false);
  let want = false;
  let info = $state<Record<string, string>>({});
  const feed = new FeedState(50);
  let latest = $state.raw(feed.latest);
  let top = $state.raw(feed.topHot(10));
  let now = $state(Date.now());

  const client = new FeedClient(
    (events) => {
      feed.apply(events);
      // Svelte 5: присваивания помечают зависимости «грязными», DOM обновляется в microtask —
      // per-event тоже схлопывается в одно обновление на WS-сообщение.
      latest = feed.latest;
      top = feed.topHot(10);
      now = Date.now();
    },
    (up) => (connected = up),
  );

  let prev = { received: 0, updates: 0, at: performance.now() };
  const timer = setInterval(() => {
    const t = performance.now();
    const dt = (t - prev.at) / 1000;
    const recvPs = (client.received - prev.received) / dt;
    const updPs = (feed.updates - prev.updates) / dt;
    prev = { received: client.received, updates: feed.updates, at: t };
    info = {
      'принято/с': fmtNum(recvPs), 'обновлений UI/с': fmtNum(updPs), 'задержка e2e': `${feed.lastLatencyMs} ms`,
      'разбор (всего)': fmtMs(client.decodeMs), 'сервер dropped': fmtNum(client.server?.dropped ?? 0), всего: fmtNum(feed.applied),
    };
    hud.set('feed recv/s', recvPs);
    hud.set('UI updates/s', updPs);
  }, 1000);

  onDestroy(() => {
    clearInterval(timer);
    client.disconnect();
    hud.delete('feed recv/s');
    hud.delete('UI updates/s');
  });

  function connect() {
    feed.reset();
    client.connect(rate, format, strategy);
  }
  function toggle() {
    want ? client.disconnect() : connect();
    want = !want;
  }
  const reconnect = () => want && connect();
</script>

<div>
  <div class="lab-controls">
    <label>Событий/с<select bind:value={rate} data-t="rate" onchange={reconnect}>{#each FEED_RATES as r (r)}<option value={r}>{fmtNum(r)}</option>{/each}</select></label>
    <label>Формат<select bind:value={format} data-t="format" onchange={reconnect}><option value="json">json</option><option value="binary">binary</option></select></label>
    <label>Стратегия
      <select bind:value={strategy} data-t="strategy" onchange={reconnect}>
        <option value="per-event">per-event</option><option value="per-message">per-message</option><option value="raf">raf</option>
      </select>
    </label>
    <button class="primary" data-t="toggle" onclick={toggle}>{connected ? 'Отключиться' : 'Подключиться'}</button>
  </div>
  <InfoLine {info} />
  <div class="feed-grid">
    <div>
      <div class="feed-head"><span>id</span><span>from</span><span>to</span><span style="text-align: right">сумма</span><span style="text-align: right">возраст</span></div>
      <div data-t="list">
        {#each latest as e (e.id)}
          <div class="feed-row">
            <span>{e.id}</span><span>{e.from}</span><span>{e.to}</span>
            <span class="amt">{fmtMoney(e.amount)}</span><span class="age">{now - Math.round(e.ts)} ms</span>
          </div>
        {/each}
      </div>
    </div>
    <div>
      <div class="hot-row" style="color: var(--muted); font-size: 12px"><span>счёт</span><span>событий</span><span style="text-align: right">нетто</span></div>
      <div data-t="hot">
        {#each top as t (t.id)}
          <div class="hot-row">
            <span>#{t.id}</span><span>{fmtNum(t.count)}</span>
            <span class="net {t.net >= 0 ? 'pos' : 'neg'}">{fmtMoney(t.net)}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>
  <p class="lab-note">Svelte 5: обновления DOM батчатся в microtask — per-event схлопывается до одного обновления на WS-сообщение.</p>
</div>
