<!-- 页面级加载失败提示 + 重试入口 -->
<script setup lang="ts">
defineProps<{ message: string }>()
defineEmits<{ retry: [] }>()
</script>

<template>
  <div class="load-error" role="alert">
    <span class="load-error__text">{{ message }}</span>
    <button type="button" class="load-error__retry" @click="$emit('retry')">重试</button>
  </div>
</template>

<style scoped>
.load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--alert-error-bg);
  border: 1px solid var(--alert-error-border);
  border-radius: var(--radius-default);
  color: var(--alert-error-text);
  font-family: var(--font-ui);
  font-size: var(--font-size-base);
  line-height: 1.5;
}

.load-error__text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.load-error__retry {
  flex-shrink: 0;
  padding: var(--space-1) var(--space-3);
  background: transparent;
  border: 1px solid currentColor;
  border-radius: var(--radius-sm);
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.load-error__retry:hover {
  background: var(--color-state-error-light);
}
</style>
