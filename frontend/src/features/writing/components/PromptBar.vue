<template>
  <div class="prompt-bar" :class="{ compact, 'has-figure': hasFigure }">
    <div class="prompt-row">
      <span class="task-type" :class="{ 't1': prompt.task_type === 1, 't2': prompt.task_type === 2 }">
        Task {{ prompt.task_type }}
      </span>
      <span class="time-limit">{{ prompt.task_type === 1 ? '20' : '40' }}min</span>
      <!-- Trailing slot for compact mode (timer, word count) -->
      <template v-if="compact">
        <div class="topbar-spacer"></div>
        <slot name="trailing" />
      </template>
    </div>
    <p class="prompt-text">{{ prompt.prompt_text }}</p>
    <!-- Task 1 图表：直接展开在题目下方，点击/回车可放大 -->
    <figure
      v-if="hasFigure"
      class="prompt-figure"
      role="button"
      tabindex="0"
      aria-label="放大查看图表"
      @click="emit('showImage')"
      @keydown.enter="emit('showImage')"
      @keydown.space.prevent="emit('showImage')"
    >
      <img
        :src="imageUrl"
        alt="Task 1 Chart"
        @error="imageFailed = true"
      />
    </figure>
    <!-- 图片挂了（文件被删 / 存储不可用）时给出明确提示，而不是留一个破图图标 -->
    <p v-else-if="hasImage" class="prompt-figure-error">图表加载失败</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WritingPrompt } from '@/shared/types/writing'

const props = withDefaults(defineProps<{
  prompt: WritingPrompt
  compact?: boolean
  showImage?: boolean
}>(), {
  compact: false,
  showImage: true
})

const imageFailed = ref(false)

/** 题目声明了图表 */
const hasImage = computed(() => props.showImage && !!props.prompt.image_url)
/** 图表可以真正渲染出来（失败后转为错误提示，不再占据 has-figure 的布局预算） */
const hasFigure = computed(() => hasImage.value && !imageFailed.value)
const imageUrl = computed(() => props.prompt.image_url ?? '')

// 切到另一道题目时重置失败标记，否则上一题的加载失败会污染新题目
watch(imageUrl, () => {
  imageFailed.value = false
})

const emit = defineEmits<{
  (e: 'showImage'): void
}>()
</script>

<style scoped>
.prompt-bar {
  flex-shrink: 0;
  padding: 14px 24px;
  background: rgba(0, 0, 0, 0.18);
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
}

.prompt-bar.compact {
  padding: 12px 20px;
  background: rgba(0, 0, 0, 0.22);
}

.prompt-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.task-type {
  padding: 3px 10px;
  font-family: var(--font-ui);
  font-size: 10px;
  font-weight: 700;
  border-radius: var(--radius-full);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.task-type.t1 {
  background: rgba(52, 211, 153, 0.12);
  color: #34d399;
  box-shadow: 0 0 0 1px rgba(52, 211, 153, 0.2);
}

.task-type.t2 {
  background: rgba(192, 132, 252, 0.1);
  color: #c084fc;
  box-shadow: 0 0 0 1px rgba(192, 132, 252, 0.18);
}

.time-limit {
  font-family: var(--font-data);
  font-size: 10px;
  color: rgba(250, 247, 242, 0.35);
  font-weight: 500;
  letter-spacing: 0.02em;
}

/* ── Task 1 图表（内联展开） ── */

.prompt-figure {
  margin: 10px 0 0;
  padding: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: var(--radius-sm);
  cursor: zoom-in;
  transition: border-color 0.2s ease, background 0.2s ease;
}

.prompt-figure:hover {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.14);
}

.prompt-figure:focus-visible {
  outline: 2px solid var(--primitive-azure-500);
  outline-offset: 2px;
}

.prompt-figure-error {
  margin: 10px 0 0;
  font-family: var(--font-ui);
  font-size: 11px;
  color: rgba(250, 247, 242, 0.35);
  font-style: italic;
}

.prompt-figure img {
  display: block;
  max-width: 100%;
  max-height: 26vh;
  object-fit: contain;
  border-radius: var(--radius-xs);
}

.compact .prompt-figure {
  margin-top: 8px;
}

.compact .prompt-figure img {
  max-height: 22vh;
}

.topbar-spacer {
  flex: 1;
}

.prompt-text {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 14px;
  line-height: 1.7;
  color: rgba(250, 247, 242, 0.7);
  white-space: pre-line;
}

/* Full mode: clamp to 3 lines */
.prompt-bar:not(.compact) .prompt-text {
  max-height: 4.8em;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

/* Compact mode: scrollable */
.compact .prompt-text {
  font-size: 13px;
  line-height: 1.8;
  color: rgba(250, 247, 242, 0.65);
  max-height: 7.2em;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.1) transparent;
}

.compact .prompt-text::-webkit-scrollbar {
  width: 3px;
}

.compact .prompt-text::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
}

/* 有图表时收紧题干高度，把空间让给图表和下方编辑区 */
.compact.has-figure .prompt-text {
  max-height: 4.5em;
}

/* ── 矮视口（仅桌面分支）──
   宽度 >768px 时页面走 100vh 固定高度布局，横屏手机（如 844×390）也落在这一支而非移动分支。
   此时 22vh/26vh 的图表仍会把编辑区挤到不可用，需要进一步压缩图表并收紧题干。
   宽度断点仍只有 769px 一个，这里加的是正交的高度维度。 */
@media (min-width: 769px) and (max-height: 640px) {
  .prompt-figure img {
    max-height: 16vh;
  }

  .compact .prompt-figure img {
    max-height: 14vh;
  }

  .compact.has-figure .prompt-text {
    max-height: 3em;
  }
}

/* ── Mobile ── */
@media (max-width: 768px) {
  .prompt-bar:not(.compact) {
    flex-direction: column;
    gap: 10px;
    padding: 12px 16px;
  }

  .prompt-bar:not(.compact) .prompt-row {
    flex-wrap: wrap;
  }

  .prompt-bar:not(.compact) .prompt-text {
    max-height: none;
    -webkit-line-clamp: unset;
    display: block;
    font-size: 13px;
  }

  .compact {
    padding: 10px 16px;
  }

  .compact .prompt-text,
  .compact.has-figure .prompt-text {
    font-size: 12px;
    max-height: none;
  }

  /* 移动端页面可滚动，图表可以给到更大的展示高度 */
  .prompt-figure img,
  .compact .prompt-figure img {
    max-height: 42vh;
  }
}
</style>
