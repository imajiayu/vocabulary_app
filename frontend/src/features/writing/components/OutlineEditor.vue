<template>
  <div class="outline-editor">
    <!-- Left: Outline textarea -->
    <div class="outline-column">
      <!-- 题目展示 -->
      <PromptBar
        v-if="prompt"
        :prompt="prompt"
        compact
      />
      <div class="outline-header">
        <h3 class="outline-title">写作大纲</h3>
        <span class="outline-hint">规划你的段落结构和论点</span>
        <button
          v-if="outlineText.trim()"
          class="mode-toggle"
          @click="toggleMode"
        >
          <svg v-if="isPreview" viewBox="0 0 24 24" fill="none">
            <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          {{ isPreview ? '编辑' : '预览' }}
        </button>
      </div>
      <div class="outline-body">
        <div
          v-if="isPreview"
          class="outline-preview markdown-content"
          v-html="renderedOutline"
          @dblclick="toggleMode"
          @mouseup="handlePreviewSelection"
        ></div>
        <textarea
          v-else
          ref="textareaRef"
          v-model="outlineText"
          class="outline-textarea"
          placeholder="在这里列出你的大纲...&#10;&#10;例如：&#10;Introduction: 引出话题，表明立场&#10;Body 1: 第一个论点 + 例子&#10;Body 2: 第二个论点 + 例子&#10;Conclusion: 总结观点"
          @mouseup="handleTextareaSelection"
          @keyup="handleTextareaSelection"
        ></textarea>
      </div>
      <div class="outline-actions">
        <button
          class="save-btn"
          :disabled="!canSave"
          @click="handleSave"
        >
          确认大纲，开始写作
        </button>
      </div>
    </div>

    <!-- Right: Task 1 图表（上）+ AI 聊天（下），与写作阶段右栏同构 -->
    <div class="chat-column">
      <div v-if="hasFigure" class="split-pane-top">
        <RightPanelTabs v-model="figureTab" :tabs="figureTabs">
          <template #figure>
            <PromptFigure
              :image-url="prompt?.image_url || ''"
              @show-image="emit('showImage')"
            />
          </template>
        </RightPanelTabs>
      </div>
      <div class="split-pane-bottom">
        <AiChatPanel
          ref="chatRef"
          title="AI 大纲助手"
          placeholder="让 AI 帮你优化大纲..."
          empty-hint="选中文本后可问答或修改；也可直接输入问题"
          :ask-handler="handleAsk"
          :edit-handler="handleEdit"
          :support-edit="hasEditHandler"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import type { WritingPrompt } from '@/shared/types/writing'
import { promptHasFigure } from '@/shared/types/writing'
import type { ChatMessage as AiChatMessage } from '@/shared/services/ai'
import { formatMarkdown } from '@/shared/utils/markdown'
import { useToast } from '@/shared/composables/useToast'
import PromptBar from './PromptBar.vue'
import PromptFigure from './PromptFigure.vue'
import RightPanelTabs, { type TabItem } from './RightPanelTabs.vue'
import AiChatPanel from './AiChatPanel.vue'

const props = defineProps<{
  askHandler?: (
    message: string,
    history: AiChatMessage[],
    selectedText?: string,
    signal?: AbortSignal
  ) => AsyncGenerator<string>
  editHandler?: (selectedText: string, instruction: string) => Promise<{ reply: string; modified: string }>
  prompt?: WritingPrompt
}>()

const emit = defineEmits<{
  (e: 'save'): void
  (e: 'showImage'): void
}>()

const toast = useToast()

const outlineText = defineModel<string>({ required: true })
const isPreview = ref(false)
/** 已离开大纲阶段：之后才返回的 AI 改写结果不再处理 */
let isDisposed = false
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const chatRef = ref<InstanceType<typeof AiChatPanel> | null>(null)

/** 聊天面板里那段选中文本在大纲中的起始位置，用来在多处相同的文字里认出选的是哪一处 */
const selectionStart = ref(0)

const hasEditHandler = computed(() => !!props.editHandler)

/** Task 1 图表：占右栏上半区。用 RightPanelTabs（单 tab）保持与写作阶段右栏视觉一致 */
const hasFigure = computed(() => promptHasFigure(props.prompt))
const figureTabs: TabItem[] = [{ id: 'figure', label: '图表' }]
const figureTab = ref('figure')

const canSave = computed(() => {
  return outlineText.value.trim().length > 0
})

const renderedOutline = computed(() => {
  return formatMarkdown(outlineText.value)
})

function toggleMode() {
  isPreview.value = !isPreview.value
  if (!isPreview.value) {
    nextTick(() => textareaRef.value?.focus())
  }
}

function handleSave() {
  if (!canSave.value) return
  emit('save')
}

// ── Selection handlers ──

function handleTextareaSelection() {
  const textarea = textareaRef.value
  if (!textarea) return

  const raw = outlineText.value.substring(textarea.selectionStart, textarea.selectionEnd)
  const text = raw.trim()
  if (!text) return

  selectionStart.value = textarea.selectionStart + raw.indexOf(text)
  chatRef.value?.setSelectedText(text)
}

function handlePreviewSelection() {
  const text = window.getSelection()?.toString().trim()
  if (!text) return

  selectionStart.value = Math.max(0, outlineText.value.indexOf(text))
  chatRef.value?.setSelectedText(text)
}

// ── Chat handlers ──

function handleAsk(
  question: string,
  history: AiChatMessage[],
  chatSelectedText?: string,
  signal?: AbortSignal
) {
  if (!props.askHandler) throw new Error('No askHandler provided')
  return props.askHandler(question, history, chatSelectedText, signal)
}

