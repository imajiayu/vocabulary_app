/**
 * 云端同步调度：输入防抖、失败退避重试、网络恢复或切到后台时立即执行。
 *
 * task 每次被调用时应把当时所有未完成的工作（加载 + 写入）做完，做不完就抛错，由这里安排下一次。
 * 组件卸载后若仍有未保存内容，会继续重试到成功为止。
 */

import { onScopeDispose } from 'vue'
import { useAuth } from '@/shared/composables/useAuth'
import { useToast } from '@/shared/composables/useToast'
import { logger } from '@/shared/utils/logger'

const DEBOUNCE_MS = 800
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 60_000
/** 单次失败多半是网络抖动，连续失败到这个次数才打扰用户 */
const FAILURES_BEFORE_NOTICE = 2

interface RetryingSyncOptions {
  /** 提示文案中的主语，如「练习记录」 */
  label: string
  hasUnsaved: () => boolean
}

export function useRetryingSync(task: () => Promise<void>, { label, hasUnsaved }: RetryingSyncOptions) {
  const toast = useToast()
  const { currentUser } = useAuth()
  const ownerId = currentUser.value?.id

  let timer: ReturnType<typeof setTimeout> | undefined
  let queued = false
  let running = false
  let disposed = false
  let failures = 0

  function arm(delay: number) {
    clearTimeout(timer)
    timer = setTimeout(run, delay)
  }

  /** 防抖后执行。正在执行时由收尾逻辑补跑；退避等待中则保持原定的重试时间 */
  function request() {
    queued = true
    if (!running && failures === 0) arm(DEBOUNCE_MS)
  }

  /** 立即执行一次；失败不会 reject，已自动转入重试 */
  function flush(): Promise<void> {
    queued = true
    return run()
  }

  async function run(): Promise<void> {
    clearTimeout(timer)
    if (running || !queued) return
    // 其他标签页可能已切换账号，继续重试会把上一个账号的内容写进当前账号
    if (currentUser.value && currentUser.value.id !== ownerId) return stop()

    running = true
    queued = false
    try {
      await task()
      if (failures >= FAILURES_BEFORE_NOTICE) toast.success(`${label}已同步`)
      failures = 0
    } catch (error) {
      logger.warn(`${label}同步失败`, error)
      queued = true
      failures++
      if (failures === FAILURES_BEFORE_NOTICE) {
        toast.warning(hasUnsaved()
          ? `${label}未同步到云端，正在自动重试，请先不要关闭页面`
          : `${label}加载失败，正在自动重试`)
      }
    }
    running = false

    if (disposed && !hasUnsaved()) return stop()
    if (!queued) return
    if (failures > 0) arm(Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS))
    else arm(document.hidden ? 0 : DEBOUNCE_MS)
  }

  function onVisibilityChange() {
    if (document.hidden) void run()
  }

  function stop() {
    clearTimeout(timer)
    window.removeEventListener('online', run)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }

  window.addEventListener('online', run)
  document.addEventListener('visibilitychange', onVisibilityChange)

  onScopeDispose(() => {
    disposed = true
    if (hasUnsaved()) void run()
    else if (!running) stop()
  })

  return { request, flush }
}
