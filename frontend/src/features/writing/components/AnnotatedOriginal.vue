<script setup lang="ts">
/**
 * 原文 + 错误标注
 *
 * 把原文按 issues[].quote 切成连续片段：命中错误的片段加波浪下划线，其余为普通文本。
 * quote 必须是原文中逐字出现的子串；找不到或与已有标注重叠的 quote 直接忽略。
 *
 * 交互：命中错误的片段悬停（桌面）或点击/轻触（桌面 + 移动端）弹出自定义气泡，
 * 显示该错误的 message。气泡经 Teleport 挂到 body，避免被 feedback-scroll 容器裁切。
 *
 * class / data-para-* 等属性需落到根 <p>（供 EssayEditor.handleFeedbackSelection 的 DOM
 * 向上查找与共享反馈样式使用）。因为加了 Teleport 后本组件是多根节点、自动 fallthrough 失效，
 * 故 inheritAttrs: false + 在 <p> 上显式 v-bind="$attrs"。
 */
import { computed, ref, nextTick, onUnmounted } from 'vue'
import type { ParagraphIssue } from '@/shared/types/writing'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  text: string
  issues?: ParagraphIssue[] | null
}>(), {
  issues: null,
})

interface Segment {
  text: string
  message?: string
}

const segments = computed<Segment[]>(() => {
  const text = props.text ?? ''
  const issues = props.issues
  if (!text || !issues || issues.length === 0) return [{ text }]

  // 为每个 quote 找一个不与其他标注重叠的匹配区间
  const used = new Array<boolean>(text.length).fill(false)
  const marks: { start: number; end: number; message: string }[] = []

  for (const issue of issues) {
    const quote = issue?.quote
    const message = issue?.message
    if (typeof quote !== 'string' || !quote || typeof message !== 'string' || !message) continue

    let from = 0
    while (from <= text.length - quote.length) {
      const idx = text.indexOf(quote, from)
      if (idx === -1) break
      let overlap = false
      for (let i = idx; i < idx + quote.length; i++) {
        if (used[i]) { overlap = true; break }
      }
      if (!overlap) {
        for (let i = idx; i < idx + quote.length; i++) used[i] = true
        marks.push({ start: idx, end: idx + quote.length, message })
        break
      }
      from = idx + 1
    }
  }

  if (marks.length === 0) return [{ text }]

  marks.sort((a, b) => a.start - b.start)
  const segs: Segment[] = []
  let cursor = 0
  for (const m of marks) {
    if (m.start > cursor) segs.push({ text: text.slice(cursor, m.start) })
    segs.push({ text: text.slice(m.start, m.end), message: m.message })
    cursor = m.end
  }
  if (cursor < text.length) segs.push({ text: text.slice(cursor) })
  return segs
})

// ─────────────────────────────────────────────────────────────
// 错误气泡交互（悬停 + 点击钉住）
// ─────────────────────────────────────────────────────────────
const rootRef = ref<HTMLParagraphElement | null>(null)
const popoverRef = ref<HTMLDivElement | null>(null)

const activeIndex = ref<number | null>(null)  // 当前显示气泡的 segment 索引
const pinned = ref(false)                       // 是否点击钉住
const anchorRect = ref<DOMRect | null>(null)    // 锚点 span 的位置
const measuredWidth = ref(0)
const measuredHeight = ref(0)

const activeMessage = computed(() =>
  activeIndex.value != null ? (segments.value[activeIndex.value]?.message ?? '') : ''
)
const isVisible = computed(() => activeIndex.value != null && !!activeMessage.value)

// 气泡定位：默认浮在锚点上方居中，上方空间不足则翻到下方，水平钳制到视口内
const popoverStyle = computed(() => {
  const rect = anchorRect.value
  if (!rect) return {}
  const padding = 12
  const gap = 8
  const width = measuredWidth.value || 280
  const height = measuredHeight.value || 60
  const vw = window.innerWidth
  const vh = window.innerHeight

  let left = rect.left + rect.width / 2 - width / 2
  left = Math.max(padding, Math.min(left, vw - width - padding))

  let top = rect.top - height - gap
  if (top < padding) top = rect.bottom + gap
  if (top + height > vh - padding) top = Math.max(padding, vh - height - padding)

  return { left: `${left}px`, top: `${top}px` }
})

