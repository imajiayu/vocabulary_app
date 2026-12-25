// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import type { Word } from '@/shared/types'

/**
 * 用一行内存数据模拟 current_progress（每个用户只有一行，所有更新都只按 user_id 定位），
 * 断言的是「会话结束后数据库里剩下什么」，而不是某个函数被调了几次。
 */
interface Row {
  mode: string
  source: string
  shuffle: boolean
  ids: number[]
  index: number
}

const server = vi.hoisted(() => ({
  row: null as unknown as Row,
  words: new Map<number, unknown>(),
  saveSucceeds: true,
  wordsFail: false,
  restoreFails: false,
  wordUpdateFails: false,
  spellingIdsDelay: 0,
  indexWriteDelays: [] as number[],
  reviewIds: [] as number[],
  spellingIds: [] as number[],
  lapseIds: [] as number[],
}))

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

vi.mock('@/shared/api', () => {
  const getWords = async (ids: number[]) => {
    if (server.wordsFail) throw new Error('network')
    return ids.filter(id => server.words.has(id)).map(id => ({ ...(server.words.get(id) as object) }))
  }
  return {
    api: {
      words: {
        getReviewWordIdsDirect: vi.fn(async () => [...server.reviewIds]),
        getSpellingWordIdsDirect: vi.fn(async () => {
          if (server.spellingIdsDelay) await wait(server.spellingIdsDelay)
          return [...server.spellingIds]
        }),
        getLapseWordsDirect: vi.fn(async () => getWords(server.lapseIds)),
        getWordsByIdsDirect: vi.fn(getWords),
        getDailyReviewLoadsDirect: vi.fn(async () => new Array(45).fill(0)),
        getDailySpellLoadsDirect: vi.fn(async () => new Array(45).fill(0)),
        clearLapseDirect: vi.fn(async () => {
          if (server.wordUpdateFails) throw new Error('network')
        }),
        updateWordDirect: vi.fn(async (id: number, patch: object) => {
          if (server.wordUpdateFails) throw new Error('network')
          return { ...(server.words.get(id) as object), ...patch }
        }),
      },
      progress: {
        saveProgressDirect: vi.fn(async (p: { mode: string; source: string; shuffle: boolean; word_ids: number[] }) => {
          if (!server.saveSucceeds) return false
          server.row = { mode: p.mode, source: p.source, shuffle: p.shuffle, ids: [...p.word_ids], index: 0 }
          return true
        }),
        updateProgressIndexDirect: vi.fn(async (index: number) => {
          const delay = server.indexWriteDelays.shift()
          if (delay) await wait(delay)
          server.row.index = index
          return true
        }),
        updateProgressSnapshotDirect: vi.fn(async (ids: number[], index?: number) => {
          server.row.ids = [...ids]
          if (index !== undefined) server.row.index = index
          return true
        }),
        clearProgressDirect: vi.fn(async () => {
          server.row = { mode: 'mode_review', source: 'IELTS', shuffle: false, ids: [], index: 0 }
          return true
        }),
        getRestoreDataDirect: vi.fn(async () => {
          if (server.restoreFails) throw new Error('network')
          const { row } = server
          if (row.index >= row.ids.length) return null
          return {
            progress: {
              mode: row.mode, source: row.source, shuffle: row.shuffle,
              current_index: row.index, word_ids: [...row.ids],
              initial_lapse_count: 0, initial_lapse_word_count: 0,
            },
            total: row.ids.length,
          }
        }),
      },
      stats: { invalidateCache: vi.fn() },
    },
  }
})

vi.mock('@/shared/services/wordResultService', async (importActual) => ({
  ...(await importActual<object>()),
  persistReviewResult: vi.fn(async () => {}),
  persistSpellingResult: vi.fn(async () => {}),
}))

const settings = {
  hotkeys: {},
  sources: { customSources: {} },
  sourceSettings: { IELTS: { accent: 'us', learning: { maxPrepDays: 45, dailyReviewLimit: 100, defaultShuffle: false } } },
}
vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({ settings: ref(settings), loadSettings: async () => settings }),
}))
vi.mock('@/shared/composables/useSourceSelection', () => ({
  useSourceSelectionReadOnly: () => ({ currentSource: ref('IELTS'), initializeFromData: async () => {} }),
}))
vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({ session: ref({ access_token: 'token', user: { id: 'user-1' } }) }),
  getCurrentUserId: () => 'user-1',
}))
vi.mock('@/shared/utils/audio', () => ({
  preloadMultipleWordAudio: vi.fn(async () => {}),
  clearPreloadCache: vi.fn(),
}))

