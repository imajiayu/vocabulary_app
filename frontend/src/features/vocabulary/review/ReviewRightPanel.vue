<template>
  <!-- 右侧学习控制台 - 桌面端固定面板 / 移动端浮动按钮 -->
  <div class="review-right-panel" :class="{ 'is-mobile': isMobile, 'is-spelling': isSpellingMode, 'has-secondary-actions': hasSecondaryActions }">
    <!-- ═══════════════════════════════════════════════════════════════════════════
         桌面端：固定右侧面板
         ═══════════════════════════════════════════════════════════════════════════ -->
    <template v-if="!isMobile">
      <!-- 墨迹装饰线 -->
      <div class="panel-ink-decoration">
        <div class="ink-drip drip-1"></div>
        <div class="ink-drip drip-2"></div>
      </div>

      <!-- Lapse 模式：错题追踪面板（通知的 lapse 变体） -->
      <section v-if="showNotification && isLapseMode" class="lapse-tracker-section">
        <header class="section-header">
          <div class="header-accent"></div>
          <span class="header-title">错题追踪</span>
        </header>

        <Transition name="notification-fade" mode="out-in">
          <div v-if="lastLapseResult" :key="lastLapseResult.word" class="lapse-tracker-card notif-lapse">
            <!-- 单词名 + 结果指示 -->
            <div class="lapse-word-row">
              <span class="lapse-word">{{ lastLapseResult.word }}</span>
              <span class="lapse-result-badge" :class="lastLapseResult.graduated ? 'badge-graduated' : lastLapseResult.remembered ? 'badge-correct' : 'badge-wrong'">
                {{ lastLapseResult.graduated ? '毕业' : lastLapseResult.remembered ? '记住' : '忘记' }}
              </span>
            </div>

            <!-- 反应时间 -->
            <div class="lapse-reaction">
              <div class="reaction-header">
                <span class="reaction-label">反应时间</span>
                <span class="reaction-value" :class="lastLapseResult.elapsed_time < 4 ? 'time-fast' : 'time-slow'">
                  {{ lastLapseResult.elapsed_time.toFixed(1) }}s
                </span>
              </div>
              <div class="reaction-bar-track">
                <div class="reaction-bar-fill" :style="{ width: `${getReactionPercentage(lastLapseResult.elapsed_time)}%`, background: getTimeColor(lastLapseResult.elapsed_time) }"></div>
                <div class="reaction-threshold" :style="{ left: '50%' }">
                  <span class="threshold-label">4s</span>
                </div>
              </div>
              <div class="reaction-hint">
                {{ lastLapseResult.elapsed_time < 4 ? '快速回忆 → 级别提升' : '回忆较慢 → 级别不变' }}
              </div>
            </div>

            <!-- Gap 级别进度 -->
            <div class="lapse-gap-progress">
              <div class="gap-header">
                <span class="gap-label">间隔级别</span>
                <span class="gap-value">
                  {{ lastLapseResult.graduated ? '已毕业' : `${Math.min(lastLapseResult.newLevel, 3)} / 4` }}
                </span>
              </div>
              <div class="gap-steps">
                <template v-for="(gap, i) in [1, 3, 7, 15]" :key="i">
                  <div
                    class="gap-step"
                    :class="{
                      'step-passed': lastLapseResult.newLevel > i || lastLapseResult.graduated,
                      'step-current': lastLapseResult.newLevel === i && !lastLapseResult.graduated,
                      'step-regressed': !lastLapseResult.remembered && i === 0
                    }"
                  >
                    <div class="step-dot"></div>
                    <span class="step-gap">{{ gap }}</span>
                  </div>
                  <div v-if="i < 3" class="gap-segment" :class="{ 'segment-filled': lastLapseResult.newLevel > i || lastLapseResult.graduated }"></div>
                </template>
              </div>
            </div>
          </div>

          <!-- 空状态 -->
          <div v-else class="lapse-tracker-empty">
            <div class="empty-illustration">
              <div class="empty-dots">
                <span></span><span></span><span></span><span></span>
              </div>
            </div>
            <p class="empty-text">答题后<br/>这里会显示错题追踪</p>
          </div>
        </Transition>
      </section>

      <!-- 学习反馈通知（通知的默认变体） -->
      <section v-if="showNotification && !isLapseMode" class="notification-section" :class="{ 'has-data': notificationData }">
      <header class="section-header">
        <div class="header-accent"></div>
        <span class="header-title">学习反馈</span>
      </header>

      <!-- 有数据时显示通知内容 -->
      <Transition name="notification-fade" mode="out-in">
        <div v-if="notificationData" :key="notificationData.word" class="notification-card" :class="[isReviewMode ? 'notif-review' : 'notif-spelling', { 'notif-mastered': isMastered }]">
          <!-- 单词 -->
          <div class="notif-word">{{ notificationData.word }}</div>

          <!-- 已掌握里程碑 -->
          <div v-if="isMastered" class="notif-mastered-banner">
            <span class="mastered-icon"><AppIcon name="graduation-cap" /></span>
            <span class="mastered-label">已掌握</span>
          </div>
          <div v-if="isMastered" class="mastered-desc">
            {{ isReviewMode ? '复习任务完成，已从队列移除' : '拼写已熟练，已从队列移除' }}
          </div>

          <!-- 参数变化 -->
          <div v-if="!isMastered" class="notif-param">
            <span class="param-label">{{ paramLabel }}</span>
            <span class="param-change" :class="changeClass">{{ formattedChange }}</span>
          </div>

          <!-- 详情网格 -->
          <div v-if="!isMastered" class="notif-details">
            <div class="detail-item">
              <span class="detail-label">新值</span>
              <span class="detail-value">{{ notificationData.new_param_value.toFixed(2) }}</span>
            </div>
            <div class="detail-item">
              <span class="detail-label">下次复习</span>
              <span class="detail-value">{{ formattedDate }}</span>
            </div>
            <div v-if="breakdown?.interval !== undefined" class="detail-item">
              <span class="detail-label">间隔天数</span>
              <span class="detail-value">{{ breakdown.interval }} 天</span>
            </div>
            <div v-if="breakdown?.repetition !== undefined" class="detail-item">
              <span class="detail-label">连续记住</span>
              <span class="detail-value">{{ breakdown.repetition }}</span>
            </div>
          </div>

          <!-- 评分可视化 - 复习模式 -->
          <div v-if="isReviewMode && breakdown?.remembered" class="notif-score-section">
            <div class="score-divider"></div>
            <div class="score-display">
              <div class="score-info">
                <span class="score-label">回忆评分</span>
                <span class="score-value">{{ breakdown.score }}</span>
                <span class="score-time">耗时 {{ (breakdown.elapsed_time ?? 0).toFixed(1) }}s</span>
              </div>
              <!-- 简化的时间刻度 -->
              <div class="time-scale">
                <div class="scale-bar">
                  <div class="scale-fill" :style="{ width: `${getTimePercentage(breakdown.elapsed_time ?? 0)}%`, background: getTimeColor(breakdown.elapsed_time ?? 0) }"></div>
                </div>
                <div class="scale-labels">
                  <span>0s</span>
                  <span>8s+</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 评分可视化 - 拼写模式 -->
          <div v-else-if="!isReviewMode && breakdown?.remembered" class="notif-score-section">
            <div class="score-divider"></div>
            <div class="spelling-scores">
              <div class="spell-score-item">
                <div class="spell-score-header">
                  <span class="spell-score-name">准确性</span>
                  <span class="spell-score-weight">60%</span>
                </div>
                <div class="spell-score-bar">
                  <div class="spell-bar-fill" :style="{ width: `${(breakdown.accuracy_score ?? 0) * 100}%` }"></div>
                </div>
              </div>
              <div class="spell-score-item">
                <div class="spell-score-header">
                  <span class="spell-score-name">流畅度</span>
                  <span class="spell-score-weight">20%</span>
                </div>
                <div class="spell-score-bar">
                  <div class="spell-bar-fill" :style="{ width: `${(breakdown.fluency_score ?? 0) * 100}%` }"></div>
                </div>
              </div>
              <div class="spell-score-item">
                <div class="spell-score-header">
                  <span class="spell-score-name">独立性</span>
                  <span class="spell-score-weight">20%</span>
                </div>
                <div class="spell-score-bar">
                  <div class="spell-bar-fill" :style="{ width: `${(breakdown.independence_score ?? 0) * 100}%` }"></div>
                </div>
              </div>
            </div>
          </div>

          <!-- 未记住状态 -->
          <div v-else-if="breakdown && !breakdown.remembered" class="notif-forgot">
            <span class="forgot-icon"><AppIcon name="cross" /></span>
            <span class="forgot-text">未记住</span>
          </div>
        </div>

        <!-- 空状态 -->
        <div v-else class="notification-empty">
          <div class="empty-illustration">
            <div class="empty-book"></div>
            <div class="empty-quill"><AppIcon name="pen" /></div>
          </div>
          <p class="empty-text">开始复习后<br/>这里会显示学习反馈</p>
        </div>
      </Transition>
    </section>

    <!-- 未来负荷预览 -->
    <ReviewLoadPreview v-if="showLoadPreview" />

    <!-- AI 助手入口 -->
    <section class="ai-section">
      <button
        class="ai-trigger"
        :class="{ 'is-active': isAIExpanded }"
        @click="toggleAI"
      >
        <div class="ai-trigger-content">
          <span class="ai-icon"><AppIcon name="pen" /></span>
          <span class="ai-label">学术助手</span>
          <span v-if="currentWord" class="ai-word">{{ currentWord.word }}</span>
        </div>
        <div class="ai-trigger-arrow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M9 18l6-6-6-6"/>
          </svg>
        </div>
      </button>
    </section>

    </template>

    <!-- ═══════════════════════════════════════════════════════════════════════════
         移动端：底部浮动控制栏
         ═══════════════════════════════════════════════════════════════════════════ -->
    <template v-else>
      <!-- 浮动控制栏 -->
      <div class="mobile-control-bar">
        <!-- Lapse 模式徽章（通知的 lapse 变体） -->
        <button
          v-if="showNotification && isLapseMode && lastLapseResult"
          class="mobile-lapse-badge"
          :class="lastLapseResult.graduated ? 'badge-graduated' : lastLapseResult.remembered ? 'badge-correct' : 'badge-wrong'"
          @click="toggleMobileLapse"
        >
          <span class="badge-word">{{ lastLapseResult.word }}</span>
          <span class="lapse-badge-level">
            {{ lastLapseResult.graduated ? '毕业' : `Lv.${Math.min(lastLapseResult.newLevel, 3)}` }}
          </span>
        </button>

        <!-- 通知徽章（通知的默认变体） -->
        <button
          v-if="notificationData && showNotification && !isLapseMode"
          class="mobile-notif-badge"
          :class="[mobileNotifClass, { 'badge-mastered': isMastered }]"
          @click="toggleMobileNotif"
        >
          <span class="badge-word">{{ notificationData.word }}</span>
          <span v-if="isMastered" class="badge-mastered-label">已掌握</span>
          <span v-else class="badge-change" :class="changeClass">{{ formattedChange }}</span>
        </button>

        <!-- AI 助手入口按钮 -->
        <button
          class="mobile-ai-btn"
          :class="{ 'is-active': isAIExpanded }"
          @click="toggleAI"
        >
          <span class="ai-btn-icon"><AppIcon name="pen" /></span>
          <span class="ai-btn-label">助手</span>
        </button>
      </div>

      <!-- 移动端通知展开面板（通知的默认变体） -->
      <Teleport to="body">
        <Transition name="mobile-notif-slide">
          <div v-if="showMobileNotifPanel && notificationData" class="mobile-notif-overlay" @click.self="closeMobileNotif">
            <div class="mobile-notif-panel" :class="[isReviewMode ? 'notif-review' : 'notif-spelling', { 'notif-mastered': isMastered }]">
              <!-- 面板头部 -->
              <div class="mobile-notif-header">
                <span class="notif-header-word">{{ notificationData.word }}</span>
                <button class="notif-close-btn" @click="closeMobileNotif">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="18" y1="6" x2="6" y2="18"/>
                    <line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              </div>

              <!-- 已掌握里程碑 -->
              <div v-if="isMastered" class="notif-mastered-banner">
                <span class="mastered-icon"><AppIcon name="graduation-cap" /></span>
                <span class="mastered-label">已掌握</span>
              </div>
              <div v-if="isMastered" class="mastered-desc">
                {{ isReviewMode ? '复习任务完成，已从队列移除' : '拼写已熟练，已从队列移除' }}
              </div>

              <!-- 参数变化 -->
              <div v-if="!isMastered" class="mobile-notif-main">
                <span class="notif-param-label">{{ paramLabel }}</span>
                <span class="notif-param-change" :class="changeClass">{{ formattedChange }}</span>
              </div>

              <!-- 详情网格 -->
              <div v-if="!isMastered" class="mobile-notif-details">
                <div class="detail-row">
                  <span class="detail-label">新值</span>
                  <span class="detail-value">{{ notificationData.new_param_value.toFixed(2) }}</span>
                </div>
                <div class="detail-row">
                  <span class="detail-label">下次复习</span>
                  <span class="detail-value">{{ formattedDate }}</span>
                </div>
                <div v-if="breakdown?.interval !== undefined" class="detail-row">
                  <span class="detail-label">间隔天数</span>
                  <span class="detail-value">{{ breakdown.interval }} 天</span>
                </div>
                <div v-if="breakdown?.repetition !== undefined" class="detail-row">
                  <span class="detail-label">连续记住</span>
                  <span class="detail-value">{{ breakdown.repetition }}</span>
                </div>
              </div>

              <!-- 评分信息 -->
              <div v-if="isReviewMode && breakdown?.remembered" class="mobile-notif-score">
                <div class="score-header">
                  <span class="score-label">回忆评分</span>
                  <span class="score-value">{{ breakdown.score }}</span>
                  <span class="score-time">耗时 {{ (breakdown.elapsed_time ?? 0).toFixed(1) }}s</span>
                </div>
                <div class="score-bar">
                  <div class="bar-fill" :style="{ width: `${getTimePercentage(breakdown.elapsed_time ?? 0)}%`, background: getTimeColor(breakdown.elapsed_time ?? 0) }"></div>
                </div>
              </div>

              <!-- 拼写评分 -->
              <div v-else-if="!isReviewMode && breakdown?.remembered" class="mobile-spelling-scores">
                <div class="spell-item">
                  <span class="spell-name">准确性 (60%)</span>
                  <div class="spell-bar"><div class="bar-fill" :style="{ width: `${(breakdown.accuracy_score ?? 0) * 100}%` }"></div></div>
                </div>
                <div class="spell-item">
                  <span class="spell-name">流畅度 (20%)</span>
                  <div class="spell-bar"><div class="bar-fill" :style="{ width: `${(breakdown.fluency_score ?? 0) * 100}%` }"></div></div>
                </div>
                <div class="spell-item">
                  <span class="spell-name">独立性 (20%)</span>
                  <div class="spell-bar"><div class="bar-fill" :style="{ width: `${(breakdown.independence_score ?? 0) * 100}%` }"></div></div>
                </div>
              </div>

              <!-- 未记住状态 -->
              <div v-else-if="breakdown && !breakdown.remembered" class="mobile-notif-forgot">
                <span class="forgot-icon"><AppIcon name="cross" /></span>
                <span class="forgot-text">未记住</span>
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>

      <!-- 移动端 Lapse 追踪面板 -->
      <Teleport to="body">
        <Transition name="mobile-notif-slide">
          <div v-if="showMobileLapsePanel && lastLapseResult" class="mobile-notif-overlay" @click.self="closeMobileLapse">
            <div class="mobile-lapse-panel notif-lapse">
              <!-- 面板头部 -->
              <div class="mobile-lapse-header">
                <span class="lapse-header-word">{{ lastLapseResult.word }}</span>
                <div class="lapse-header-right">
                  <span class="lapse-result-badge" :class="lastLapseResult.graduated ? 'badge-graduated' : lastLapseResult.remembered ? 'badge-correct' : 'badge-wrong'">
                    {{ lastLapseResult.graduated ? '毕业' : lastLapseResult.remembered ? '记住' : '忘记' }}
                  </span>
                  <button class="notif-close-btn" @click="closeMobileLapse">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <line x1="18" y1="6" x2="6" y2="18"/>
                      <line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </button>
                </div>
              </div>

              <!-- 反应时间 -->
              <div class="mobile-lapse-reaction">
                <div class="reaction-header">
                  <span class="reaction-label">反应时间</span>
                  <span class="reaction-value" :class="lastLapseResult.elapsed_time < 4 ? 'time-fast' : 'time-slow'">
                    {{ lastLapseResult.elapsed_time.toFixed(1) }}s
                  </span>
                </div>
                <div class="reaction-bar-track">
                  <div class="reaction-bar-fill" :style="{ width: `${getReactionPercentage(lastLapseResult.elapsed_time)}%`, background: getTimeColor(lastLapseResult.elapsed_time) }"></div>
                  <div class="reaction-threshold" :style="{ left: '50%' }">
                    <span class="threshold-label">4s</span>
                  </div>
                </div>
                <div class="reaction-hint">
                  {{ lastLapseResult.elapsed_time < 4 ? '快速回忆 → 级别提升' : '回忆较慢 → 级别不变' }}
                </div>
              </div>

              <!-- Gap 级别 -->
              <div class="mobile-lapse-gap">
                <div class="gap-header">
                  <span class="gap-label">间隔级别</span>
                  <span class="gap-value">
                    {{ lastLapseResult.graduated ? '已毕业' : `${Math.min(lastLapseResult.newLevel, 3)} / 4` }}
                  </span>
                </div>
                <div class="gap-steps">
                  <template v-for="(gap, i) in [1, 3, 7, 15]" :key="i">
                    <div
                      class="gap-step"
                      :class="{
                        'step-passed': lastLapseResult.newLevel > i || lastLapseResult.graduated,
                        'step-current': lastLapseResult.newLevel === i && !lastLapseResult.graduated,
                        'step-regressed': !lastLapseResult.remembered && i === 0
                      }"
                    >
                      <div class="step-dot"></div>
                      <span class="step-gap">{{ gap }}</span>
                    </div>
                    <div v-if="i < 3" class="gap-segment" :class="{ 'segment-filled': lastLapseResult.newLevel > i || lastLapseResult.graduated }"></div>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>

    </template>

    <!-- AI 学术助手抽屉（桌面右侧 / 移动底部，面板内容已抽至 AiChatDrawer） -->
    <AiChatDrawer
      :is-mobile="isMobile"
      :expanded="isAIExpanded"
      :current-word="currentWord"
      @close="closeAI"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onBeforeUnmount, watch } from 'vue'
