// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { reactive } from 'vue'
import type { Word } from '@/shared/types'
import * as wordsCache from '../wordsCache'
import { createFakeIndexedDb } from './fakeIndexedDb'

const T0 = '2026-12-01T00:00:00+00:00'
const T1 = '2026-12-02T00:00:00+00:00'
const word = (id: number, updated_at = T0, extra: Partial<Word> = {}) =>
  ({ id, word: `w${id}`, updated_at, definition: { definitions: ['x'] }, ...extra }) as Word

beforeEach(() => { vi.stubGlobal('indexedDB', createFakeIndexedDb()) })
afterEach(() => { vi.unstubAllGlobals() })

describe('wordsCache', () => {
  it('按账号隔离，完整保存后可读回', async () => {
    await wordsCache.save('u1', [word(2), word(1)], T0)
    expect(await wordsCache.load('u1')).toEqual({ words: [word(1), word(2)], syncedMaxUpdatedAt: T0 })
    expect(await wordsCache.load('u2')).toBeNull()
  })

  it('本地改词、删词不推进同步水位', async () => {
    await wordsCache.save('u1', [word(1), word(2)], T0)
    await wordsCache.upsertWords('u1', [word(2, T1)])
    await wordsCache.deleteWords('u1', [1])
    expect(await wordsCache.load('u1')).toEqual({ words: [word(2, T1)], syncedMaxUpdatedAt: T0 })
  })

  it('增量同步写入时水位随之推进', async () => {
    await wordsCache.save('u1', [word(1)], T0)
    await wordsCache.upsertWords('u1', [word(1, T1)], T1)
    expect((await wordsCache.load('u1'))?.syncedMaxUpdatedAt).toBe(T1)
  })

  it('没有完整缓存时单词写入不会造出残缺缓存', async () => {
    await wordsCache.upsertWords('u1', [word(1)])
    expect(await wordsCache.load('u1')).toBeNull()
  })

  it('可直接保存响应式对象', async () => {
    const proxied = reactive(word(1))
    await wordsCache.save('u1', [{ ...proxied } as Word], T0)
    expect((await wordsCache.load('u1'))?.words).toEqual([word(1)])
  })

  it('并发写入按调用顺序生效', async () => {
    await wordsCache.save('u1', [word(1)], T0)
    void wordsCache.upsertWords('u1', [word(1, T0, { lapse: 1 })])
    void wordsCache.upsertWords('u1', [word(1, T0, { lapse: 2 })])
    expect((await wordsCache.load('u1'))?.words[0].lapse).toBe(2)
  })

  it('IndexedDB 不可用时静默退化为无缓存', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('SecurityError') } })
    await wordsCache.save('u1', [word(1)], T0)
    await wordsCache.upsertWords('u1', [word(1)])
    await wordsCache.deleteWords('u1', [1])
    expect(await wordsCache.load('u1')).toBeNull()
  })

  it('读取时清掉旧版 localStorage 缓存，不动其它键', async () => {
    localStorage.setItem('words.cache.u1', '{}')
    localStorage.setItem('activeTab', 'words')
    sessionStorage.setItem('words.cache.skip-session', '1')
    await wordsCache.load('u1')
    expect(localStorage.getItem('words.cache.u1')).toBeNull()
    expect(sessionStorage.getItem('words.cache.skip-session')).toBeNull()
    expect(localStorage.getItem('activeTab')).toBe('words')
  })
})

describe('isInSync', () => {
  it('词数不同或本地时间落后都算未同步', () => {
    expect(wordsCache.isInSync({ count: 1, maxUpdatedAt: T1 }, { count: 2, maxUpdatedAt: T1 })).toBe(false)
    expect(wordsCache.isInSync({ count: 2, maxUpdatedAt: T0 }, { count: 2, maxUpdatedAt: T1 })).toBe(false)
    expect(wordsCache.isInSync({ count: 0, maxUpdatedAt: null }, { count: 0, maxUpdatedAt: null })).toBe(true)
  })

  it('刚删掉最近更新的词，远端时间变小仍算同步', () => {
    expect(wordsCache.isInSync({ count: 2, maxUpdatedAt: T1 }, { count: 2, maxUpdatedAt: T0 })).toBe(true)
  })
})
