<template>
  <Teleport to="body">
    <div class="toast-container" aria-live="polite">
      <TransitionGroup name="toast">
        <div
          v-for="toast in toasts"
          :key="toast.id"
          :class="['toast', `toast--${toast.type}`]"
          role="alert"
        >
          <BaseIcon :name="iconMap[toast.type]" size="sm" />
          <span class="toast__message">{{ toast.message }}</span>
          <button
            v-if="toast.dismissible"
            class="toast__close"
            aria-label="关闭"
            @click="remove(toast.id)"
          >
            <BaseIcon name="X" size="xs" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import BaseIcon from './BaseIcon.vue'
import { useToastState } from '@/shared/composables/useToast'

const { toasts, remove } = useToastState()

const iconMap = {
  success: 'CheckCircle',
  error: 'XCircle',
  warning: 'AlertTriangle',
  info: 'Info'
} as const
</script>

<style scoped>
.toast-container {
  position: fixed;
  bottom: var(--space-6);
  right: var(--space-6);
  z-index: var(--z-toast);
  display: flex;
  flex-direction: column-reverse;
  gap: var(--space-3);
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--color-surface-elevated);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  pointer-events: auto;
  min-width: 280px;
  max-width: 400px;
}

/* 类型变体 */
.toast--success {
  border-left: 3px solid var(--color-state-success);
}

.toast--success .icon {
  color: var(--color-state-success);
}

.toast--error {
  border-left: 3px solid var(--color-state-error);
}

.toast--error .icon {
  color: var(--color-state-error);
}

.toast--warning {
  border-left: 3px solid var(--color-state-warning);
}

.toast--warning .icon {
  color: var(--color-state-warning);
}

.toast--info {
  border-left: 3px solid var(--color-brand-primary);
}

.toast--info .icon {
  color: var(--color-brand-primary);
}

.toast__message {
  flex: 1;
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}

.toast__close {
  display: flex;
  padding: var(--space-1);
  background: none;
  border: none;
  color: var(--color-text-tertiary);
  cursor: pointer;
  border-radius: var(--radius-xs);
  transition: background-color var(--transition-fast);
}

.toast__close:hover {
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
}

/* 过渡动画 */
.toast-enter-active {
  transition: all var(--duration-normal, 250ms) var(--ease-bounce, cubic-bezier(0.34, 1.56, 0.64, 1));
}

.toast-leave-active {
  transition: all var(--duration-fast, 150ms) var(--ease-in, cubic-bezier(0.4, 0, 1, 1));
}

.toast-enter-from {
  opacity: 0;
  transform: translateX(100%);
}

.toast-leave-to {
  opacity: 0;
  transform: translateX(100%);
}

.toast-move {
  transition: transform var(--duration-normal, 250ms) var(--ease-default, cubic-bezier(0.4, 0, 0.2, 1));
}

/* 移动端适配 */
@media (max-width: 768px) {
  .toast-container {
    left: var(--space-4);
    right: var(--space-4);
    bottom: var(--space-4);
  }

  .toast {
    min-width: auto;
    max-width: none;
  }
}
</style>