import { useBreakpoint } from '@/shared/composables/useBreakpoint'
import type { Word } from '@/shared/types'
import type { ReviewNotificationData } from '@/shared/api/words'
import { useTimerPause } from '@/shared/composables/useTimerPause'
import { suspendShortcuts, resumeShortcuts } from '@/shared/composables/useKeyboardManager'
import AppIcon from '@/shared/components/controls/Icons.vue'
import { useReviewStore } from '@/features/vocabulary/stores/review'
import ReviewLoadPreview from './ReviewLoadPreview.vue'
import AiChatDrawer from './AiChatDrawer.vue'
import { getTimePercentage, getReactionPercentage, getTimeColor } from './reviewColors'
import { useReviewNotification } from './useReviewNotification'

interface Props {
  notificationData?: ReviewNotificationData | null
  currentWord?: Word | null
}

const props = withDefaults(defineProps<Props>(), {
  notificationData: null,
  currentWord: null
})

// State
const { isMobile } = useBreakpoint()
const isAIExpanded = ref(false)
const isMobileNotifExpanded = ref(false)
const isMobileLapseExpanded = ref(false)

// Composables
const { requestPause, releasePause } = useTimerPause()
const reviewStore = useReviewStore()

const isLapseMode = computed(() => reviewStore.mode === 'mode_lapse')
// 完成状态下按钮栏/键盘已消失，不再叠加对应偏移，让面板落回默认底部
const isSpellingMode = computed(() => !reviewStore.isCompleted && reviewStore.mode === 'mode_spelling')
const hasSecondaryActions = computed(() => !reviewStore.isCompleted && reviewStore.mode === 'mode_review')

