<script setup lang="ts">
import { ref, watch } from 'vue';
import { FRAMEWORKS, TABS, type TabId } from '@lab/core';
import TableTab from './components/TableTab.vue';
import FeedTab from './components/FeedTab.vue';
import ComputeTab from './components/ComputeTab.vue';

const tab = ref<TabId>((location.hash.slice(1) as TabId) || 'table');
watch(tab, (t) => (location.hash = t), { immediate: true });
</script>

<template>
  <div class="lab">
    <header class="lab-header">
      <h1>Frontend Lab · Vue</h1>
      <nav class="lab-switch">
        <a class="home" href="/">← хаб</a>
        <a v-for="f in FRAMEWORKS" :key="f.id" :href="`/${f.id}/`" :class="{ active: f.id === 'vue' }">{{ f.title }}</a>
      </nav>
    </header>
    <nav class="lab-tabs">
      <button v-for="t in TABS" :key="t.id" class="lab-tab" :class="{ active: tab === t.id }" @click="tab = t.id">{{ t.title }}</button>
    </nav>
    <section class="lab-panel">
      <TableTab v-if="tab === 'table'" />
      <FeedTab v-else-if="tab === 'feed'" />
      <ComputeTab v-else />
    </section>
  </div>
</template>
