import { describe, it, expect, vi, beforeEach } from 'vitest'

interface Call { table: string; selectOptions?: { count?: string }; ids: number[]; ordered: boolean }
let calls: Call[] = []

// 只实现本文件用到的链式方法；await 时按 .in() 收到的 id 返回行
vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const call: Call = { table, ids: [], ordered: false }
      const builder = {
        select: (_columns?: string, options?: { count?: string }) => { call.selectOptions = options; return builder },
        update: () => builder,
        eq: () => builder,
        gt: () => { call.ids = [1, 2]; return builder },
        order: () => { call.ordered = true; return builder },
        range: () => builder,
        in: (_column: string, ids: number[]) => { call.ids = ids; return builder },
        then: (resolve: (value: unknown) => unknown) => {
          calls.push(call)
          const data = call.ids.map(id => table === 'words_relations'
            ? { word_id: id, relation_type: 'synonym', confidence: 1, related_word: { id: id + 10000, word: `r${id}` } }
            : { id, word: `w${id}`, definition: '{}', updated_at: '2026-12-01T00:00:00+00:00' })
          return Promise.resolve({ data, error: null, count: call.selectOptions?.count ? 2500 : null }).then(resolve)
        },
      }
      return builder
    },
  },
}))

vi.mock('@/shared/composables/useAuth', () => ({
  getCurrentUserId: () => 'test-user',
}))

import { WordsApi } from '../words'

const ids = Array.from({ length: 900 }, (_, i) => i + 1)

beforeEach(() => { calls = [] })

describe('长 id 列表按组请求', () => {
  it('batchUpdateDirect 分组更新并合并返回行', async () => {
    const updated = await WordsApi.batchUpdateDirect(ids, { stop_review: 1 })
    expect(Math.max(...calls.map(c => c.ids.length))).toBeLessThanOrEqual(200)
    expect(updated.map(w => w.id)).toEqual(ids)
  })

  it('关联词按组查询，且分页带稳定排序', async () => {
    const words = await WordsApi.getWordsByIdsDirect(ids)
    const relationCalls = calls.filter(c => c.table === 'words_relations')
    expect(Math.max(...relationCalls.map(c => c.ids.length))).toBeLessThanOrEqual(200)
    expect(relationCalls.every(c => c.ordered)).toBe(true)
    expect(words).toHaveLength(900)
    expect(words.every(w => w.related_words?.[0]?.word === `r${w.id}`)).toBe(true)
  })
})

describe('词库加载', () => {
  it('只有首页请求总数', async () => {
    expect((await WordsApi.getWordsPaginatedDirect(1000, 0)).total).toBe(2500)
    expect((await WordsApi.getWordsPaginatedDirect(1000, 1000)).total).toBeNull()
  })

  it('增量拉取不附带关联词查询', async () => {
    const words = await WordsApi.getWordsSinceDirect('2026-01-01T00:00:00+00:00')
    expect(words.map(w => w.id)).toEqual([1, 2])
    expect(calls.map(c => c.table)).toEqual(['words'])
  })
})