// 各模式的面板可见性：
//   mode_review:           通知 ✓  负荷 ✓
//   mode_spelling:         通知 ✓  负荷 ✓
//   mode_lapse:            通知 ✓  负荷 ✓  （通知展示为专属追踪面板）
//   mode_mastered_review:  通知 ✗  负荷 ✗
//   mode_skilled_spelling: 通知 ✗  负荷 ✗
const showNotification = computed(() => {
  const m = reviewStore.mode
  return m === 'mode_review' || m === 'mode_spelling' || m === 'mode_lapse'
})
const showLoadPreview = computed(() => {
  const m = reviewStore.mode
  return m === 'mode_review' || m === 'mode_spelling' || m === 'mode_lapse'
})

// Lapse 追踪数据
const lastLapseResult = computed(() => reviewStore.lastLapseResult)

// 通知派生字段（桌面/移动两套渲染共用，见 useReviewNotification）
const {
  breakdown,
  isReviewMode,
  isMastered,
  paramLabel,
  formattedChange,
  changeClass,
  formattedDate,
  mobileNotifClass,
} = useReviewNotification(computed(() => props.notificationData))

// AI 浮窗开关
const toggleAI = () => {
  isAIExpanded.value = !isAIExpanded.value
}

const closeAI = () => {
  isAIExpanded.value = false
}

