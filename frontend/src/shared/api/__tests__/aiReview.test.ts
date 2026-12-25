import { describe, it, expect, vi, beforeEach } from 'vitest'

/** 模拟 PostgREST：单次最多返回 1000 行 */
const MAX_ROWS = 1000
let tables: Record<string, Record<string, unknown>[]> = {}

vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    from: (table: string) => {
      let rows = tables[table] ?? []
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => { rows = rows.filter(r => r[column] === value); return builder },
        gte: (column: string, value: string) => { rows = rows.filter(r => (r[column] as string) >= value); return builder },
        lte: (column: string, value: string) => { rows = rows.filter(r => (r[column] as string) <= value); return builder },
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: rows.slice(0, MAX_ROWS), error: null }).then(resolve),
      }
      return builder
    },
  },
}))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))

import { AiReviewApi } from '../aiReview'

beforeEach(() => {
  const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)
  const base = { user_id: 'u1', source: 'IELTS' }
  tables = {
    review_history: days.flatMap(day =>
      Array.from({ length: 100 }, () => ({ ...base, reviewed_at: `${day}T08:00:00+00:00` }))),
    stats_daily_activity: [
      ...days.map(date => ({ ...base, date })),
      { user_id: 'u1', source: 'UK', date: '2026-12-01' },
      { user_id: 'u2', source: 'IELTS', date: '2026-12-02' },
    ],
  }
})

describe('AiReviewApi.listHistoryDates', () => {
  it('区间内记录超过 1000 条时，日期也不缺', async () => {
    expect(await AiReviewApi.listHistoryDates('2026-11-01', '2026-11-30', 'IELTS')).toHaveLength(30)
  })

  it('只返回当前账号、当前来源、区间内的日期', async () => {
    expect(await AiReviewApi.listHistoryDates('2026-11-29', '2026-12-31', 'IELTS'))
      .toEqual(['2026-11-29', '2026-11-30'])
  })
})
