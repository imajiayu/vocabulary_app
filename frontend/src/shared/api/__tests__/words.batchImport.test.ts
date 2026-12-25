import { describe, it, expect, vi, beforeEach } from 'vitest'

// 仅 mock batchImportWordsDirect 依赖的外部副作用（supabase 直连 + 当前用户），
// 负荷均衡 findOptimalDay / addDays 保持真实，验证真实分散逻辑。
let capturedRows: Array<Record<string, unknown>> = []
let upsertOptions: Record<string, unknown> | undefined
/** 库里已有的词（任意来源） */
let existingWords: string[] = []
/** 每次查重请求带的词数 */
let lookupSizes: number[] = []

vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          filter: (_column: string, _operator: string, list: string) => {
            // PostgREST 带引号列表的转义规则与 JSON 字符串一致
            const words = JSON.parse(`[${list.slice(1, -1)}]`) as string[]
            lookupSizes.push(words.length)
            const data = words.filter(w => existingWords.includes(w)).map(word => ({ word }))
            return Promise.resolve({ data, error: null })
          },
        }),
      }),
      upsert: (rows: Array<Record<string, unknown>>, options: Record<string, unknown>) => {
        capturedRows = rows
        upsertOptions = options
        return { select: () => Promise.resolve({ data: rows, error: null }) }
      },
    }),
  },
}))

vi.mock('@/shared/composables/useAuth', () => ({
  getCurrentUserId: () => 'test-user',
}))

import { WordsApi } from '../words'
import type { ImportLoadBalanceParams } from '../words'
import { addDays, getUtcToday } from '@/shared/utils/date'

beforeEach(() => {
  capturedRows = []
  upsertOptions = undefined
  existingWords = []
  lookupSizes = []
})

describe('batchImportWordsDirect 负荷数组膨胀回归（计划 1.3）', () => {
  it('扩容只做一次：结束后 loadsWithToday.length === ceil(N/limit) + 原长度，不随词数膨胀', async () => {
    const N = 1000
    const dailyLimit = 50
    const words = Array.from({ length: N }, (_, i) => `word${i}`)
    const lbParams: ImportLoadBalanceParams = {
      dailyLimit,
      loadsWithToday: [], // 原长度 0
    }

    await WordsApi.batchImportWordsDirect(words, 'test-source', lbParams)

    const expectedLen = Math.ceil(N / dailyLimit) + 0 // = 20
    expect(lbParams.loadsWithToday.length).toBe(expectedLen)
    // 修复前此处会膨胀到约 N * ceil(N/limit) ≈ 20000，远大于 expectedLen
    expect(lbParams.loadsWithToday.length).toBeLessThan(100)
  })

  it('保留已有负荷的原始长度：原长度 5 时结果为 ceil(N/limit) + 5', async () => {
    const N = 300
    const dailyLimit = 50
    const words = Array.from({ length: N }, (_, i) => `w${i}`)
    const original = [10, 10, 10, 10, 10] // 原长度 5，已有负荷
    const lbParams: ImportLoadBalanceParams = {
      dailyLimit,
      loadsWithToday: [...original],
    }

    await WordsApi.batchImportWordsDirect(words, 'test-source', lbParams)

    expect(lbParams.loadsWithToday.length).toBe(Math.ceil(N / dailyLimit) + original.length)
  })

  it('每行都被分配了 next_review（分散到未来）', async () => {
    const words = ['a', 'b', 'c', 'd']
    const lbParams: ImportLoadBalanceParams = { dailyLimit: 2, loadsWithToday: [] }
    await WordsApi.batchImportWordsDirect(words, 'src', lbParams)
    expect(capturedRows).toHaveLength(4)
    for (const row of capturedRows) {
      expect(typeof row.next_review).toBe('string')
      expect(row.next_review).toBeTruthy()
    }
  })
})

describe('batchImportWordsDirect 与已有词', () => {
  it('冲突目标与唯一约束 unique_word_per_user (word, user_id) 完全一致', async () => {
    await WordsApi.batchImportWordsDirect(['apple'], 'src')
    expect(upsertOptions).toEqual({ onConflict: 'word,user_id', ignoreDuplicates: true })
  })

  it('已存在的词不占每日名额，新词从今天起连续排期', async () => {
    existingWords = Array.from({ length: 800 }, (_, i) => `old${i}`)
    const fresh = Array.from({ length: 200 }, (_, i) => `new${i}`)
    const lbParams: ImportLoadBalanceParams = { dailyLimit: 50, loadsWithToday: Array(90).fill(0) }

    const result = await WordsApi.batchImportWordsDirect([...existingWords, ...fresh], 'src', lbParams)

    expect(capturedRows.map(r => r.word)).toEqual(fresh)
    const today = getUtcToday()
    expect([...new Set(capturedRows.map(r => r.next_review))].sort())
      .toEqual([0, 1, 2, 3].map(d => addDays(today, d)))
    expect(result).toMatchObject({ success_count: 200, failed_count: 800, total: 1000 })
    expect(result.failed_words).toEqual(existingWords)
  })

  it('查重请求分组发送，不把整份词表拼进一个 URL', async () => {
    await WordsApi.batchImportWordsDirect(Array.from({ length: 450 }, (_, i) => `w${i}`), 'src')
    expect(Math.max(...lookupSizes)).toBeLessThanOrEqual(200)
    expect(lookupSizes.reduce((a, b) => a + b, 0)).toBe(450)
  })

  it('带引号、逗号的行也能正确查重', async () => {
    existingWords = ['say "hi", then', 'back\\slash']
    const result = await WordsApi.batchImportWordsDirect([...existingWords, 'new'], 'src')
    expect(result.failed_words).toEqual(existingWords)
  })

  it('全部已存在时不发插入请求', async () => {
    existingWords = ['apple', 'pear']
    const result = await WordsApi.batchImportWordsDirect(['Apple', 'pear '], 'src')
    expect(upsertOptions).toBeUndefined()
    expect(result).toMatchObject({ success_count: 0, failed_count: 2, inserted_words: [] })
  })
})
