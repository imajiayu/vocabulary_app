<template>
  <div class="page-load-error">
    <p>页面加载失败，请检查网络后重试。</p>
    <button type="button" @click="reload">刷新页面</button>
  </div>
</template>

<script setup lang="ts">
const reload = () => window.location.reload()
</script>

<style scoped>
.page-load-error {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-4);
  background: var(--color-bg-primary);
  color: var(--color-text-secondary);
}

button {
  padding: var(--space-2) var(--space-6);
  border: 1px solid var(--color-border-medium);
  border-radius: var(--radius-default);
  background: var(--color-surface-card);
  color: var(--color-text-primary);
  font: inherit;
  cursor: pointer;
}

button:hover {
  background: var(--color-bg-tertiary);
}
</style>
