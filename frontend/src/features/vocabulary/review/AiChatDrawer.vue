<script setup lang="ts">
/**
 * AI 学术助手抽屉 — 桌面端右侧滑入面板 + 移动端底部弹出面板
 *
 * 从 ReviewRightPanel.vue 抽出：原本桌面/移动两套近乎重复的 AI 面板在此合并，
 * 经 isMobile 切换渲染。触发按钮仍留父组件（受父布局/移动控制栏约束），
 * 父持有 expanded + 计时暂停；本组件经 useChatMessages 自管会话状态，关闭时 emit close。
 */
import { ref, computed, watch, nextTick } from 'vue'
import type { Word } from '@/shared/types'
import { useChatMessages } from '@/shared/composables/useChatMessages'
import AppIcon, { type IconName } from '@/shared/components/controls/Icons.vue'
import { isImeEnter } from '@/shared/utils/ime'

interface Props {
  isMobile: boolean
  expanded: boolean
  currentWord?: Word | null
}
const props = withDefaults(defineProps<Props>(), { currentWord: null })
const emit = defineEmits<{ (e: 'close'): void }>()

const inputRef = ref<HTMLInputElement | null>(null)

const currentWordRef = computed(() => props.currentWord)
const expandedRef = computed(() => props.expanded)
const {
  userInput,
  messages,
  isLoading,
  messagesContainer,
  formatMessage,
  handleSuggestionClick,
  sendMessage
} = useChatMessages(currentWordRef, expandedRef)

const suggestions: { icon: IconName; label: string; text: string }[] = [
  { icon: 'list-tree', label: '常用搭配', text: '这个词有哪些常用搭配？' },
  { icon: 'text-cursor', label: '造句示例', text: '如何用这个词造句？' },
  { icon: 'sparkle', label: '记忆方法', text: '有什么好的记忆方法？' },
  { icon: 'arrows-right-left', label: '近义反义', text: '它的同义词和反义词是什么？' }
]

// 展开时聚焦输入框（面板打开动画约 300ms 后）
watch(() => props.expanded, (open) => {
  if (open) {
    nextTick(() => setTimeout(() => inputRef.value?.focus(), 300))
  }
})
</script>

