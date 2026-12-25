/**
 * 会话进度持久化：current_progress 的唯一写入口
 *
 * current_progress 每个用户只有一行，所有更新都只按 user_id 定位，因此：
 * - 写入必须串行，否则先发后到的请求会让索引倒退，或在完成清空后又把进度写回去；
 * - 会话快照没存成功时，这一行仍属于上一场会话，之后的任何写入都会改坏它。
 */
import { api } from '@/shared/api'
import { useAuth } from '@/shared/composables/useAuth'
import type { SaveProgressPayload } from '@/shared/types'
import { reviewLogger as log } from '@/shared/utils/logger'

interface ProgressSession {
  /** 数据库里那一行是否属于本会话（快照已存成功且未清空） */
  ownsRow: boolean
  index: number
  savedIndex: number
  /** 有改动但尚未落库的单词列表 */
  unsavedWordIds: number[] | null
}

export function useReviewProgress() {
  const { session: authSession } = useAuth()

  let current: ProgressSession = { ownsRow: false, index: 0, savedIndex: 0, unsavedWordIds: null }
  let writes: Promise<unknown> = Promise.resolve()

  const enqueue = (write: () => Promise<void>) => {
    writes = writes.then(write).catch(err => log.warn('Failed to persist progress:', err))
  }

  const isDirty = (s: ProgressSession) =>
    s.ownsRow && (s.savedIndex !== s.index || s.unsavedWordIds !== null)

  // 写的是执行那一刻的最新状态：排队期间的多次变化合并成一次；写失败则留待下次一并带上
  const syncRow = async (s: ProgressSession) => {
    if (!isDirty(s)) return
    const { index, unsavedWordIds } = s
    const saved = unsavedWordIds
      ? await api.progress.updateProgressSnapshotDirect(unsavedWordIds, index)
      : await api.progress.updateProgressIndexDirect(index)
    if (!saved) return
    s.savedIndex = index
    if (s.unsavedWordIds === unsavedWordIds) s.unsavedWordIds = null
  }

  /** 新会话：用新快照覆盖那一行 */
  const beginSession = (payload: SaveProgressPayload) => {
    const s: ProgressSession = { ownsRow: false, index: 0, savedIndex: 0, unsavedWordIds: null }
    current = s
    enqueue(async () => {
      s.ownsRow = await api.progress.saveProgressDirect(payload)
    })
  }

  /** 恢复会话：那一行就是本会话的快照 */
  const resumeSession = (index: number) => {
    current = { ownsRow: true, index, savedIndex: index, unsavedWordIds: null }
  }

  /** 推进索引，只增不减 */
  const advanceIndex = (index: number) => {
    const s = current
    if (index <= s.index) return
    s.index = index
    enqueue(() => syncRow(s))
  }

  /** 单词列表变化。删掉已答过的词会让位置前移，此时必须同时传入新索引 */
  const updateSnapshot = (wordIds: number[], index?: number) => {
    const s = current
    s.unsavedWordIds = wordIds
    if (index !== undefined) s.index = index
    enqueue(() => syncRow(s))
  }

  const clearSessionProgress = () => {
    const s = current
    enqueue(async () => {
      if (!s.ownsRow) return
      s.ownsRow = false
      await api.progress.clearProgressDirect()
    })
  }

  /** 等待已发起的写入全部结束 */
  const settled = () => writes

  // 移动端切走后进程可能直接被系统回收，普通请求随之丢失，只有 keepalive 请求能送达
  const flushKeepalive = () => {
    const s = current
    const auth = authSession.value
    if (!isDirty(s) || !auth) return

    const { index, unsavedWordIds } = s
    const request = fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/current_progress?user_id=eq.${auth.user.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${auth.access_token}`,
          'Prefer': 'return=minimal'
        },
        body: JSON.stringify({
          current_index: index,
          ...(unsavedWordIds && { word_ids_snapshot: JSON.stringify(unsavedWordIds) })
        }),
        keepalive: true
      }
    ).catch(err => log.warn('Failed to flush progress:', err))
    writes = Promise.all([writes, request])
  }

  // 单测默认跑在没有 DOM 的 node 环境
  if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushKeepalive()
    })
    window.addEventListener('pagehide', flushKeepalive)
  }

  return {
    beginSession,
    resumeSession,
    advanceIndex,
    updateSnapshot,
    clearSessionProgress,
    settled,
  }
}

export type ReviewProgress = ReturnType<typeof useReviewProgress>
