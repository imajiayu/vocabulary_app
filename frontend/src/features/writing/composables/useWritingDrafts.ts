/**
 * 未提交文本的自动保存（大纲 / 初稿 / 修改稿）
 *
 * 每次编辑同步写 localStorage，再节流写库。页面关闭时发出的请求不保证能完成，
 * 所以本地那份才是防丢的依据；写库只为换设备能接着写。
 * 写库成功后本地那份随即删除 —— 本地还有草稿，就说明有内容没同步上去。
 */
import { onScopeDispose } from 'vue'
import type { UpdateSessionPayload, WritingSession } from '@/shared/types/writing'
import { logger } from '@/shared/utils/logger'

const draftLogger = logger.create('WritingDrafts')

export const DRAFT_FIELDS = ['outline', 'draft_content', 'final_content'] as const
export type DraftField = (typeof DRAFT_FIELDS)[number]

const SYNC_INTERVAL_MS = 8_000

interface LocalDraft {
  text: string
  updatedAt: string
  /**
   * 本机已知比 text 旧的库内容：编辑时库里的值，以及最近一次发出（可能没收到回执）的值。
   * writing_sessions 没有更新时间列，靠它判断哪边新：库里的值不在其中，说明别的设备写过。
   */
  base: string
  sent?: string
}

export interface RestoredDraft {
  /** 应当显示的文本；两边都没有内容时为 null */
  text: string | null
  /** 本机和别的设备都改过、无法判断取舍时，本机的那一份 */
  conflict: { text: string; updatedAt: string } | null
}

const storageKey = (sessionId: number, field: DraftField) => `writing.draft.${sessionId}.${field}`

export function useWritingDrafts(
  save: (sessionId: number, payload: UpdateSessionPayload) => Promise<unknown>
) {
  /** 尚未确认写进库的草稿。localStorage 是它的镜像，写不进去（配额满）时仍能照常写库 */
  const pending = new Map<string, { sessionId: number; field: DraftField; draft: LocalDraft }>()
  let timer: ReturnType<typeof setTimeout> | null = null

  function readLocal(key: string): LocalDraft | null {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  }

  function remove(key: string) {
    pending.delete(key)
    localStorage.removeItem(key)
  }

  function schedule() {
    timer ??= setTimeout(() => void flush(), SYNC_INTERVAL_MS)
  }

  /** 记录一次编辑；saved 是目前已知的库内容 */
  function edit(sessionId: number, field: DraftField, text: string, saved: string | null) {
    const key = storageKey(sessionId, field)
    const draft: LocalDraft = {
      text,
      updatedAt: new Date().toISOString(),
      base: saved ?? '',
      sent: pending.get(key)?.draft.sent,
    }
    pending.set(key, { sessionId, field, draft })
    try {
      localStorage.setItem(key, JSON.stringify(draft))
    } catch (e) {
      draftLogger.warn('草稿写入本地失败:', e)
    }
    schedule()
  }

  /** 立即写库。失败的留在 pending 里，下次编辑、切换会话或页面转入后台时再写 */
  async function flush() {
    if (timer) clearTimeout(timer)
    timer = null
    await Promise.all([...pending.values()].map(async ({ sessionId, field, draft }) => {
      draft.sent = draft.text
      try {
        await save(sessionId, { [field]: draft.text })
      } catch (e) {
        draftLogger.warn('草稿写库失败，保留本地副本:', e)
      }
    }))
  }

  /** 库里已写入 payload：内容一致的本地草稿不再需要（自动保存和提交都走这里） */
  function settle(sessionId: number, payload: UpdateSessionPayload) {
    for (const field of DRAFT_FIELDS) {
      const key = storageKey(sessionId, field)
      if (field in payload && pending.get(key)?.draft.text === payload[field]) remove(key)
    }
  }

  /** 打开会话时在本地草稿与库内容之间取较新的一份 */
  function restore(session: WritingSession, field: DraftField): RestoredDraft {
    const key = storageKey(session.id, field)
    const saved = session[field]
    const draft = pending.get(key)?.draft ?? readLocal(key)
    if (!draft) return { text: saved, conflict: null }

    if (draft.text === (saved ?? '')) {
      remove(key)
      return { text: saved, conflict: null }
    }
    if (saved === draft.sent || (saved ?? '') === draft.base) {
      pending.set(key, { sessionId: session.id, field, draft })
      schedule()
      return { text: draft.text, conflict: null }
    }
    return { text: saved, conflict: draft }
  }

  /** 会话已删除：它的草稿不再有去处 */
  function discard(sessionId: number) {
    for (const field of DRAFT_FIELDS) remove(storageKey(sessionId, field))
  }

  const flushWhenHidden = () => {
    if (document.visibilityState === 'hidden') void flush()
  }
  document.addEventListener('visibilitychange', flushWhenHidden)
  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', flushWhenHidden)
    void flush()
  })

  return { edit, flush, settle, restore, discard }
}