<template>
  <!-- 桌面端：右侧滑入面板 -->
  <Teleport v-if="!isMobile" to="body">
    <Transition name="ai-panel-slide">
      <div v-if="expanded" class="ai-panel-overlay" @click.self="emit('close')">
          <div class="ai-panel">
            <!-- 顶部装饰 -->
            <div class="ai-panel-ornament top"></div>

            <!-- 标题区 -->
            <header class="ai-panel-header">
              <div class="ai-header-left">
                <div class="ai-header-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5l6.74-6.76z"/>
                    <line x1="16" y1="8" x2="2" y2="22"/>
                  </svg>
                </div>
                <div class="ai-header-text">
                  <h2 class="ai-panel-title">学术助手</h2>
                  <p v-if="currentWord" class="ai-current-word">
                    正在研习 <span class="study-word">{{ currentWord.word }}</span>
                  </p>
                </div>
              </div>
              <button class="ai-close-btn" @click="emit('close')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </header>

            <!-- 消息区域 -->
            <div class="ai-messages scrollbar-thin" ref="messagesContainer">
              <!-- 欢迎状态 -->
              <div v-if="messages.length === 0" class="ai-welcome">
                <div class="welcome-books">
                  <div class="book b1"></div>
                  <div class="book b2"></div>
                  <div class="book b3"></div>
                </div>
                <h3 class="welcome-title">请教任何问题</h3>
                <p class="welcome-desc">我是你的词汇学习助手，可以帮你理解词义、记忆技巧、搭配用法等</p>
              </div>

              <!-- 对话消息 -->
              <template v-if="messages.length > 0">
                <TransitionGroup name="message-flow">
                  <div
                    v-for="(msg, index) in messages"
                    :key="index"
                    class="ai-message"
                    :class="msg.role"
                  >
                    <div v-if="msg.role === 'user'" class="user-bubble">
                      {{ msg.content }}
                    </div>
                    <div v-else class="ai-response">
                      <div class="response-marker"><AppIcon name="book" /></div>
                      <div class="response-content" v-html="formatMessage(msg.content)"></div>
                    </div>
                  </div>
                </TransitionGroup>
              </template>

              <!-- 加载态 -->
              <div v-if="isLoading" class="ai-loading">
                <div class="loading-dots">
                  <span></span><span></span><span></span>
                </div>
                <span class="loading-text">正在书写...</span>
              </div>
            </div>

            <!-- 快捷建议（始终可见） -->
            <div class="ai-suggestions">
              <button
                v-for="(s, i) in suggestions"
                :key="i"
                class="suggestion-btn"
                :style="{ '--delay': `${i * 0.06}s` }"
                @click="handleSuggestionClick(s.text)"
                :disabled="isLoading"
              >
                <span class="suggestion-icon"><AppIcon :name="s.icon" /></span>
                <span class="suggestion-label">{{ s.label }}</span>
              </button>
            </div>

            <!-- 输入区 -->
            <div class="ai-input-area">
              <div class="input-decoration"></div>
              <div class="ai-input-wrapper">
                <input
                  ref="inputRef"
                  v-model="userInput"
                  type="text"
                  class="ai-input"
                  placeholder="请教一个问题..."
                  :disabled="isLoading"
                  @keydown.enter="!isImeEnter($event) && sendMessage()"
                />
                <button
                  class="ai-send-btn"
                  :class="{ active: userInput.trim() && !isLoading }"
                  :disabled="!userInput.trim() || isLoading"
                  @click="sendMessage"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M5 12h14M12 5l7 7-7 7"/>
                  </svg>
                </button>
              </div>
            </div>

            <!-- 底部装饰 -->
            <div class="ai-panel-ornament bottom"></div>
          </div>
      </div>
    </Transition>
  </Teleport>

  <!-- 移动端：底部弹出面板 -->
  <Teleport v-else to="body">
    <Transition name="mobile-ai-slide">
      <div v-if="expanded" class="mobile-ai-overlay" @click.self="emit('close')">
            <div class="mobile-ai-panel">
              <!-- 顶部装饰 -->
              <div class="ai-panel-ornament top"></div>

              <!-- 标题区 -->
              <header class="mobile-ai-header">
                <div class="ai-header-left">
                  <div class="ai-header-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                      <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5l6.74-6.76z"/>
                      <line x1="16" y1="8" x2="2" y2="22"/>
                    </svg>
                  </div>
                  <div class="ai-header-text">
                    <h2 class="ai-panel-title">学术助手</h2>
                    <p v-if="currentWord" class="ai-current-word">
                      正在研习 <span class="study-word">{{ currentWord.word }}</span>
                    </p>
                  </div>
                </div>
                <button class="ai-close-btn" @click="emit('close')">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="18" y1="6" x2="6" y2="18"/>
                    <line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              </header>

              <!-- 消息区域 -->
              <div class="mobile-ai-messages scrollbar-thin" ref="messagesContainer">
                <!-- 欢迎状态 -->
                <div v-if="messages.length === 0" class="ai-welcome">
                  <div class="welcome-books">
                    <div class="book b1"></div>
                    <div class="book b2"></div>
                    <div class="book b3"></div>
                  </div>
                  <h3 class="welcome-title">请教任何问题</h3>
                  <p class="welcome-desc">我是你的词汇学习助手，可以帮你理解词义、记忆技巧、搭配用法等</p>
                </div>

                <!-- 对话消息 -->
                <template v-if="messages.length > 0">
                  <TransitionGroup name="message-flow">
                    <div
                      v-for="(msg, index) in messages"
                      :key="index"
                      class="ai-message"
                      :class="msg.role"
                    >
                      <div v-if="msg.role === 'user'" class="user-bubble">
                        {{ msg.content }}
                      </div>
                      <div v-else class="ai-response">
                        <div class="response-marker"><AppIcon name="book" /></div>
                        <div class="response-content" v-html="formatMessage(msg.content)"></div>
                      </div>
                    </div>
                  </TransitionGroup>
                </template>

                <!-- 加载态 -->
                <div v-if="isLoading" class="ai-loading">
                  <div class="loading-dots">
                    <span></span><span></span><span></span>
                  </div>
                  <span class="loading-text">正在书写...</span>
                </div>
              </div>

              <!-- 快捷建议（始终可见） -->
              <div class="mobile-ai-suggestions">
                <button
                  v-for="(s, i) in suggestions"
                  :key="i"
                  class="suggestion-btn"
                  @click="handleSuggestionClick(s.text)"
                  :disabled="isLoading"
                >
                  <span class="suggestion-icon"><AppIcon :name="s.icon" /></span>
                  <span class="suggestion-label">{{ s.label }}</span>
                </button>
              </div>

              <!-- 输入区 -->
              <div class="mobile-ai-input-area">
                <div class="ai-input-wrapper">
                  <input
                    ref="inputRef"
                    v-model="userInput"
                    type="text"
                    class="ai-input"
                    placeholder="请教一个问题..."
                    :disabled="isLoading"
                    @keydown.enter="!isImeEnter($event) && sendMessage()"
                  />
                  <button
                    class="ai-send-btn"
                    :class="{ active: userInput.trim() && !isLoading }"
                    :disabled="!userInput.trim() || isLoading"
                    @click="sendMessage"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M5 12h14M12 5l7 7-7 7"/>
                    </svg>
                  </button>
                </div>
              </div>

              <!-- 底部装饰 -->
              <div class="ai-panel-ornament bottom"></div>
            </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* ─────────────────────────────────────────────────────────────────────────────
   AI 展开面板
   ───────────────────────────────────────────────────────────────────────────── */

