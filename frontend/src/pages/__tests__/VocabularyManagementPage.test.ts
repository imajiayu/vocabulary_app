// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import type { Word } from '@/shared/types'
import { createFakeIndexedDb } from '@/features/vocabulary/cache/__tests__/fakeIndexedDb'

// ── 内存版远端词库：每次写入 updated_at 递增，与触发器行为一致 ──
const remote = vi.hoisted(() => ({
  rows: new Map<number, Record<string, unknown>>(),
  clock: 0,
  /** 命中时该请求失败 */
  failWhen: null as null | ((call: string, offset?: number) => boolean),
  calls: [] as string[],
}))

const updateWord = vi.hoisted(() => vi.fn())

const stamp = () => {
  const s = String(++remote.clock)
  return `2026-12-01T00:00:00.${s.padStart(6, '0')}+00:00`
}
const writeRemote = (id: number, extra: Record<string, unknown> = {}) => {
  remote.rows.set(id, {
    id, word: `w${String(id).padStart(5, '0')}`, source: 'IELTS', definition: { definitions: ['x'] },
    next_review: '2026-12-01', ...remote.rows.get(id), ...extra, updated_at: stamp(),
  })
}

vi.mock('@/shared/api', () => {
  const call = (name: string, offset?: number) => {
    remote.calls.push(offset === undefined ? name : `${name}:${offset}`)
    if (remote.failWhen?.(name, offset)) throw new Error('network')
  }
  const sorted = () => [...remote.rows.values()].sort((a, b) => ((a.word as string) < (b.word as string) ? -1 : 1))
  return {
    api: {
      words: {
        getWordsFingerprintDirect: async () => {
          call('fingerprint')
          const times = [...remote.rows.values()].map(r => r.updated_at as string).sort()
          return { count: remote.rows.size, maxUpdatedAt: times[times.length - 1] ?? null }
        },
        getWordsPaginatedDirect: async (limit: number, offset: number) => {
          call('page', offset)
          return {
            words: structuredClone(sorted().slice(offset, offset + limit)),
            total: remote.rows.size,
            has_more: offset + limit < remote.rows.size,
          }
        },
        getWordsSinceDirect: async (since: string) => {
          call('since')
          return structuredClone(sorted().filter(r => (r.updated_at as string) > since))
        },
        fetchDefinition: async () => { throw new Error('not used') },
        updateWordDirect: updateWord,
        deleteWordDirect: async (id: number) => { remote.rows.delete(id) },
        getRelatedWordsDirect: async () => [],
      },
    },
  }
})
vi.mock('@/shared/utils/concurrent', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/utils/concurrent')>()
  return {
    concurrentMap: ((items, fn, concurrency, options) =>
      actual.concurrentMap(items, fn, concurrency, { ...options, retryDelay: 0 })) as typeof actual.concurrentMap,
  }
})
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))
vi.mock('@/shared/composables/useSourceSelection', async () => {
  const { ref } = await import('vue')
  return {
    useSourceSelectionReadOnly: () => ({
      currentSource: ref('IELTS'), availableSources: ref(['IELTS']), initializeFromData: async () => {},
    }),
  }
})
vi.mock('@/shared/composables/useSettings', async () => {
  const { ref } = await import('vue')
  const settings = { management: { wordsLoadBatchSize: 1000, definitionFetchThreads: 3 }, sources: { customSources: { IELTS: 'en' } } }
  return { useSettings: () => ({ settings: ref(settings), loadSettings: async () => settings }) }
})

import VocabularyManagementPage from '../VocabularyManagementPage.vue'
import WordInsertForm from '@/features/vocabulary/editor/WordInsertForm.vue'
import WordGrid from '@/features/vocabulary/grid/WordGrid.vue'
import LoadAdjustmentModal from '@/features/vocabulary/editor/LoadAdjustmentModal.vue'
import { useWordEditorStore } from '@/features/vocabulary/stores/wordEditor'
import { spyToast } from '@/shared/testing/spyToast'

const toast = spyToast()
const mountOptions = {
  global: {
    stubs: {
      PageLayout: defineComponent({ template: '<div><slot name="topbar-right" /><slot /></div>' }),
      WordGrid: defineComponent({
        props: ['words'],
        setup: (_, { expose }) => expose({ addNewWordId: () => {} }),
        template: '<div />',
      }),
      LoadError: false,
    },
  },
}

let wrapper: VueWrapper | null = null
const settle = async () => {
  for (let i = 0; i < 30; i++) {
    await flushPromises()
    await new Promise(r => setTimeout(r))
  }
}
/** 打开管理页并等待加载与后台同步结束 */
const openPage = async () => {
  wrapper?.unmount()
  remote.calls = []
  wrapper = shallowMount(VocabularyManagementPage, mountOptions)
  await settle()
  return wrapper
}
const shownWords = () => wrapper!.findComponent(WordGrid).props('words') as Word[]
const shown = (id: number) => shownWords().find(w => w.id === id)

