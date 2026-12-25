/**
 * 复习反馈面板的反应时间取色 / 百分比映射
 *
 * 从 ReviewRightPanel.vue 抽出：通知卡片、lapse 追踪、移动端面板三处共用，
 * 经 inline :style 绑定（background / width）。颜色刻度保持原值不变。
 */

/** 反应/耗时进度条百分比：0~8s 线性映射到 0~100%，封顶 100 */
export function getTimePercentage(time: number): number {
  return Math.min((time / 8) * 100, 100)
}

/** lapse 反应时间进度条百分比（与 getTimePercentage 同口径） */
export const getReactionPercentage = getTimePercentage

/** 反应时间 → 语义色（绿=快 → 红=慢），用于进度条填充背景 */
export function getTimeColor(time: number): string {
  if (time < 2) return '#7FD17F'
  if (time < 3) return '#B0D87F'
  if (time < 4) return '#FFD77A'
  if (time < 5.5) return '#FFB27A'
  return '#FF9B9B'
}