.ai-panel-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.3);
  backdrop-filter: blur(4px);
  z-index: var(--z-panel);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 240px;
}

.ai-panel {
  width: 420px;
  height: min(680px, 90vh);
  background: var(--primitive-paper-100);
  border-radius: var(--radius-lg);
  box-shadow:
    0 25px 50px -12px rgba(0, 0, 0, 0.2),
    0 0 0 1px rgba(153, 107, 61, 0.1);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

/* 纸张纹理 */
.ai-panel::before {
  content: '';
  position: absolute;
  inset: 0;
  background: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='paper'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.04' numOctaves='5' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23paper)'/%3E%3C/svg%3E");
  opacity: 0.02;
  pointer-events: none;
  z-index: 0;
}

.ai-panel-ornament {
  height: 4px;
  background: linear-gradient(90deg,
    transparent 0%,
    var(--primitive-copper-300) 10%,
    var(--primitive-copper-400) 50%,
    var(--primitive-copper-300) 90%,
    transparent 100%
  );
  flex-shrink: 0;
}

.ai-panel-ornament.top {
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
}

.ai-panel-ornament.bottom {
  border-radius: 0 0 var(--radius-lg) var(--radius-lg);
}

/* 标题区 */
.ai-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 1rem 1.25rem;
  border-bottom: 1px solid var(--primitive-paper-400);
  background: linear-gradient(to bottom,
    var(--primitive-paper-100),
    var(--primitive-paper-200)
  );
  position: relative;
  z-index: 1;
}

.ai-header-left {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.ai-header-icon {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--gradient-primary);
  border-radius: var(--radius-default);
  color: var(--primitive-paper-100);
  box-shadow: 0 2px 8px rgba(153, 107, 61, 0.3);
}

.ai-header-icon svg {
  width: 20px;
  height: 20px;
}

.ai-header-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ai-panel-title {
  font-family: var(--font-serif);
  font-size: 1rem;
  font-weight: 600;
  color: var(--primitive-ink-800);
  margin: 0;
}

.ai-current-word {
  font-size: 0.75rem;
  color: var(--primitive-ink-400);
  margin: 0;
  font-family: var(--font-ui);
}

.ai-current-word .study-word {
  color: var(--primitive-copper-500);
  font-weight: 600;
  font-style: italic;
}

.ai-close-btn {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--radius-default);
  color: var(--primitive-ink-400);
  cursor: pointer;
  transition: all 0.2s ease;
}

.ai-close-btn:hover {
  background: var(--primitive-paper-300);
  color: var(--primitive-ink-600);
}

.ai-close-btn svg {
  width: 18px;
  height: 18px;
}

/* 消息区域 */
.ai-messages {
  flex: 1;
  overflow-y: auto;
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  background: linear-gradient(to bottom,
    var(--primitive-paper-200),
    var(--primitive-paper-100) 30%
  );
  position: relative;
  z-index: 1;
}

/* 欢迎状态 */
.ai-welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 1.5rem 0;
  animation: welcomeFade 0.5s ease-out;
}