/** text 在 full 中离 position 最近的一次出现；没有则为 -1 */
function nearestIndexOf(full: string, text: string, position: number): number {
  let nearest = -1
  for (let i = full.indexOf(text); i !== -1; i = full.indexOf(text, i + 1)) {
    if (nearest === -1 || Math.abs(i - position) < Math.abs(nearest - position)) nearest = i
  }
  return nearest
}

/** 让 AI 改选中的文本并就地替换；返回显示在聊天里的回复 */
async function handleEdit(selected: string, instruction: string): Promise<string> {
  if (!props.editHandler) throw new Error('No editHandler provided')
  // 等待期间用户可能改选别处，替换位置以发起时为准
  const position = selectionStart.value
  const { reply, modified } = await props.editHandler(selected, instruction)
  if (isDisposed) return reply

  const start = nearestIndexOf(outlineText.value, selected, position)
  if (start === -1) {
    toast.warning('原文已变化，未替换')
    return `${reply}\n\n原文已变化，未替换。\n\n**建议改成：**\n${modified}`
  }
  outlineText.value =
    outlineText.value.slice(0, start) + modified + outlineText.value.slice(start + selected.length)
  isPreview.value = true
  return reply
}

onMounted(() => {
  textareaRef.value?.focus()
})

onBeforeUnmount(() => { isDisposed = true })
</script>

<style src="@/shared/styles/markdown-content.css"></style>
<style scoped>
.outline-editor {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
}

/* ── Outline Column ── */
.outline-column {
  flex: 6;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.outline-header {
  padding: 14px 20px;
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-shrink: 0;
}

.outline-title {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 15px;
  font-weight: 600;
  color: rgba(250, 247, 242, 0.85);
}

.outline-hint {
  flex: 1;
  font-family: var(--font-ui);
  font-size: 12px;
  color: rgba(250, 247, 242, 0.3);
}

.mode-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 12px;
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: 500;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: var(--radius-full);
  color: rgba(250, 247, 242, 0.45);
  cursor: pointer;
  transition: all 0.2s ease;
  flex-shrink: 0;
}

.mode-toggle svg {
  width: 12px;
  height: 12px;
}

.mode-toggle:hover {
  background: rgba(255, 255, 255, 0.08);
  color: rgba(250, 247, 242, 0.7);
  border-color: rgba(255, 255, 255, 0.12);
}

.outline-body {
  flex: 1;
  padding: 0 16px;
  min-height: 0;
}

.outline-textarea {
  width: 100%;
  height: 100%;
  padding: 20px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: var(--radius-default);
  color: rgba(250, 247, 242, 0.85);
  font-family: var(--font-serif);
  font-size: 15px;
  line-height: 1.9;
  resize: none;
  box-sizing: border-box;
  transition: border-color 0.3s ease;
}

.outline-textarea:focus {
  outline: none;
  border-color: rgba(59, 130, 246, 0.3);
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.06);
}

.outline-textarea::placeholder {
  color: rgba(250, 247, 242, 0.22);
  font-style: italic;
}

/* ── Preview ── */
.outline-preview {
  width: 100%;
  height: 100%;
  padding: 20px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: var(--radius-default);
  color: rgba(250, 247, 242, 0.8);
  font-family: var(--font-serif);
  font-size: 14px;
  line-height: 1.85;
  overflow-y: auto;
  box-sizing: border-box;
  cursor: default;
}

/* markdown styles: inherits from markdown-content.css */

.outline-actions {
  padding: 14px 20px;
  display: flex;
  justify-content: flex-end;
  flex-shrink: 0;
}

.save-btn {
  padding: 10px 24px;
  font-family: var(--font-ui);
  font-size: 13px;
  font-weight: 600;
  background: linear-gradient(135deg, var(--primitive-azure-500), var(--primitive-azure-600));
  border: none;
  border-radius: var(--radius-sm);
  color: white;
  cursor: pointer;
  transition: all 0.2s ease;
  box-shadow: 0 2px 10px rgba(59, 130, 246, 0.2);
  letter-spacing: 0.02em;
}

.save-btn:hover:not(:disabled) {
  filter: brightness(1.1);
  box-shadow: 0 4px 16px rgba(59, 130, 246, 0.3);
}

.save-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
  box-shadow: none;
}

/* ── Chat Column（Task 1 时上下分栏：图表 / 聊天） ── */
.chat-column {
  flex: 4;
  min-width: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

/* 上下分栏骨架用全局 .split-pane-top / .split-pane-bottom（shared/styles/utilities.css），
   与 WritingWorkspace 的右栏共用同一份定义 */

/* ── 矮视口（仅桌面分支） ──
   同 EssayEditor：宽度 >768px 时无 min-height 兜底，题目栏 + 确认按钮会把大纲输入区压没。 */
@media (min-width: 769px) and (max-height: 640px) {
  .outline-column {
    overflow-y: auto;
  }

  .outline-body {
    flex: none;
    min-height: 200px;
  }

  /* .outline-textarea 是 height: 100%，父容器只有 min-height 时百分比会退化成 auto
     （textarea 塌回默认 2 行），这里显式给下限。 */
  .outline-textarea,
  .outline-preview {
    min-height: 200px;
  }
}

/* ── Mobile ── */
@media (max-width: 768px) {
  .outline-editor {
    flex-direction: column;
    flex: none;
  }

  .outline-column {
    flex: none;
    min-height: 300px;
  }

  .chat-column {
    flex: none;
    width: 100%;
    border-left: none;
    border-top: 1px solid rgba(255, 255, 255, 0.06);
  }
}

@media (max-width: 1024px) {
  .outline-column {
    flex: 5;
  }

  .chat-column {
    flex: 5;
  }
}
</style>