// 移动端通知方法
const toggleMobileNotif = () => {
  isMobileNotifExpanded.value = !isMobileNotifExpanded.value
}

const closeMobileNotif = () => {
  isMobileNotifExpanded.value = false
}

// 移动端 Lapse 面板方法
const toggleMobileLapse = () => {
  isMobileLapseExpanded.value = !isMobileLapseExpanded.value
}

const closeMobileLapse = () => {
  isMobileLapseExpanded.value = false
}

const showMobileNotifPanel = computed(() =>
  isMobile.value && isMobileNotifExpanded.value && !!props.notificationData && showNotification.value && !isLapseMode.value
)
const showMobileLapsePanel = computed(() =>
  isMobile.value && isMobileLapseExpanded.value && !!lastLapseResult.value
)

// 遮罩盖住卡片期间暂停计时，并挂起快捷键（避免穿透到背后的卡片）。
// 按遮罩实际是否可见推导，而不是在各个开关里成对调用：断点切换、数据清空、组件卸载都会让遮罩直接消失
let isHoldingPause = false
const holdPause = (hold: boolean) => {
  if (hold === isHoldingPause) return
  isHoldingPause = hold
  if (hold) {
    suspendShortcuts()
    requestPause()
  } else {
    resumeShortcuts()
    releasePause()
  }
}

watch(() => isAIExpanded.value || showMobileNotifPanel.value || showMobileLapsePanel.value, holdPause)
onBeforeUnmount(() => holdPause(false))
</script>

<style scoped>
/* ═══════════════════════════════════════════════════════════════════════════
   Review Right Panel - 学习控制台
   桌面端固定右侧面板，整合通知和AI助手入口
   ═══════════════════════════════════════════════════════════════════════════ */

.review-right-panel {
  position: fixed;
  top: var(--topbar-height);
  right: 0;
  width: 220px;
  height: calc(100vh - var(--topbar-height));
  display: flex;
  flex-direction: column;
  z-index: 150;
  padding: 1rem;
  gap: 1rem;

  /* 纸张纹理背景 */
  background:
    linear-gradient(180deg,
      rgba(255, 253, 247, 0.95) 0%,
      rgba(250, 247, 242, 0.88) 100%
    );

  /* 左侧墨迹边缘 */
  border-left: 1px solid var(--primitive-paper-400);
  box-shadow:
    -2px 0 20px rgba(0, 0, 0, 0.03),
    inset 1px 0 0 rgba(255, 255, 255, 0.5);
}

/* ─────────────────────────────────────────────────────────────────────────────
   墨迹装饰
   ───────────────────────────────────────────────────────────────────────────── */

.panel-ink-decoration {
  position: absolute;
  top: 0;
  left: -1px;
  width: 4px;
  height: 100%;
  pointer-events: none;
  overflow: hidden;
}

.ink-drip {
  position: absolute;
  left: 0;
  width: 3px;
  background: linear-gradient(180deg,
    var(--primitive-copper-400) 0%,
    transparent 100%
  );
  border-radius: 0 0 2px 2px;
  opacity: 0.25;
  animation: inkDrip 10s ease-in-out infinite;
}