async function measure() {
  await nextTick()
  if (popoverRef.value) {
    measuredWidth.value = popoverRef.value.offsetWidth
    measuredHeight.value = popoverRef.value.offsetHeight
  }
}

function open(index: number, el: HTMLElement) {
  activeIndex.value = index
  anchorRect.value = el.getBoundingClientRect()
  attach()
  measure()
}

function close() {
  activeIndex.value = null
  pinned.value = false
  anchorRect.value = null
  detach()
}

function onEnter(index: number, e: MouseEvent) {
  if (pinned.value) return
  open(index, e.currentTarget as HTMLElement)
}

function onLeave() {
  if (pinned.value) return
  close()
}

function onClick(index: number, e: MouseEvent) {
  // 再次点击同一钉住项 → 关闭
  if (pinned.value && activeIndex.value === index) {
    close()
    return
  }
  pinned.value = true
  open(index, e.currentTarget as HTMLElement)
}

// ── 全局监听：仅在气泡显示时挂载 ──
let listening = false

function onDocClick(e: MouseEvent) {
  const t = e.target as HTMLElement | null
  if (popoverRef.value && t && popoverRef.value.contains(t)) return
  // 本段内的错误标注由各 span 自己的 @click 处理，不在此关闭
  const mark = t?.closest?.('.issue-mark')
  if (mark && rootRef.value && rootRef.value.contains(mark)) return
  close()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') close()
}

function attach() {
  if (listening) return
  listening = true
  // capture=true：既能捕获 feedback-scroll 内层滚动，也让外部点击判定先于 span 冒泡
  window.addEventListener('scroll', close, true)
  window.addEventListener('resize', close)
  document.addEventListener('click', onDocClick, true)
  document.addEventListener('keydown', onKeydown)
}

function detach() {
  if (!listening) return
  listening = false
  window.removeEventListener('scroll', close, true)
  window.removeEventListener('resize', close)
  document.removeEventListener('click', onDocClick, true)
  document.removeEventListener('keydown', onKeydown)
}

onUnmounted(detach)
</script>

<template>
  <p ref="rootRef" v-bind="$attrs" class="annotated-original"><span
    v-for="(seg, i) in segments"
    :key="i"
    :class="{ 'issue-mark': seg.message }"
    :aria-label="seg.message || undefined"
    @mouseenter="seg.message ? onEnter(i, $event) : undefined"
    @mouseleave="seg.message ? onLeave() : undefined"
    @click="seg.message ? onClick(i, $event) : undefined"
  >{{ seg.text }}</span></p>

  <Teleport to="body">
    <Transition name="issue-pop">
      <div
        v-if="isVisible"
        ref="popoverRef"
        class="issue-popover"
        :style="popoverStyle"
        role="tooltip"
      >{{ activeMessage }}</div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* 版式（字体/行高/颜色/margin）由父组件透传的 .para-feedback-original 等类控制 */
.issue-mark {
  text-decoration: underline wavy rgba(248, 113, 113, 0.65);
  text-underline-offset: 3px;
  text-decoration-thickness: 1.5px;
  cursor: help;
  border-radius: var(--radius-xs);
  transition: background 0.15s ease;
}

.issue-mark:hover {
  background: rgba(248, 113, 113, 0.14);
}

/* ── 错误说明气泡 ── */
.issue-popover {
  position: fixed;
  z-index: var(--z-popover);
  max-width: 288px;
  padding: 0.5rem 0.75rem;
  font-family: var(--font-ui);
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--primitive-ink-700);
  background: var(--color-surface-card);
  border: 1px solid var(--primitive-paper-400);
  border-left: 3px solid rgba(248, 113, 113, 0.9);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  white-space: normal;
  word-break: break-word;
  pointer-events: none;
}

.issue-pop-enter-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.issue-pop-leave-active {
  transition: opacity 0.12s ease;
}

.issue-pop-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.issue-pop-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .issue-pop-enter-active,
  .issue-pop-leave-active {
    transition: opacity 0.1s ease;
  }
  .issue-pop-enter-from {
    transform: none;
  }
}
</style>
