<template>
  <div class="prompt-figure-pane">
    <!-- img 直接作为 pane 的 flex 子元素：中间再包一层 <figure> 的话，
         img 的 max-height: 100% 会相对高度为 auto 的包装层解析，按规范退化成 none，图表溢出面板。 -->
    <img
      v-if="!imageFailed"
      class="prompt-figure"
      :src="imageUrl"
      alt="Task 1 Chart"
      role="button"
      tabindex="0"
      aria-label="放大查看图表"
      @click="emit('showImage')"
      @keydown.enter="emit('showImage')"
      @keydown.space.prevent="emit('showImage')"
      @error="imageFailed = true"
    />
    <!-- 图片挂了（文件被删 / 存储不可用）时给出明确提示，而不是留一个破图图标。
         这里不把整个 tab 收起来：tab 消失会让 activeTab 悬空，右栏直接空白。 -->
    <p v-else class="prompt-figure-error">图表加载失败</p>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{
  imageUrl: string
}>()

const emit = defineEmits<{
  (e: 'showImage'): void
}>()

const imageFailed = ref(false)

// 切到另一道题目时重置失败标记，否则上一题的加载失败会污染新题目
watch(() => props.imageUrl, () => {
  imageFailed.value = false
})
</script>

<style scoped>
/* 默认填满宿主（右栏 tab 的场景，父容器高度确定）。
   嵌在没有确定高度的容器里时（如「准备好了吗？」卡片），宿主用
   --figure-height / --figure-max-height 覆盖即可 —— CSS 变量能继承穿透
   scoped 边界，比父组件 :deep() 改子组件内部类名稳定。 */
.prompt-figure-pane {
  height: var(--figure-height, 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px;
}

.prompt-figure {
  display: block;
  max-width: 100%;
  max-height: var(--figure-max-height, 100%);
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: var(--radius-sm);
  cursor: zoom-in;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.prompt-figure:hover {
  border-color: rgba(255, 255, 255, 0.18);
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
}

.prompt-figure:focus-visible {
  outline: 2px solid var(--primitive-azure-500);
  outline-offset: 2px;
}

.prompt-figure-error {
  margin: 0;
  font-family: var(--font-ui);
  font-size: 12px;
  color: rgba(250, 247, 242, 0.35);
  font-style: italic;
}

/* ── Mobile ──
   移动端右栏堆叠到页面下方、高度是 auto，父容器没有确定高度，
   max-height: 100% 会退化成无约束，这里给显式上限。 */
@media (max-width: 768px) {
  .prompt-figure-pane {
    height: var(--figure-height, auto);
    padding: 12px;
  }

  .prompt-figure {
    max-height: var(--figure-max-height, 60vh);
  }
}
</style>
