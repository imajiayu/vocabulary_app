<template>
  <div class="search-bar">
    <div class="input-with-clear">
      <svg class="search-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.5"/>
        <path d="M20 20L16.65 16.65" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
      </svg>

      <input
        ref="inputRef"
        v-model="model"
        type="text"
        class="search-input"
        placeholder="搜索主题或问题…"
        aria-label="搜索主题或问题"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="none"
        spellcheck="false"
        @keydown.escape.prevent="handleEscape"
      />

      <button
        v-if="model"
        type="button"
        class="clear-button"
        aria-label="清除搜索"
        @click="handleClear"
      >
        ×
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const model = defineModel<string>({ required: true })
const inputRef = ref<HTMLInputElement | null>(null)

function handleClear() {
  model.value = ''
  inputRef.value?.focus()
}

// Escape：有内容先清空，已空则移出焦点
function handleEscape() {
  if (model.value) {
    model.value = ''
  } else {
    inputRef.value?.blur()
  }
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  blur: () => inputRef.value?.blur()
})
</script>

<style scoped>
/* ═══════════════════════════════════════════════════════════════════════════
   Search Bar - Dark Studio Style
   常驻于 header 与题目列表之间
   ═══════════════════════════════════════════════════════════════════════════ */

.search-bar {
  flex-shrink: 0;
  padding: 10px 20px;
  background: rgba(0, 0, 0, 0.2);
  border-bottom: 1px solid rgba(184, 134, 11, 0.12);
}

.input-with-clear {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 10px;
  width: 15px;
  height: 15px;
  color: var(--primitive-paper-700);
  pointer-events: none;
  transition: color var(--transition-fast);
}

.input-with-clear:focus-within .search-icon {
  color: var(--primitive-gold-400);
}

.search-input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 32px;

  font-family: var(--font-ui);
  font-size: 13px;
  color: var(--primitive-paper-200);

  background: rgba(250, 247, 242, 0.05);
  border: 1px solid rgba(250, 247, 242, 0.1);
  border-radius: var(--radius-sm);

  transition: all var(--transition-fast);
  -webkit-appearance: none;
  appearance: none;
  -webkit-tap-highlight-color: transparent;
}

.search-input::placeholder {
  color: var(--primitive-paper-700);
}

/* 焦点指示交由金色描边 + 光环承担，与侧栏其他 input 一致 */
.search-input:focus {
  outline: none;
  background: rgba(250, 247, 242, 0.08);
  border-color: var(--primitive-gold-500);
  box-shadow: 0 0 0 2px rgba(184, 134, 11, 0.15);
}

.clear-button {
  position: absolute;
  right: 6px;

  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;

  font-size: 14px;
  line-height: 1;
  color: var(--primitive-paper-500);

  background: rgba(250, 247, 242, 0.08);
  border: none;
  border-radius: var(--radius-full);

  cursor: pointer;
  transition: all var(--transition-fast);
  -webkit-tap-highlight-color: transparent;
}

.clear-button:hover {
  background: rgba(250, 247, 242, 0.16);
  color: var(--primitive-paper-300);
}

/* ── Mobile ── */
@media (max-width: 768px) {
  .search-bar {
    padding: 8px 16px 10px;
  }

  .search-input {
    height: 40px;
    /* 16px 是硬性要求：更小会触发 iOS Safari 聚焦时整页缩放 */
    font-size: 16px;
  }

  .clear-button {
    right: 4px;
    width: 28px;
    height: 28px;
    font-size: 16px;
  }
}
</style>
