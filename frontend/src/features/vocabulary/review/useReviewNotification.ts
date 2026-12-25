/**
 * 复习反馈通知的派生字段 — 桌面 NotificationCard 与移动 MobileReviewBar 共用
 *
 * 从 ReviewRightPanel.vue 抽出：两套渲染（桌面/移动）此前各算一遍这些 computed，
 * 收敛到此避免漂移。纯派生自 notificationData，无副作用。
 */
import { computed, type ComputedRef } from 'vue'
import type { ReviewBreakdown, SpellingBreakdown } from '@/shared/types'
import type { ReviewNotificationData } from '@/shared/api/words'

export function useReviewNotification(
  notificationData: ComputedRef<ReviewNotificationData | null | undefined>
) {
  // 模板按 param_type 分别访问 review/spelling 字段，合并为 Partial 联合以便安全访问
  const breakdown = computed(() =>
    notificationData.value?.breakdown as Partial<ReviewBreakdown & SpellingBreakdown> | undefined
  )
  const isReviewMode = computed(() => notificationData.value?.param_type === 'ease_factor')
  const isMastered = computed(() => !!notificationData.value?.mastered)

  const paramLabel = computed(() =>
    notificationData.value?.param_type === 'ease_factor' ? '难度系数' : '拼写强度'
  )

  const formattedChange = computed(() => {
    if (!notificationData.value) return ''
    const sign = notificationData.value.param_change > 0 ? '+' : ''
    return `${sign}${notificationData.value.param_change.toFixed(2)}`
  })

  const changeClass = computed(() => {
    if (!notificationData.value) return ''
    const change = notificationData.value.param_change
    const newValue = notificationData.value.new_param_value
    const paramType = notificationData.value.param_type

    if (change === 0) {
      const isAtMax = paramType === 'spell_strength' ? newValue >= 5 : newValue >= 3.0
      return isAtMax ? 'change--positive' : 'change--neutral'
    }
    return change > 0 ? 'change--positive' : 'change--negative'
  })

  const formattedDate = computed(() => {
    if (!notificationData.value) return ''
    try {
      const date = new Date(notificationData.value.next_review_date)
      return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
    } catch {
      return notificationData.value.next_review_date
    }
  })

  // 移动端通知徽章正负色
  const mobileNotifClass = computed(() => {
    if (!notificationData.value) return ''
    return notificationData.value.param_change >= 0 ? 'badge-positive' : 'badge-negative'
  })

  return {
    breakdown,
    isReviewMode,
    isMastered,
    paramLabel,
    formattedChange,
    changeClass,
    formattedDate,
    mobileNotifClass,
  }
}
