<script lang="ts">
  import { FRAMEWORKS, TABS, type TabId } from '@lab/core';
  import TableTab from './components/TableTab.svelte';
  import FeedTab from './components/FeedTab.svelte';
  import ComputeTab from './components/ComputeTab.svelte';

  let tab = $state<TabId>((location.hash.slice(1) as TabId) || 'table');
  $effect(() => {
    location.hash = tab;
  });
</script>

<div class="lab">
  <header class="lab-header">
    <h1>Frontend Lab · Svelte</h1>
    <nav class="lab-switch">
      <a class="home" href="/">← хаб</a>
      {#each FRAMEWORKS as f (f.id)}
        <a href="/{f.id}/" class:active={f.id === 'svelte'}>{f.title}</a>
      {/each}
    </nav>
  </header>
  <nav class="lab-tabs">
    {#each TABS as t (t.id)}
      <button class="lab-tab" class:active={tab === t.id} onclick={() => (tab = t.id)}>{t.title}</button>
    {/each}
  </nav>
  <section class="lab-panel">
    {#if tab === 'table'}<TableTab />{:else if tab === 'feed'}<FeedTab />{:else}<ComputeTab />{/if}
  </section>
</div>