@keyframes welcomeFade {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

.welcome-books {
  position: relative;
  width: 70px;
  height: 50px;
  margin-bottom: 1.25rem;
}

.book {
  position: absolute;
  bottom: 0;
  left: 50%;
  border-radius: 2px;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.book.b1 {
  width: 45px;
  height: 8px;
  background: var(--primitive-copper-400);
  transform: translateX(-50%) rotate(-2deg);
}

.book.b2 {
  width: 40px;
  height: 10px;
  background: var(--primitive-olive-400);
  transform: translateX(-50%) translateY(-10px) rotate(1deg);
}

.book.b3 {
  width: 42px;
  height: 9px;
  background: var(--primitive-gold-500);
  transform: translateX(-50%) translateY(-22px) rotate(-1deg);
}

.welcome-title {
  font-family: var(--font-serif);
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--primitive-ink-800);
  margin: 0 0 0.5rem 0;
}

.welcome-desc {
  font-size: 0.85rem;
  color: var(--primitive-ink-500);
  text-align: center;
  margin: 0 0 1.5rem 0;
  line-height: 1.6;
  max-width: 280px;
}

/* 快捷建议（始终可见，位于输入区上方） */
.ai-suggestions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4rem;
  padding: 0.5rem 1rem;
  border-top: 1px solid var(--primitive-paper-300);
  flex-shrink: 0;
}

.suggestion-btn {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.6rem;
  background: var(--primitive-paper-50);
  border: 1px solid var(--primitive-paper-400);
  border-radius: var(--radius-default);
  cursor: pointer;
  transition: all 0.2s ease;
  font-family: var(--font-ui);
}

.suggestion-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.suggestion-btn:not(:disabled):hover {
  border-color: var(--primitive-copper-300);
  box-shadow: 0 2px 8px rgba(153, 107, 61, 0.1);
  background: var(--primitive-paper-100);
}

.suggestion-btn:not(:disabled):active {
  transform: scale(0.98);
}

.suggestion-icon {
  display: inline-flex;
  align-items: center;
}

.suggestion-icon .icon {
  width: 13px;
  height: 13px;
}

.suggestion-label {
  font-size: 0.75rem;
  color: var(--primitive-ink-600);
  font-weight: 500;
}

/* 消息样式 */
.ai-message {
  width: 100%;
  animation: messageSlide 0.35s ease-out;
}

