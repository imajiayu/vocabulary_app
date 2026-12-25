import { onMounted, onUnmounted, type Ref } from 'vue'

/**
 * 点击目标之外时触发 handler — 收敛各处手写的 document click 监听。
 *
 * target 为 CSS 选择器（用 `closest` 判定）或元素 ref（用 `contains` 判定）。
 * ref 为 null 时视为"内部"（跳过 handler），与各调用点原 early-return 语义一致。
 * options.enabled 返回 false 时整体跳过，保留各处原有的前置守卫条件。
 */
export function useClickOutside(
  target: Ref<HTMLElement | null> | string,
  handler: (e: MouseEvent) => void,
  options: { enabled?: () => boolean } = {}
) {
  const onClick = (e: MouseEvent) => {
    if (options.enabled && !options.enabled()) return
    const el = e.target as HTMLElement
    const inside = typeof target === 'string'
      ? !!el.closest(target)
      : (target.value ? target.value.contains(el) : true)
    if (!inside) handler(e)
  }

  onMounted(() => document.addEventListener('click', onClick))
  onUnmounted(() => document.removeEventListener('click', onClick))
}