import { useReviewStore } from '../../review'
import { api } from '@/shared/api'

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

const addWords = (ids: number[], extra: Partial<Word> = {}) => {
  for (const id of ids) {
    server.words.set(id, {
      id, word: `word${id}`, source: 'IELTS', ease_factor: 2.5, repetition: 0, interval: 1,
      lapse: 0, stop_review: 0, stop_spell: 0, spell_strength: 0, remember_count: 0, forget_count: 0,
      avg_elapsed_time: 0, next_review: '2026-01-01', ...extra,
    })
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

/** 对当前词作答，返回作答的词 id */
const answer = (store: ReturnType<typeof useReviewStore>, remembered = true) => {
  const id = store.currentWord!.id
  store.submitResult(id, { is_spelling: false, remembered, elapsed_time: 1 })
  return id
}

const hidePage = () => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('复习会话', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setActivePinia(createPinia())
    server.row = { mode: 'mode_review', source: 'IELTS', shuffle: false, ids: [], index: 0 }
    server.words.clear()
    server.saveSucceeds = true
    server.wordsFail = false
    server.restoreFails = false
    server.wordUpdateFails = false
    server.spellingIdsDelay = 0
    server.indexWriteDelays = []
    server.reviewIds = range(1, 30)
    server.spellingIds = range(101, 103)
    server.lapseIds = []
    addWords(range(1, 60))
    addWords(range(101, 103))
  })

  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  describe('进度持久化', () => {
    it('快节奏连续作答时，索引随作答落库', async () => {
      const store = useReviewStore()
      await store.switchMode('mode_review')
      for (let i = 1; i <= 10; i++) {
        answer(store)
        await vi.advanceTimersByTimeAsync(4000)
        expect(server.row.index).toBe(i)
      }
    })

    it('先发的索引写入更慢时，数据库里的索引也不会倒退', async () => {
      const store = useReviewStore()
      await store.switchMode('mode_review')
      server.indexWriteDelays = [300, 10]
      answer(store)
      await settle()
      answer(store)
      await vi.advanceTimersByTimeAsync(1000)
      expect(server.row.index).toBe(2)
    })

    it('页面转入后台时，用 keepalive 送出尚未落库的索引', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
      vi.stubGlobal('fetch', fetchMock)
      const store = useReviewStore()
      await store.switchMode('mode_review')

      server.indexWriteDelays = [60_000]
      answer(store)
      answer(store)
      await settle()
      hidePage()

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toContain('/rest/v1/current_progress?user_id=eq.user-1')
      expect(init.keepalive).toBe(true)
      expect(JSON.parse(init.body as string)).toEqual({ current_index: 2 })
      // 让挂起的写入结束：store 的监听器随页面常驻，否则会影响后面的用例
      await vi.advanceTimersByTimeAsync(120_000)
    })

    it('索引已落库时，转入后台不再发请求', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
      vi.stubGlobal('fetch', fetchMock)
      const store = useReviewStore()
      await store.switchMode('mode_review')
      answer(store)
      await settle()
      hidePage()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(server.row.index).toBe(1)
    })

    it('会话完成后的清理排在最后一次索引写入之后', async () => {
      server.reviewIds = [1, 2]
      const store = useReviewStore()
      await store.switchMode('mode_review')
      server.indexWriteDelays = [200, 200]
      answer(store)
      answer(store)
      expect(store.isCompleted).toBe(true)
      store.clearSessionProgress()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row).toMatchObject({ ids: [], index: 0 })
    })

    it('会话完成后在侧栏删词，不会把快照写回已清空的进度', async () => {
      server.reviewIds = [1, 2]
      const store = useReviewStore()
      await store.switchMode('mode_review')
      answer(store)
      answer(store)
      store.clearSessionProgress()
      await settle()
      store.wordQueue.splice(0, 1)
      store.currentIndex = 1
      store.removeWordFromSnapshot(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row).toMatchObject({ ids: [], index: 0 })
    })

    it('删除已答过的词后，索引和快照一起回退一位', async () => {
      const store = useReviewStore()
      await store.switchMode('mode_review')
      answer(store)
      answer(store)
      store.wordQueue.splice(0, 1)
      store.currentIndex = 1
      store.removeWordFromSnapshot(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row.index).toBe(1)
      expect(server.row.ids).toEqual(range(2, 30))
    })

    it.each([
      ['作答', (store: ReturnType<typeof useReviewStore>) => { answer(store) }],
      ['删词', (store: ReturnType<typeof useReviewStore>) => { store.removeWordFromSnapshot(30) }],
      ['完成清理', (store: ReturnType<typeof useReviewStore>) => { store.clearSessionProgress() }],
    ])('会话快照保存失败时，%s 不改动上一场会话的进度', async (_name, act) => {
      const previous: Row = { mode: 'mode_spelling', source: 'IELTS', shuffle: true, ids: [101, 102, 103], index: 2 }
      server.row = { ...previous }
      server.saveSucceeds = false
      const store = useReviewStore()
      await store.switchMode('mode_review')
      act(store)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row).toEqual(previous)
    })

    it('错题模式快照保存失败时，毕业不改动上一场会话的快照', async () => {
      const previous: Row = { mode: 'mode_spelling', source: 'IELTS', shuffle: true, ids: [101, 102, 103], index: 2 }
      server.row = { ...previous }
      server.saveSucceeds = false
      server.lapseIds = [1]
      const store = useReviewStore()
      await store.switchMode('mode_lapse')
      for (let i = 0; i < 4; i++) answer(store)
      expect(store.graduatedCount).toBe(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row).toEqual(previous)
    })
  })

  describe('恢复进度', () => {
    it('恢复前等待本地未落库的索引写完，不重复已答的词', async () => {
      const store = useReviewStore()
      await store.switchMode('mode_review')
      server.indexWriteDelays = [500]
      answer(store)
      answer(store)

      store.reset()
      const restoring = store.restoreFromProgress()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await restoring).toBe(true)
      expect(store.currentWord?.id).toBe(3)
    })

    it('请求失败时抛出，而不是当成「没有进度」', async () => {
      server.restoreFails = true
      const store = useReviewStore()
      await expect(store.restoreFromProgress()).rejects.toThrow('network')
      expect(store.isLoading).toBe(false)
    })

    it('没有可恢复的进度时返回 false', async () => {
      const store = useReviewStore()
      expect(await store.restoreFromProgress()).toBe(false)
    })

    it('沿用原会话的乱序标记和来源', async () => {
      server.row = { mode: 'mode_review', source: 'LegalEng', shuffle: true, ids: [1, 2, 3], index: 1 }
      const store = useReviewStore()
      expect(await store.restoreFromProgress()).toBe(true)
      expect(store.shuffle).toBe(true)
      expect(store.currentSource).toBe('LegalEng')
      expect(store.globalIndex).toBe(1)
    })

    it('恢复后继续作答，索引接着原位置推进', async () => {
      server.row = { mode: 'mode_review', source: 'IELTS', shuffle: false, ids: range(1, 30), index: 10 }
      const store = useReviewStore()
      await store.restoreFromProgress()
      expect(answer(store)).toBe(11)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row.index).toBe(11)
    })
  })

  describe('快照中有词已被删除', () => {
    const answerAll = async (store: ReturnType<typeof useReviewStore>) => {
      const seen: number[] = []
      while (store.currentWord) {
        seen.push(answer(store))
        await vi.advanceTimersByTimeAsync(10_000)
      }
      return seen
    }

    it('首批和后台批次缺词时，每个剩余单词恰好出现一次', async () => {
      server.reviewIds = range(1, 50)
      server.words.delete(3)
      server.words.delete(25)
      const store = useReviewStore()
      await store.switchMode('mode_review')
      expect(store.totalWords).toBe(49)

      const seen = await answerAll(store)
      expect(seen).toEqual(range(1, 50).filter(id => id !== 3 && id !== 25))
      expect(store.isCompleted).toBe(true)
      expect(store.totalWords).toBe(48)
      expect(server.row.ids).toEqual(seen)
      expect(server.row.index).toBe(48)
    })

    it('整批都已删除时继续取下一批', async () => {
      server.reviewIds = range(1, 60)
      for (const id of range(21, 40)) server.words.delete(id)
      const store = useReviewStore()
      await store.switchMode('mode_review')
      const seen = await answerAll(store)
      expect(seen).toEqual([...range(1, 20), ...range(41, 60)])
      expect(store.isCompleted).toBe(true)
    })

    it('恢复时缺词，后续批次不重复', async () => {
      server.row = { mode: 'mode_review', source: 'IELTS', shuffle: false, ids: range(1, 50), index: 5 }
      server.words.delete(8)
      const store = useReviewStore()
      await store.restoreFromProgress()
      const seen = await answerAll(store)
      expect(seen).toEqual(range(6, 50).filter(id => id !== 8))
    })

    it('恢复时剩余单词全部已删除，视为没有可恢复的进度', async () => {
      server.row = { mode: 'mode_review', source: 'IELTS', shuffle: false, ids: [1, 2, 3], index: 1 }
      server.words.delete(2)
      server.words.delete(3)
      const store = useReviewStore()
      expect(await store.restoreFromProgress()).toBe(false)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(server.row.index).toBeGreaterThanOrEqual(server.row.ids.length)
    })
  })

  describe('加载竞态', () => {
    it('旧会话迟到的加载结果不覆盖新会话的队列和快照', async () => {
      server.reviewIds = [1, 2, 3]
      server.spellingIdsDelay = 80
      const store = useReviewStore()
      const stale = store.switchMode('mode_spelling')
      await settle()

      store.reset()
      await store.switchMode('mode_review')
      await vi.advanceTimersByTimeAsync(10_000)
      await stale

      expect(store.mode).toBe('mode_review')
      expect(store.wordQueue.map(w => w.id)).toEqual([1, 2, 3])
      expect(server.row).toMatchObject({ mode: 'mode_review', ids: [1, 2, 3] })
    })

    it('重置后，旧会话在途的后台批次不会混进新队列', async () => {
      const store = useReviewStore()
      await store.switchMode('mode_review')
      let release!: () => void
      vi.mocked(api.words.getWordsByIdsDirect).mockImplementationOnce(async (ids: number[]) => {
        await new Promise<void>(resolve => { release = resolve })
        return ids.map(id => ({ id }) as Word)
      })
      while (!store.isBackgroundLoading) answer(store)
      await settle()

      store.reset()
      server.spellingIds = [101, 102, 103]
      await store.switchMode('mode_spelling')
      release()
      await settle()
      expect(store.wordQueue.map(w => w.id)).toEqual([101, 102, 103])
    })
  })

  describe('失败反馈', () => {
    it('后台加载失败会暴露 loadError，重试后无重复地续上', async () => {
      const store = useReviewStore()
      await store.switchMode('mode_review')
      server.wordsFail = true
      for (let i = 0; i < 20; i++) {
        answer(store)
        await settle()
      }
      expect(store.currentWord).toBeNull()
      expect(store.isCompleted).toBe(false)
      expect(store.loadError).toBe(true)

      server.wordsFail = false
      await store.loadMore()
      expect(store.loadError).toBe(false)
      expect(store.wordQueue.map(w => w.id)).toEqual(range(1, 30))
      expect(store.currentWord!.id).toBe(21)
    })

    it.each([
      ['不再复习', 'mode_review', (store: ReturnType<typeof useReviewStore>) => store.stopReviewWord(1)],
      ['不再拼写', 'mode_spelling', (store: ReturnType<typeof useReviewStore>) => store.stopSpellWord(101)],
      ['错题毕业', 'mode_lapse', (store: ReturnType<typeof useReviewStore>) => { for (let i = 0; i < 4; i++) answer(store) }],
    ] as const)('%s 写库失败时通过 persistError 提示', async (_name, mode, act) => {
      server.lapseIds = [1]
      const store = useReviewStore()
      await store.switchMode(mode)
      server.wordUpdateFails = true
      act(store)
      await settle()
      expect(store.persistError).toBeTruthy()
    })
  })
})