.drip-1 {
  top: 15%;
  height: 50px;
  animation-delay: 0s;
}

.drip-2 {
  top: 55%;
  height: 35px;
  animation-delay: 4s;
}

@keyframes inkDrip {
  0%, 100% {
    opacity: 0.2;
    transform: translateY(0) scaleY(1);
  }
  50% {
    opacity: 0.4;
    transform: translateY(15px) scaleY(1.15);
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
   Section 通用样式
   ───────────────────────────────────────────────────────────────────────────── */

.section-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.header-accent {
  width: 3px;
  height: 14px;
  background: var(--gradient-primary);
  border-radius: 2px;
}

.header-title {
  font-family: var(--font-serif);
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--primitive-ink-500);
  letter-spacing: 0.05em;
}

/* ─────────────────────────────────────────────────────────────────────────────
   通知区域
   ───────────────────────────────────────────────────────────────────────────── */

.notification-section {
  flex-shrink: 0;
  min-height: 18rem;
  display: flex;
  flex-direction: column;
}

/* 通知卡片 */
.notification-card {
  background: linear-gradient(145deg,
    rgba(58, 50, 42, 0.92),
    rgba(42, 36, 30, 0.88)
  );
  border-radius: var(--radius-md);
  padding: 1rem;
  color: var(--primitive-paper-100);
  box-shadow:
    0 4px 16px rgba(0, 0, 0, 0.12),
    inset 0 1px 0 rgba(255, 253, 247, 0.06);
  border: 1px solid rgba(255, 253, 247, 0.06);
}

/* 模式色带 */
.notif-review { border-top: 3px solid var(--primitive-copper-400); }
.notif-spelling { border-top: 3px solid var(--primitive-olive-400); }
.notif-lapse { border-top: 3px solid var(--primitive-brick-400); }

/* 已掌握里程碑 — 复用 notif-forgot 的水平布局模式，金色色调 */
.notif-mastered {
  border-top-color: var(--primitive-gold-400);
}

.notif-mastered-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  margin-top: 0.25rem;
  padding: 0.5rem;
  background: rgba(255, 215, 122, 0.12);
  border-radius: var(--radius-sm);
}

.mastered-icon {
  display: inline-flex;
  align-items: center;
  color: #FFD77A;
}

.mastered-icon .icon {
  width: 16px;
  height: 16px;
}

.mastered-label {
  font-size: 0.85rem;
  color: #FFD77A;
  font-weight: 600;
  letter-spacing: 0.3px;
}

.mastered-desc {
  font-size: 0.65rem;
  color: rgba(255, 253, 247, 0.5);
  text-align: center;
  line-height: 1.3;
  margin-top: 0.35rem;
}

.notif-word {
  font-family: var(--font-serif);
  font-size: 1.1rem;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-align: center;
  margin-bottom: 0.5rem;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
}

.notif-param {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.param-label {
  font-size: 0.75rem;
  opacity: 0.8;
}

.param-change {
  font-size: 1.5rem;
  font-weight: 700;
  font-family: var(--font-data);
  letter-spacing: -0.5px;
}

.change--positive {
  color: #7FD17F;
  text-shadow: 0 0 10px rgba(127, 209, 127, 0.3);
}

.change--negative {
  color: #FF9B9B;
  text-shadow: 0 0 10px rgba(255, 155, 155, 0.3);
}

.change--neutral {
  color: #FFD77A;
  text-shadow: 0 0 10px rgba(255, 215, 122, 0.3);
}

/* 详情网格 */
.notif-details {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.35rem 0.5rem;
  font-size: 0.7rem;
}

.detail-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.15rem 0;
}

.detail-label {
  opacity: 0.7;
}

.detail-value {
  font-weight: 600;
  font-family: var(--font-data);
}

/* 评分区域 */
.notif-score-section {
  margin-top: 0.75rem;
}

.score-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.2);
  margin-bottom: 0.75rem;
}

