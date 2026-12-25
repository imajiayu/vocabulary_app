<template>
  <BaseModal
    :model-value="isOpen"
    :title="current.title"
    size="sm"
    layer="confirm"
    :close-on-overlay="true"
    :closable="false"
    @update:model-value="onModelUpdate"
  >
    <p class="confirm-message">{{ current.message }}</p>

    <template #footer>
      <!-- 默认焦点：普通操作回车即确认，危险操作须主动移过去 -->
      <button
        class="confirm-btn confirm-btn--cancel"
        :data-autofocus="current.danger ? '' : null"
        @click="respond(false)"
      >
        {{ current.cancelText }}
      </button>
      <button
        class="confirm-btn"
        :class="current.danger ? 'confirm-btn--danger' : 'confirm-btn--primary'"
        :data-autofocus="current.danger ? null : ''"
        @click="respond(true)"
      >
        {{ current.confirmText }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
import BaseModal from './BaseModal.vue'
import { useConfirmState } from '@/shared/composables/useConfirm'

const { isOpen, current, respond } = useConfirmState()

// 点击遮罩关闭 = 取消
function onModelUpdate(value: boolean) {
  if (!value) respond(false)
}
</script>

<style scoped>
.confirm-message {
  margin: 0;
  font-size: var(--font-size-base);
  line-height: 1.6;
  color: var(--color-text-primary);
  white-space: pre-line;
}

.confirm-btn {
  padding: var(--space-2) var(--space-5);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  border-radius: var(--radius-default);
  border: 1px solid transparent;
  cursor: pointer;
  transition: background-color var(--transition-fast), opacity var(--transition-fast);
}

.confirm-btn--cancel {
  background: transparent;
  border-color: var(--color-border-medium);
  color: var(--color-text-secondary);
}
.confirm-btn--cancel:hover {
  background: var(--color-bg-tertiary);
}

.confirm-btn--primary {
  background: var(--color-brand-primary);
  color: var(--primitive-paper-50);
}
.confirm-btn--primary:hover {
  opacity: 0.9;
}

.confirm-btn--danger {
  background: var(--color-state-error, var(--primitive-brick-500));
  color: var(--primitive-paper-50);
}
.confirm-btn--danger:hover {
  opacity: 0.9;
}
</style>
