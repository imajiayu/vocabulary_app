import { describe, it, expect, vi, beforeEach } from 'vitest'

const responses = vi.hoisted(() => ({
  progress: {} as { data?: unknown; error: unknown },
  words: {} as { data?: unknown; error: unknown },
}))

vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const response = table === 'words' ? responses.words : responses.progress
      const query: Record<string, unknown> = {
        then: (resolve: (value: unknown) => void) => resolve(response),
        single: async () => response,
      }
      for (const method of ['select', 'eq', 'in', 'gt', 'update']) query[method] = () => query
      return query
    },
  },
}))
vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({}),
  getCurrentUserId: () => 'user-1',
}))

import { ProgressApi } from '../progress'

describe('ProgressApi.getRestoreDataDirect — 错题模式', () => {
  beforeEach(() => {
    responses.progress = {
      data: { mode: 'mode_lapse', source: 'IELTS', shuffle: false, word_ids_snapshot: '[1,2]', current_index: 0 },
      error: null,
    }
  })

  it('查询剩余错题失败时抛出，不当成「没有进度」', async () => {
    responses.words = { error: { message: 'timeout' } }
    await expect(ProgressApi.getRestoreDataDirect()).rejects.toThrow('timeout')
  })

  it('去掉已完成的错题，其余保持原来的顺序', async () => {
    responses.progress = {
      data: { mode: 'mode_lapse', source: 'IELTS', shuffle: true, word_ids_snapshot: '[9,2,7,5]', current_index: 0 },
      error: null,
    }
    responses.words = { data: [{ id: 2 }, { id: 5 }, { id: 9 }], error: null }
    expect((await ProgressApi.getRestoreDataDirect())?.progress.word_ids).toEqual([9, 2, 5])
  })

  it('错题已全部清除时返回 null', async () => {
    responses.words = { data: [], error: null }
    expect(await ProgressApi.getRestoreDataDirect()).toBeNull()
  })
})