beforeEach(() => {
  vi.stubGlobal('indexedDB', createFakeIndexedDb())
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  remote.rows.clear()
  remote.clock = 0
  remote.failWhen = null
  Object.values(toast).forEach(fn => fn.mockClear())
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('全量加载', () => {
  beforeEach(() => { for (let id = 1; id <= 2500; id++) writeRemote(id) })

  it('某一页失败时提示并可重试，已到的页照常展示，残缺词库不写缓存', async () => {
    remote.failWhen = (name, offset) => name === 'page' && offset === 1000
    await openPage()

    expect(shownWords()).toHaveLength(1500)
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(wrapper!.text()).toContain('当前列表不完整')

    // 未修复的失败不能留下缓存：重新打开仍是全量加载
    await openPage()
    expect(remote.calls).toContain('page:2000')

    remote.failWhen = null
    remote.calls = []
    await wrapper!.get('.load-error__retry').trigger('click')
    await settle()
    expect(remote.calls).toEqual(['page:1000'])
    expect(shownWords().map(w => w.id)).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1))
    expect(wrapper!.find('.load-error__retry').exists()).toBe(false)
  })

  it('首页就失败时提示加载失败，而不是显示空词库', async () => {
    remote.failWhen = name => name === 'page'
    await openPage()
    expect(wrapper!.text()).toContain('单词加载失败')
  })

  it('再次进入只查一次指纹，词库从缓存渲染', async () => {
    await openPage()
    await openPage()
    expect(remote.calls).toEqual(['fingerprint'])
    expect(shownWords()).toHaveLength(2500)
  })

  it('加载期间新增的词保留，且不会重复出现', async () => {
    wrapper = shallowMount(VocabularyManagementPage, mountOptions)
    await vi.waitFor(() => expect(wrapper!.findComponent(WordGrid).exists()).toBe(true))
    writeRemote(0)
    const added = structuredClone(remote.rows.get(0)) as unknown as Word
    wrapper.findComponent(WordInsertForm).vm.$emit('batchWordInserted', [added])
    await settle()
    const ids = shownWords().map(w => w.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(2501)
  })
})

describe('缓存与远端对齐', () => {
  beforeEach(async () => {
    for (let id = 1; id <= 5; id++) writeRemote(id)
    await openPage()
  })

  it('本地改词不会掩盖别处更早的变更', async () => {
    writeRemote(1, { next_review: '2027-01-15' })   // 手机上复习
    writeRemote(2, { next_review: '2027-01-20' })   // 本页随后改词
    wrapper!.findComponent(WordGrid).vm.$emit('batchUpdate', [structuredClone(remote.rows.get(2))])
    await settle()

    await openPage()
    expect(shown(1)?.next_review).toBe('2027-01-15')
    expect(remote.calls).toEqual(['fingerprint', 'since'])
  })

  it('负荷调整后列表与缓存立即是新日期', async () => {
    wrapper!.findComponent(LoadAdjustmentModal).vm.$emit('applied', 'next_review', [{ wordId: 3, newDate: '2027-02-01' }])
    await settle()
    expect(shown(3)?.next_review).toBe('2027-02-01')

    remote.failWhen = () => true
    await openPage()
    expect(shown(3)?.next_review).toBe('2027-02-01')
  })

  it('详情弹窗删词后，词不会回到列表或缓存', async () => {
    wrapper!.findComponent(WordGrid).vm.$emit('showDetail', shown(4))
    useWordEditorStore().deleteWord()
    await settle()
    expect(shown(4)).toBeUndefined()

    remote.failWhen = () => true
    await openPage()
    expect(shownWords().map(w => w.id)).toEqual([1, 2, 3, 5])
  })

  it('弹窗里的操作比删除更晚返回时，已删的词不会回到列表', async () => {
    let respond!: () => void
    updateWord.mockImplementationOnce(() => new Promise(resolve => {
      const row = structuredClone(remote.rows.get(4))
      respond = () => resolve(row)
    }))
    const store = useWordEditorStore()
    wrapper!.findComponent(WordGrid).vm.$emit('showDetail', shown(4))
    const stopping = store.markSpellMastered()
    await store.deleteWord()
    respond()
    await stopping
    await settle()
    expect(shown(4)).toBeUndefined()
  })

  it('详情弹窗里没保存的编辑，关闭后不写进列表', async () => {
    const store = useWordEditorStore()
    wrapper!.findComponent(WordGrid).vm.$emit('showDetail', shown(4))
    store.startEdit()
    store.updateCurrentWord({ ...shown(4)!, word: 'draft' })
    store.close()
    await settle()
    expect(shown(4)?.word).toBe('w00004')
  })

  it('别处新增的词走增量，不重拉整个词库', async () => {
    writeRemote(6)
    await openPage()
    expect(shownWords()).toHaveLength(6)
    expect(remote.calls).toEqual(['fingerprint', 'since'])
  })

  it('别处同时删词和加词，词数不变也能发现', async () => {
    remote.rows.delete(1)
    writeRemote(6)
    await openPage()
    expect(shownWords().map(w => w.id)).toEqual([2, 3, 4, 5, 6])
  })

  it('增量失败时回退全量重拉', async () => {
    writeRemote(1, { next_review: '2027-01-15' })
    remote.failWhen = name => name === 'since'
    await openPage()
    expect(shown(1)?.next_review).toBe('2027-01-15')
  })

  it('同步失败时继续显示缓存并提示，重试后更新', async () => {
    writeRemote(1, { next_review: '2027-01-15' })
    remote.failWhen = () => true
    await openPage()
    expect(shownWords()).toHaveLength(5)
    expect(wrapper!.text()).toContain('显示的是上次的本地缓存')

    remote.failWhen = null
    await wrapper!.get('.load-error__retry').trigger('click')
    await settle()
    expect(shown(1)?.next_review).toBe('2027-01-15')
  })
})
