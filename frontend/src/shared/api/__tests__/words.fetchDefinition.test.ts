import { beforeEach, expect, it, vi } from 'vitest'

let row: Record<string, unknown>
let updates: unknown[]
let whileFetching: () => void

vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    functions: {
      invoke: async () => {
        whileFetching()
        return { data: { success: true, definition: { definitions: ['n. 抓取的释义'], examples: [] } }, error: null }
      },
    },
    from: (table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        range: () => builder,
        in: () => builder,
        update: (patch: Record<string, unknown>) => { updates.push(patch); Object.assign(row, patch); return builder },
        single: async () => ({ data: { ...row }, error: null }),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: table === 'words' ? [{ ...row }] : [], error: null, count: 0 }).then(resolve),
      }
      return builder
    },
  },
}))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))

import { WordsApi } from '../words'

beforeEach(() => {
  row = { id: 1, word: 'apple', source: 'IELTS', definition: '{}' }
  updates = []
  whileFetching = () => {}
})

it('抓取期间没人改过时写入释义', async () => {
  const word = await WordsApi.fetchDefinition(1, 'en')
  expect(updates).toHaveLength(1)
  expect(word.definition.definitions).toEqual(['n. 抓取的释义'])
})

it('抓取期间用户手动保存了释义，则保留用户的，不覆盖', async () => {
  whileFetching = () => { row.definition = JSON.stringify({ definitions: ['我写的释义'] }) }
  const word = await WordsApi.fetchDefinition(1, 'en')
  expect(updates).toHaveLength(0)
  expect(word.definition.definitions).toEqual(['我写的释义'])
})
