import { onScopeDispose, watch } from 'vue'
import { lockScroll, unlockScroll } from '@/shared/utils/scrollLock'
import { resumeShortcuts, suspendShortcuts } from './useKeyboardManager'

/**
 * 覆盖层打开期间锁定背景滚动并挂起页面快捷键；
 * 关闭或组件卸载（如浏览器后退）时释放。
 */
export function useOverlayLock(isOpen: () => boolean) {
  let held = false
  const sync = (open: boolean) => {
    if (open === held) return
    held = open
    if (open) {
      lockScroll()
      suspendShortcuts()
    } else {
      unlockScroll()
      resumeShortcuts()
    }
  }
  watch(isOpen, sync, { immediate: true })
  onScopeDispose(() => sync(false))
}
