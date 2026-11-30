<script setup lang="ts">
defineProps<{ info: Record<string, string> | string }>();
</script>

<template>
  <div class="lab-info" data-t="info">
    <template v-if="typeof info === 'string'">{{ info }}</template>
    <span v-for="(v, k) in info" v-else :key="k">{{ k }}: <b>{{ v }}</b></span>
  </div>
</template>