.score-display {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.score-info {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.5rem;
}

.score-label {
  font-size: 0.65rem;
  opacity: 0.7;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.score-value {
  font-size: 1.75rem;
  font-weight: 700;
  font-family: var(--font-data);
  line-height: 1;
}

.score-time {
  font-size: 0.65rem;
  opacity: 0.7;
}

/* 时间刻度 */
.time-scale {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.scale-bar {
  height: 6px;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
  overflow: hidden;
}

.scale-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.4s ease, background 0.3s ease;
}

.scale-labels {
  display: flex;
  justify-content: space-between;
  font-size: 0.6rem;
  opacity: 0.6;
}

/* 拼写评分 */
.spelling-scores {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.spell-score-item {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.spell-score-header {
  display: flex;
  justify-content: space-between;
  font-size: 0.65rem;
}

.spell-score-name {
  font-weight: 500;
}

.spell-score-weight {
  opacity: 0.6;
}

.spell-score-bar {
  height: 5px;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
  overflow: hidden;
}

.spell-bar-fill {
  height: 100%;
  background: var(--gradient-success);
  border-radius: 3px;
  transition: width 0.4s ease;
}

/* 未记住状态 */
.notif-forgot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
  padding: 0.5rem;
  background: rgba(255, 155, 155, 0.15);
  border-radius: var(--radius-sm);
}

.forgot-icon {
  display: inline-flex;
  align-items: center;
  color: #FF9B9B;
}

.forgot-icon .icon {
  width: 14px;
  height: 14px;
}

.forgot-text {
  font-size: 0.8rem;
  color: #FF9B9B;
  font-weight: 500;
}

/* 空状态 */
.notification-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2rem 1rem;
  text-align: center;
}

.empty-illustration {
  position: relative;
  width: 60px;
  height: 40px;
  margin-bottom: 1rem;
}

.empty-book {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 40px;
  height: 8px;
  background: var(--primitive-copper-300);
  border-radius: 2px;
  opacity: 0.5;
}

.empty-quill {
  position: absolute;
  top: 0;
  right: 5px;
  display: inline-flex;
  align-items: center;
  opacity: 0.4;
  animation: quillFloat 3s ease-in-out infinite;
}

.empty-quill .icon {
  width: 18px;
  height: 18px;
}

@keyframes quillFloat {
  0%, 100% { transform: translateY(0) rotate(-15deg); }
  50% { transform: translateY(-4px) rotate(-10deg); }
}

.empty-text {
  font-size: 0.75rem;
  color: var(--primitive-ink-400);
  line-height: 1.5;
  margin: 0;
}

/* ─────────────────────────────────────────────────────────────────────────────
   Lapse 错题追踪面板
   ───────────────────────────────────────────────────────────────────────────── */

.lapse-tracker-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.lapse-tracker-card {
  background: linear-gradient(145deg,
    rgba(58, 50, 42, 0.92),
    rgba(42, 36, 30, 0.88)
  );
  border-radius: var(--radius-md);
  padding: 0.875rem;
  color: var(--primitive-paper-100);
  box-shadow:
    0 4px 16px rgba(0, 0, 0, 0.12),
    inset 0 1px 0 rgba(255, 253, 247, 0.06);
  border: 1px solid rgba(255, 253, 247, 0.06);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

/* 单词名 + 结果 */
.lapse-word-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.lapse-word {
  font-family: var(--font-serif);
  font-size: 1rem;
  font-weight: 600;
  letter-spacing: 0.3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lapse-result-badge {
  font-family: var(--font-ui);
  font-size: 0.65rem;
  font-weight: 600;
  padding: 0.15rem 0.5rem;
  border-radius: var(--radius-full);
  letter-spacing: 0.02em;
  flex-shrink: 0;
}

.badge-correct {
  background: rgba(127, 209, 127, 0.2);
  color: #7FD17F;
}

.badge-wrong {
  background: rgba(255, 155, 155, 0.2);
  color: #FF9B9B;
}

.badge-graduated {
  background: rgba(255, 215, 122, 0.2);
  color: #FFD77A;
}

/* 反应时间 */
.lapse-reaction {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.reaction-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.reaction-label {
  font-size: 0.65rem;
  opacity: 0.6;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  font-family: var(--font-ui);
}

.reaction-value {
  font-size: 1.1rem;
  font-weight: 700;
  font-family: var(--font-data);
  line-height: 1;
}

.time-fast {
  color: #7FD17F;
}

.time-slow {
  color: #FFD77A;
}

.reaction-bar-track {
  height: 6px;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
  overflow: visible;
  position: relative;
}

.reaction-bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), background 0.3s ease;
}

.reaction-threshold {
  position: absolute;
  top: -2px;
  width: 2px;
  height: 10px;
  background: rgba(255, 255, 255, 0.5);
  border-radius: 1px;
  transform: translateX(-50%);
}

.threshold-label {
  position: absolute;
  top: -14px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 0.55rem;
  font-family: var(--font-data);
  opacity: 0.5;
  white-space: nowrap;
}

.reaction-hint {
  font-size: 0.6rem;
  opacity: 0.5;
  font-family: var(--font-ui);
  text-align: center;
}

/* Gap 级别步进条 */
.lapse-gap-progress {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.gap-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.gap-label {
  font-size: 0.65rem;
  opacity: 0.6;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  font-family: var(--font-ui);
}

.gap-value {
  font-size: 0.75rem;
  font-weight: 600;
  font-family: var(--font-data);
}

.gap-steps {
  display: flex;
  align-items: flex-start;
}

.gap-step {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.2rem;
  flex-shrink: 0;
}

.gap-segment {
  flex: 1;
  height: 2px;
  margin-top: 5px; /* dot center: 12px / 2 - line height 2px / 2 = 5px */
  margin-inline: 3px;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 1px;
  transition: background 0.4s ease;
}

.gap-segment.segment-filled {
  background: linear-gradient(90deg, rgba(127, 209, 127, 0.7), rgba(255, 215, 122, 0.7));
}

.step-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.15);
  border: 2px solid rgba(255, 255, 255, 0.2);
  transition: all 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.step-passed .step-dot {
  background: #7FD17F;
  border-color: #7FD17F;
  box-shadow: 0 0 8px rgba(127, 209, 127, 0.4);
}

.step-current .step-dot {
  background: #FFD77A;
  border-color: #FFD77A;
  box-shadow: 0 0 8px rgba(255, 215, 122, 0.4);
  animation: currentPulse 2s ease-in-out infinite;
}

.step-regressed .step-dot {
  background: #FF9B9B;
  border-color: #FF9B9B;
  box-shadow: 0 0 8px rgba(255, 155, 155, 0.4);
}

@keyframes currentPulse {
  0%, 100% { box-shadow: 0 0 6px rgba(255, 215, 122, 0.3); }
  50% { box-shadow: 0 0 12px rgba(255, 215, 122, 0.6); }
}

.step-gap {
  font-size: 0.55rem;
  font-family: var(--font-data);
  opacity: 0.5;
}

.step-passed .step-gap,
.step-current .step-gap {
  opacity: 0.8;
}

/* Lapse 空状态 */
.lapse-tracker-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2rem 1rem;
  text-align: center;
}

.empty-dots {
  display: flex;
  gap: 6px;
  margin-bottom: 1rem;
}

.empty-dots span {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--primitive-paper-400);
  opacity: 0.4;
  animation: emptyDotFloat 2.5s ease-in-out infinite;
}

.empty-dots span:nth-child(1) { animation-delay: 0s; }
.empty-dots span:nth-child(2) { animation-delay: 0.3s; }
.empty-dots span:nth-child(3) { animation-delay: 0.6s; }
.empty-dots span:nth-child(4) { animation-delay: 0.9s; }

@keyframes emptyDotFloat {
  0%, 100% { transform: translateY(0); opacity: 0.3; }
  50% { transform: translateY(-4px); opacity: 0.6; }
}

/* ─────────────────────────────────────────────────────────────────────────────
   AI 助手入口
   ───────────────────────────────────────────────────────────────────────────── */

.ai-section {
  flex-shrink: 0;
  margin-top: auto;
  padding-top: 0.5rem;
  border-top: 1px solid var(--primitive-paper-400);
}

.ai-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem;
  background: linear-gradient(145deg,
    var(--primitive-copper-400),
    var(--primitive-copper-500)
  );
  border: none;
  border-radius: var(--radius-md);
  color: var(--primitive-paper-100);
  cursor: pointer;
  transition: all 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
  box-shadow:
    0 4px 12px rgba(153, 107, 61, 0.25),
    inset 0 1px 0 rgba(255, 255, 255, 0.12);
}

