<template>
  <aside class="alphabet-root" aria-label="乌克兰语字母表">
    <section v-if="open" id="alphabet-panel" class="alphabet-panel">
      <header class="alphabet-head">
        <span class="alphabet-title">字母表</span>
        <button
          type="button"
          class="alphabet-close"
          title="收起字母表"
          aria-label="收起字母表"
          @click="setOpen(false)"
        >
          ×
        </button>
      </header>

      <div class="alphabet-grid">
        <button
          v-for="letter in ukrainianAlphabet"
          :key="letter.upper"
          type="button"
          class="alphabet-cell"
          :class="{ 'is-active': active?.upper === letter.upper }"
          :title="`${letter.word} · ${letter.meaning}`"
          @click="select(letter)"
        >
          <span class="alphabet-letter" lang="uk">{{ letter.upper }}{{ letter.lower }}</span>
          <span class="alphabet-ipa">[{{ letter.ipa }}]</span>
          <span class="alphabet-word" lang="uk">{{ letter.word }}</span>
        </button>
      </div>

      <footer class="alphabet-detail" aria-live="polite">
        <template v-if="active">
          <span><strong lang="uk">{{ active.word }}</strong> {{ active.meaning }}</span>
          <span v-if="active.note" class="alphabet-note">{{ active.note }}</span>
        </template>
        <span v-else class="alphabet-note">点字母听例词发音</span>
      </footer>
    </section>

    <button
      v-else
      type="button"
      class="alphabet-fab"
      title="打开字母表"
      aria-label="打开字母表"
      @click="setOpen(true)"
    >
      <span lang="uk" aria-hidden="true">Аа</span>
    </button>
  </aside>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { useCourseTts } from '../composables/useCourseTts'
import { ukrainianAlphabet, type AlphabetLetter } from '../data/ukrainianAlphabet'
import type { CourseConfig } from '../types/course'

const props = defineProps<{ config: CourseConfig }>()
const { speak } = useCourseTts(props.config)

// 正文 780px 居中，视口达到 1360px 时左侧空白才放得下面板而不遮挡正文
const wideQuery = window.matchMedia('(min-width: 1360px)')
const STORAGE_KEY = 'course_alphabet_open'

// 宽屏默认展开并记住用户的收起选择；窄屏面板会盖住正文，每次默认收起
function initialOpen(): boolean {
  return wideQuery.matches && localStorage.getItem(STORAGE_KEY) !== '0'
}

const open = ref(initialOpen())
const active = ref<AlphabetLetter | null>(null)

function setOpen(value: boolean) {
  open.value = value
  if (wideQuery.matches) localStorage.setItem(STORAGE_KEY, value ? '1' : '0')
}

function select(letter: AlphabetLetter) {
  active.value = letter
  speak(letter.word)
}

function handleWidthChange() {
  open.value = initialOpen()
}

wideQuery.addEventListener('change', handleWidthChange)
onBeforeUnmount(() => wideQuery.removeEventListener('change', handleWidthChange))
</script>

<style scoped>
/* z-index 低于单词编辑弹窗（9999）和聊天窗口（10001） */
.alphabet-panel {
  position: fixed;
  top: 84px;
  left: 20px;
  z-index: 900;
  width: 244px;
  max-height: calc(100vh - 108px);
  max-height: calc(100dvh - 108px);
  display: flex;
  flex-direction: column;
  background: var(--color-surface-card);
  border: 1px solid var(--color-border-medium);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.alphabet-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 8px 8px 14px;
  border-bottom: 1px solid var(--color-border-light);
}

.alphabet-title {
  font-family: var(--font-serif);
  font-size: 15px;
  font-weight: 600;
  color: var(--course-accent);
}

.alphabet-close {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: 19px;
  line-height: 1;
  cursor: pointer;
}

.alphabet-close:hover {
  background: var(--course-accent-soft);
  color: var(--course-accent);
}

.alphabet-grid {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 6px;
  scrollbar-width: thin;
}

.alphabet-cell {
  display: grid;
  grid-template-columns: auto auto;
  align-items: baseline;
  justify-content: center;
  column-gap: 4px;
  padding: 5px 2px;
  border: none;
  border-radius: var(--radius-default);
  background: transparent;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: background 0.15s ease;
}

.alphabet-cell:hover { background: var(--course-accent-soft); }
.alphabet-cell.is-active { background: var(--course-accent-soft-strong); }

.alphabet-cell:focus-visible,
.alphabet-close:focus-visible,
.alphabet-fab:focus-visible {
  outline: 2px solid var(--course-accent);
  outline-offset: -2px;
}

.alphabet-letter {
  font-family: var(--font-serif);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.3;
}

.alphabet-ipa {
  font-family: var(--font-sans);
  font-size: 11px;
  color: var(--course-accent);
}

.alphabet-word {
  grid-column: 1 / -1;
  text-align: center;
  font-family: var(--font-serif);
  font-size: 12px;
  line-height: 1.3;
  color: var(--color-text-secondary);
}

.alphabet-detail {
  flex: none;
  min-height: 62px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  padding: 8px 14px;
  border-top: 1px solid var(--color-border-light);
  background: var(--course-highlight);
  font-size: 13px;
  line-height: 1.45;
  color: var(--color-text-primary);
}

.alphabet-note {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.alphabet-fab {
  position: fixed;
  left: 28px;
  bottom: 28px;
  z-index: 900;
  width: 52px;
  height: 52px;
  border: 1px solid var(--color-border-medium);
  border-radius: 50%;
  background: var(--color-surface-card);
  color: var(--course-accent);
  box-shadow: var(--shadow-md);
  font-family: var(--font-serif);
  font-size: 18px;
  font-weight: 600;
  cursor: pointer;
}

.alphabet-fab:hover { border-color: var(--course-accent); }

/* 窄屏：从左下角弹出，浮在正文上方 */
@media (max-width: 1359.98px) {
  .alphabet-panel {
    top: auto;
    bottom: 28px;
    left: 28px;
    width: 280px;
    max-height: min(640px, calc(100dvh - 140px));
    box-shadow: var(--shadow-md);
  }
}

@media (max-width: 768px) {
  .alphabet-fab {
    left: 16px;
    bottom: 16px;
    width: 48px;
    height: 48px;
  }

  /* 右侧留出 AI 助手和便笺浮标的位置 */
  .alphabet-panel {
    left: 16px;
    right: 80px;
    bottom: 16px;
    width: auto;
    max-width: 320px;
    max-height: 65dvh;
  }
}
</style>
