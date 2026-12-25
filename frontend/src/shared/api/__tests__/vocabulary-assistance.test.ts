import { describe, it, expect, vi, beforeEach } from 'vitest'

const { callAI, cache } = vi.hoisted(() => ({
  callAI: vi.fn(async () => 'AI 回答'),
  cache: { rows: new Map<string, string>() },
}))
vi.mock('@/shared/services/ai', () => ({ callAI }))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'user-1' }))
vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => {
        const filters: string[] = []
        const query = {
          eq: (_column: string, value: string) => { filters.push(value); return query },
          maybeSingle: async () => {
            const response = cache.rows.get(filters.join('/'))
            return { data: response ? { response } : null, error: null }
          },
        }
        return query
      },
      upsert: async (row: { word: string; prompt_type: string; response: string }) => {
        cache.rows.set(`${row.word}/${row.prompt_type}`, row.response)
        return { error: null }
      },
    }),
  },
}))

import { VocabularyAssistanceApi } from '../vocabulary-assistance'

const history = [
  { role: 'user' as const, content: '如何用这个词造句？' },
  { role: 'assistant' as const, content: '例句一；例句二' },
]
const historySent = () => (callAI.mock.calls[0] as unknown[])[2]

describe('VocabularyAssistanceApi.sendMessage', () => {
  beforeEach(() => {
    callAI.mockClear()
    cache.rows.clear()
  })

  it.each([
    '这个例句里为什么用过去式？',
    'affect 和 effect 有什么区别？',
    '再举几个正式场合的用法',
    '怎么记住它的拼写？',
  ])('自由提问「%s」不读写共享缓存，并带上对话历史', async (message) => {
    for (const type of ['collocation', 'sentence', 'memory', 'synonym_antonym']) {
      cache.rows.set(`affect/${type}`, '按钮的标准答案')
    }
    const before = new Map(cache.rows)
    const { response } = await VocabularyAssistanceApi.sendMessage({ message, word: 'affect', history })
    expect(response).toBe('AI 回答')
    expect(historySent()).toEqual(history)
    expect(cache.rows).toEqual(before)
  })

  it('快捷按钮命中缓存时不请求模型', async () => {
    cache.rows.set('affect/sentence', '缓存的例句')
    const { response } = await VocabularyAssistanceApi.sendMessage({ message: '如何用这个词造句？', word: 'Affect' })
    expect(response).toBe('缓存的例句')
    expect(callAI).not.toHaveBeenCalled()
  })

  it('快捷按钮的回答会写入共享缓存，因此不带个人对话历史', async () => {
    await VocabularyAssistanceApi.sendMessage({ message: '有什么好的记忆方法？', word: 'affect', history })
    expect(historySent()).toEqual([])
    expect(cache.rows.get('affect/memory')).toBe('AI 回答')
  })
})