.ai-trigger:hover {
  transform: translateY(-2px);
  box-shadow:
    0 6px 16px rgba(153, 107, 61, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.15);
}

.ai-trigger:active {
  transform: translateY(0);
}

.ai-trigger.is-active {
  background: linear-gradient(145deg,
    var(--primitive-copper-500),
    var(--primitive-gold-600)
  );
}

.ai-trigger-content {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.ai-icon {
  display: inline-flex;
  align-items: center;
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.2));
}

.ai-icon .icon {
  width: 14px;
  height: 14px;
}

.ai-label {
  font-family: var(--font-ui);
  font-size: 0.85rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.ai-word {
  font-size: 0.7rem;
  opacity: 0.8;
  font-style: italic;
  max-width: 60px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-trigger-arrow {
  width: 18px;
  height: 18px;
  opacity: 0.8;
  transition: transform 0.25s ease;
}

.ai-trigger-arrow svg {
  width: 100%;
  height: 100%;
}

.ai-trigger.is-active .ai-trigger-arrow {
  transform: rotate(180deg);
}

/* ─────────────────────────────────────────────────────────────────────────────
   过渡动画
   ───────────────────────────────────────────────────────────────────────────── */

.notification-fade-enter-active {
  animation: notifEnter 0.4s cubic-bezier(0.22, 1, 0.36, 1);
}

.notification-fade-leave-active {
  animation: notifLeave 0.25s ease-out;
}

@keyframes notifEnter {
  from {
    opacity: 0;
    transform: translateY(-10px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes notifLeave {
  to {
    opacity: 0;
    transform: translateY(5px) scale(0.98);
  }
}


/* ─────────────────────────────────────────────────────────────────────────────
   响应式
   ───────────────────────────────────────────────────────────────────────────── */

@media (min-width: 1400px) {
  .review-right-panel {
    width: 260px;
  }
}

@media (max-width: 1200px) {
  .review-right-panel {
    width: 200px;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   移动端样式
   ═══════════════════════════════════════════════════════════════════════════ */

.review-right-panel.is-mobile {
  position: fixed;
  top: auto;
  right: auto;
  /* 定位在按钮栏上方 */
  bottom: calc(var(--button-bar-height-mobile) + env(safe-area-inset-bottom) + 12px);
  left: 12px;
  width: auto;
  height: auto;
  background: transparent;
  border: none;
  box-shadow: none;
  padding: 0;
  z-index: 150;
}

/* 复习模式阶段一：含辅助按钮，按钮栏更高 */
.review-right-panel.is-mobile.has-secondary-actions {
  bottom: calc(var(--button-bar-height-mobile-initial) + env(safe-area-inset-bottom) + 12px);
}

/* 拼写模式：定位在虚拟键盘 + 固定输入框上方 */
.review-right-panel.is-mobile.is-spelling {
  bottom: calc(var(--spelling-keyboard-height, 260px) + var(--spelling-input-height, 0px) + 12px);
}

/* 移动端控制栏 */
.mobile-control-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

/* 通知徽章 */
.mobile-notif-badge {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 0.875rem;
  background: var(--primitive-paper-100);
  border: 1px solid var(--primitive-paper-400);
  border-radius: var(--radius-full);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
  cursor: pointer;
  transition: all 0.25s ease;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.mobile-notif-badge:active {
  transform: scale(0.96);
}

.mobile-notif-badge.badge-positive {
  border-color: var(--primitive-olive-300);
}

.mobile-notif-badge.badge-negative {
  border-color: var(--primitive-brick-300);
}

.mobile-notif-badge.badge-mastered {
  border-color: var(--primitive-gold-400);
}

.badge-mastered-label {
  font-family: var(--font-data);
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--primitive-gold-600);
}

.badge-word {
  font-family: var(--font-serif);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--primitive-ink-700);
  max-width: 80px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge-change {
  font-family: var(--font-data);
  font-size: 0.8rem;
  font-weight: 700;
}

.badge-change.change--positive {
  color: var(--primitive-olive-600);
}

.badge-change.change--negative {
  color: var(--primitive-brick-600);
}

.badge-change.change--neutral {
  color: var(--primitive-gold-600);
}

/* Lapse 模式徽章 */
.mobile-lapse-badge {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 0.875rem;
  background: linear-gradient(145deg,
    rgba(45, 55, 72, 0.95),
    rgba(26, 32, 44, 0.92)
  );
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: var(--radius-full);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
  cursor: pointer;
  transition: all 0.25s ease;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  color: var(--primitive-paper-100);
}

.mobile-lapse-badge:active {
  transform: scale(0.96);
}

.mobile-lapse-badge .badge-word {
  color: var(--primitive-paper-100);
}

.mobile-lapse-badge.badge-correct {
  border-color: rgba(127, 209, 127, 0.3);
}

.mobile-lapse-badge.badge-wrong {
  border-color: rgba(255, 155, 155, 0.3);
}

.mobile-lapse-badge.badge-graduated {
  border-color: rgba(255, 215, 122, 0.3);
}

.lapse-badge-level {
  font-family: var(--font-data);
  font-size: 0.75rem;
  font-weight: 600;
  opacity: 0.8;
}

/* AI 助手按钮 */
.mobile-ai-btn {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.625rem 0.875rem;
  background: linear-gradient(145deg,
    var(--primitive-copper-400),
    var(--primitive-copper-500)
  );
  border: none;
  border-radius: var(--radius-full);
  color: var(--primitive-paper-100);
  box-shadow: 0 4px 16px rgba(153, 107, 61, 0.3);
  cursor: pointer;
  transition: all 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.mobile-ai-btn:active {
  transform: scale(0.96);
}

.mobile-ai-btn.is-active {
  background: linear-gradient(145deg,
    var(--primitive-copper-500),
    var(--primitive-gold-600)
  );
}

.ai-btn-icon {
  display: inline-flex;
  align-items: center;
}

.ai-btn-icon .icon {
  width: 14px;
  height: 14px;
}

.ai-btn-label {
  font-family: var(--font-ui);
  font-size: 0.85rem;
  font-weight: 600;
}

/* ─────────────────────────────────────────────────────────────────────────────
   移动端通知面板
   ───────────────────────────────────────────────────────────────────────────── */

.mobile-notif-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.3);
  backdrop-filter: blur(4px);
  z-index: var(--z-panel);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 1rem;
  padding-bottom: max(1rem, env(safe-area-inset-bottom));
}

.mobile-notif-panel {
  width: 100%;
  max-width: 400px;
  background: linear-gradient(145deg,
    rgba(58, 50, 42, 0.95),
    rgba(42, 36, 30, 0.92)
  );
  border-radius: var(--radius-xl);
  padding: 1.25rem;
  color: var(--primitive-paper-100);
  box-shadow:
    0 10px 40px rgba(0, 0, 0, 0.25),
    inset 0 1px 0 rgba(255, 253, 247, 0.06);
  border: 1px solid rgba(255, 253, 247, 0.06);
}

.mobile-notif-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1rem;
}

.notif-header-word {
  font-family: var(--font-serif);
  font-size: 1.25rem;
  font-weight: 600;
}

.notif-close-btn {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.1);
  border: none;
  border-radius: 50%;
  color: var(--primitive-paper-100);
  cursor: pointer;
}

.notif-close-btn svg {
  width: 18px;
  height: 18px;
}

.mobile-notif-main {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.75rem;
  margin-bottom: 1rem;
}

.notif-param-label {
  font-size: 0.85rem;
  opacity: 0.8;
}

.notif-param-change {
  font-size: 2rem;
  font-weight: 700;
  font-family: var(--font-data);
}

.mobile-notif-details {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
  margin-bottom: 1rem;
}

.detail-row {
  display: flex;
  justify-content: space-between;
  padding: 0.375rem 0;
  font-size: 0.8rem;
}

.detail-label {
  opacity: 0.7;
}

.detail-value {
  font-weight: 600;
  font-family: var(--font-data);
}

.mobile-notif-score {
  padding-top: 0.75rem;
  border-top: 1px solid rgba(255, 255, 255, 0.15);
}

.score-header {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.score-label {
  font-size: 0.7rem;
  opacity: 0.7;
}

.score-value {
  font-size: 1.5rem;
  font-weight: 700;
  font-family: var(--font-data);
}

.score-time {
  font-size: 0.7rem;
  opacity: 0.7;
}

.score-bar {
  height: 6px;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
  overflow: hidden;
}

.score-bar .bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.4s ease, background 0.3s ease;
}

.spell-bar .bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.4s ease;
}

.mobile-spelling-scores {
  padding-top: 0.75rem;
  border-top: 1px solid rgba(255, 255, 255, 0.15);
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.spell-item {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.spell-name {
  font-size: 0.7rem;
  opacity: 0.8;
}

.spell-bar {
  height: 5px;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
  overflow: hidden;
}

.spell-bar .bar-fill {
  background: var(--gradient-success);
}

.mobile-notif-forgot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.75rem;
  background: rgba(255, 155, 155, 0.15);
  border-radius: var(--radius-sm);
}

.forgot-icon {
  display: inline-flex;
  align-items: center;
  color: #FF9B9B;
}

.forgot-icon .icon {
  width: 14px;
  height: 14px;
}

.forgot-text {
  font-size: 0.9rem;
  color: #FF9B9B;
  font-weight: 500;
}

/* ─────────────────────────────────────────────────────────────────────────────
   移动端 Lapse 追踪面板
   ───────────────────────────────────────────────────────────────────────────── */

.mobile-lapse-panel {
  width: 100%;
  max-width: 400px;
  background: linear-gradient(145deg,
    rgba(58, 50, 42, 0.95),
    rgba(42, 36, 30, 0.92)
  );
  border-radius: var(--radius-xl);
  padding: 1.25rem;
  color: var(--primitive-paper-100);
  box-shadow:
    0 10px 40px rgba(0, 0, 0, 0.25),
    inset 0 1px 0 rgba(255, 253, 247, 0.06);
  border: 1px solid rgba(255, 253, 247, 0.06);
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.mobile-lapse-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.lapse-header-word {
  font-family: var(--font-serif);
  font-size: 1.25rem;
  font-weight: 600;
}

.lapse-header-right {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.mobile-lapse-header .lapse-result-badge {
  font-size: 0.75rem;
  padding: 0.2rem 0.6rem;
}

.mobile-lapse-reaction,
.mobile-lapse-gap {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.mobile-lapse-reaction .reaction-value {
  font-size: 1.4rem;
}

.mobile-lapse-reaction .reaction-hint {
  font-size: 0.7rem;
}

.mobile-lapse-gap .step-dot {
  width: 16px;
  height: 16px;
}

.mobile-lapse-gap .gap-segment {
  margin-top: 7px; /* 16px / 2 - 2px / 2 = 7px */
  margin-inline: 4px;
}

.mobile-lapse-gap .step-gap {
  font-size: 0.65rem;
}

/* ─────────────────────────────────────────────────────────────────────────────
   移动端过渡动画
   ───────────────────────────────────────────────────────────────────────────── */

.mobile-notif-slide-enter-active {
  animation: mobileNotifEnter 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

.mobile-notif-slide-leave-active {
  animation: mobileNotifLeave 0.25s ease-in;
}

@keyframes mobileNotifEnter {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes mobileNotifEnter {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.mobile-notif-slide-enter-active .mobile-notif-panel {
  animation: notifPanelEnter 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}

.mobile-notif-slide-leave-active .mobile-notif-panel {
  animation: notifPanelLeave 0.25s ease-in;
}

@keyframes notifPanelEnter {
  from {
    opacity: 0;
    transform: translateY(100%);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes notifPanelLeave {
  to {
    opacity: 0;
    transform: translateY(50%);
  }
}

@keyframes mobileNotifLeave {
  to {
    opacity: 0;
  }
}

/* ─────────────────────────────────────────────────────────────────────────────
   滚动条样式
   ───────────────────────────────────────────────────────────────────────────── */

.scrollbar-thin::-webkit-scrollbar {
  width: 4px;
}

.scrollbar-thin::-webkit-scrollbar-track {
  background: transparent;
}

.scrollbar-thin::-webkit-scrollbar-thumb {
  background: var(--primitive-copper-300);
  border-radius: 2px;
}

.scrollbar-thin::-webkit-scrollbar-thumb:hover {
  background: var(--primitive-copper-400);
}
</style>
