<script lang="ts">
  let { info }: { info: Record<string, string> | string } = $props();
</script>

<div class="lab-info" data-t="info">
  {#if typeof info === 'string'}{info}{:else}{#each Object.entries(info) as [k, v] (k)}<span>{k}: <b>{v}</b></span>{/each}{/if}
</div>
