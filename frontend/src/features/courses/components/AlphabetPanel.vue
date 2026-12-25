<template>
  <aside class="alphabet-panel" aria-label="乌克兰语字母表">
    <header class="alphabet-head">
      <span class="alphabet-title">字母表</span>
      <button
        type="button"
        class="alphabet-close"
        title="收起字母表"
        aria-label="收起字母表"
        @click="emit('close')"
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
  </aside>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useCourseTts } from '../composables/useCourseTts'
import { ukrainianAlphabet, type AlphabetLetter } from '../data/ukrainianAlphabet'
import type { CourseConfig } from '../types/course'

const props = defineProps<{ config: CourseConfig }>()
const emit = defineEmits<{ close: [] }>()
const { speak } = useCourseTts(props.config)

const active = ref<AlphabetLetter | null>(null)

function select(letter: AlphabetLetter) {
  active.value = letter
  speak(letter.word)
}
</script>

<style scoped>
.alphabet-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  box-sizing: border-box;
  background: var(--color-surface-card);
  border: 1px solid var(--color-border-medium);
  border-radius: var(--radius-lg);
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
  grid-auto-rows: minmax(min-content, 1fr);
  gap: 2px;
  padding: 6px;
  scrollbar-width: thin;
}

.alphabet-cell {
  display: grid;
  grid-template-columns: auto auto;
  align-items: baseline;
  align-content: center;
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
.alphabet-close:focus-visible {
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
</style>