@keyframes messageSlide {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

.user-bubble {
  max-width: 85%;
  margin-left: auto;
  padding: 0.75rem 1rem;
  background: var(--gradient-primary);
  color: var(--primitive-paper-100);
  border-radius: var(--radius-md);
  border-bottom-right-radius: var(--radius-xs);
  font-size: 0.9rem;
  line-height: 1.6;
  box-shadow: 0 2px 8px rgba(153, 107, 61, 0.2);
}

.ai-response {
  display: flex;
  gap: 0.75rem;
  padding: 1rem;
  background: var(--primitive-paper-50);
  border-radius: var(--radius-default);
  border: 1px solid var(--primitive-paper-300);
}

.response-marker {
  display: inline-flex;
  align-items: center;
  color: var(--primitive-copper-400);
  flex-shrink: 0;
}

.response-marker .icon {
  width: 14px;
  height: 14px;
}

.response-content {
  flex: 1;
  font-size: 0.9rem;
  line-height: 1.7;
  color: var(--primitive-ink-700);
}

.response-content :deep(p) {
  margin: 0.5em 0;
}

.response-content :deep(p:first-child) {
  margin-top: 0;
}

.response-content :deep(p:last-child) {
  margin-bottom: 0;
}

.response-content :deep(strong) {
  font-weight: 600;
  color: var(--primitive-ink-800);
}

.response-content :deep(em) {
  font-style: italic;
  color: var(--primitive-copper-600);
}

.response-content :deep(ul),
.response-content :deep(ol) {
  margin: 0.5em 0;
  padding-left: 1.4em;
}

.response-content :deep(li) {
  margin: 0.25em 0;
}

/* 加载态 */
.ai-loading {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 1rem;
  background: var(--primitive-paper-50);
  border-radius: var(--radius-default);
  border: 1px solid var(--primitive-paper-300);
}

.loading-dots {
  display: flex;
  gap: 4px;
}

.loading-dots span {
  width: 6px;
  height: 6px;
  background: var(--primitive-copper-400);
  border-radius: 50%;
  animation: dotPulse 1.4s ease-in-out infinite;
}

.loading-dots span:nth-child(1) { animation-delay: 0s; }
.loading-dots span:nth-child(2) { animation-delay: 0.15s; }
.loading-dots span:nth-child(3) { animation-delay: 0.3s; }

@keyframes dotPulse {
  0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
  40% { transform: scale(1); opacity: 1; }
}

.loading-text {
  font-size: 0.8rem;
  color: var(--primitive-ink-400);
  font-family: var(--font-ui);
}

/* 输入区 */
.ai-input-area {
  padding: 1rem 1.25rem;
  background: var(--primitive-paper-100);
  border-top: 1px solid var(--primitive-paper-400);
  position: relative;
  z-index: 1;
}

.input-decoration {
  position: absolute;
  top: 0;
  left: 1.25rem;
  right: 1.25rem;
  height: 1px;
  background: linear-gradient(90deg,
    transparent 0%,
    var(--primitive-copper-200) 20%,
    var(--primitive-copper-300) 50%,
    var(--primitive-copper-200) 80%,
    transparent 100%
  );
  transform: translateY(-0.5px);
}

.ai-input-wrapper {
  display: flex;
  gap: 0.6rem;
  align-items: center;
}

.ai-input {
  flex: 1;
  padding: 0.75rem 1rem;
  background: var(--primitive-paper-50);
  border: 1px solid var(--primitive-paper-400);
  border-radius: var(--radius-full);
  font-size: 0.9rem;
  font-family: var(--font-ui);
  color: var(--primitive-ink-800);
  outline: none;
  transition: all 0.2s ease;
}

.ai-input::placeholder {
  color: var(--primitive-ink-400);
}

.ai-input:focus {
  border-color: var(--primitive-copper-400);
  box-shadow: 0 0 0 3px rgba(153, 107, 61, 0.1);
}

.ai-input:disabled {
  background: var(--primitive-paper-200);
  cursor: not-allowed;
}

.ai-send-btn {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--primitive-paper-300);
  border: none;
  border-radius: 50%;
  color: var(--primitive-ink-400);
  cursor: pointer;
  transition: all 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.ai-send-btn svg {
  width: 18px;
  height: 18px;
}

.ai-send-btn.active {
  background: var(--gradient-primary);
  color: var(--primitive-paper-100);
  box-shadow: 0 4px 12px rgba(153, 107, 61, 0.3);
}

.ai-send-btn.active:hover {
  transform: scale(1.08);
  box-shadow: 0 6px 16px rgba(153, 107, 61, 0.4);
}

.ai-send-btn:disabled {
  cursor: not-allowed;
}


.ai-panel-slide-enter-active {
  animation: panelEnter 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.ai-panel-slide-leave-active {
  animation: panelLeave 0.25s ease-in;
}

@keyframes panelEnter {
  from {
    opacity: 0;
    transform: translateX(30px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateX(0) scale(1);
  }
}

@keyframes panelLeave {
  to {
    opacity: 0;
    transform: translateX(20px) scale(0.98);
  }
}

.message-flow-enter-active {
  animation: messageSlide 0.35s ease-out;
}

.message-flow-leave-active {
  animation: messageSlide 0.2s ease-in reverse;
}

/* ─────────────────────────────────────────────────────────────────────────────
   响应式（AI 面板宽度，迁自 ReviewRightPanel 响应式块）
   ───────────────────────────────────────────────────────────────────────────── */

@media (min-width: 1400px) {
  .ai-panel-overlay {
    padding-right: 280px;
  }
}

@media (max-width: 1200px) {
  .ai-panel-overlay {
    padding-right: 220px;
  }

  .ai-panel {
    width: 380px;
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
   移动端 AI 面板
   ───────────────────────────────────────────────────────────────────────────── */

.mobile-ai-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  backdrop-filter: blur(4px);
  z-index: var(--z-panel);
}

.mobile-ai-panel {
  position: absolute;
  inset: 0;
  background: var(--primitive-paper-100);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.mobile-ai-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--primitive-paper-400);
  background: linear-gradient(to bottom,
    var(--primitive-paper-100),
    var(--primitive-paper-200)
  );
}

.mobile-ai-messages {
  flex: 1;
  overflow-y: auto;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  background: linear-gradient(to bottom,
    var(--primitive-paper-200),
    var(--primitive-paper-100) 30%
  );
  -webkit-overflow-scrolling: touch;
}

.mobile-ai-suggestions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4rem;
  padding: 0.5rem 1rem;
  border-top: 1px solid var(--primitive-paper-300);
  flex-shrink: 0;
}

.mobile-ai-input-area {
  padding: 0.75rem 1rem;
  padding-bottom: max(0.75rem, env(safe-area-inset-bottom));
  background: var(--primitive-paper-100);
  border-top: 1px solid var(--primitive-paper-400);
}


.mobile-ai-slide-enter-active {
  animation: mobileAIEnter 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

.mobile-ai-slide-leave-active {
  animation: mobileAILeave 0.25s ease-in;
}

@keyframes mobileAIEnter {
  from {
    opacity: 0;
    transform: translateY(100%);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes mobileAILeave {
  to {
    opacity: 0;
    transform: translateY(100%);
  }
}

</style>
