// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h, ref } from 'vue'
import { RouterView } from 'vue-router'
import type { Word } from '@/shared/types'

const { api, toast } = vi.hoisted(() => ({
  api: {
    words: {
      getReviewWordIdsDirect: vi.fn(),
      getLapseWordsDirect: vi.fn(),
      getWordsByIdsDirect: vi.fn(),
      updateWordDirect: vi.fn(async (id: number) => ({ id })),
    },
    progress: {
      saveProgressDirect: vi.fn(async () => true),
      updateProgressIndexDirect: vi.fn(async () => true),
      updateProgressSnapshotDirect: vi.fn(async () => true),
      clearProgressDirect: vi.fn(async () => true),
      getRestoreDataDirect: vi.fn(),
    },
    stats: { invalidateCache: vi.fn() },
  },
  toast: { info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/shared/api', () => ({ api }))
vi.mock('@/shared/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/shared/composables/useSettings', () => {
  const settings = { sourceSettings: {}, sources: { customSources: {} } }
  return { useSettings: () => ({ settings: ref(settings), loadSettings: async () => settings }) }
})
vi.mock('@/shared/composables/useSourceSelection', () => ({
  useSourceSelectionReadOnly: () => ({ currentSource: ref('IELTS'), initializeFromData: async () => {} }),
}))
vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({ session: ref(null) }),
  getCurrentUserId: () => 'user-1',
}))
vi.mock('@/shared/utils/audio', () => ({
  playWordAudio: vi.fn(),
  stopWordAudio: vi.fn(),
  preloadMultipleWordAudio: vi.fn(async () => {}),
  clearPreloadCache: vi.fn(),
}))

import ReviewPage from '../ReviewPage.vue'

const makeWord = (id: number) => ({ id, word: `word${id}`, source: 'IELTS', lapse: 1 }) as unknown as Word
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

const CardStub = defineComponent({
  props: ['word'],
  emits: ['result', 'skip'],
  template: '<button class="card" @click="$emit(\'skip\')">{{ word.word }}</button>',
})

describe('ReviewPage', () => {
  let wrapper: VueWrapper

  const visit = async (url: string) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div class="home" />' } },
        { path: '/stats', component: { template: '<div class="stats" />' } },
        {
          path: '/review', name: 'review', component: ReviewPage,
          props: route => ({ mode: route.query.mode || 'mode_review', limit: 50 }),
        },
      ],
    })
    await router.push(url)
    wrapper = mount({ render: () => h(RouterView) }, {
      global: {
        plugins: [router],
        stubs: {
          ReviewCard: CardStub, SpellingCard: CardStub, WordSideBar: true, ReviewRightPanel: true,
          TopBar: true, ReviewSpeedIndicator: true, LapseEtaIndicator: true,
        },
      },
    })
    await flushPromises()
    return router
  }
  const retry = async () => {
    await wrapper.findAll('button').find(b => b.text().includes('重试'))!.trigger('click')
    await flushPromises()
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.clearAllMocks()
    setActivePinia(createPinia())
    api.words.getWordsByIdsDirect.mockImplementation(async (ids: number[]) => ids.map(makeWord))
    api.words.getReviewWordIdsDirect.mockImplementation(async () => range(3))
    api.words.getLapseWordsDirect.mockImplementation(async () => [makeWord(1)])
  })
  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  const savedProgress = {
    progress: {
      mode: 'mode_spelling', source: 'IELTS', shuffle: false, current_index: 1, word_ids: [1, 2, 3],
      initial_lapse_count: 0, initial_lapse_word_count: 0,
    },
    total: 3,
  }

  it('恢复请求失败时停在错误页，不新开会话覆盖原进度；重试后恢复到原位置', async () => {
    api.progress.getRestoreDataDirect.mockRejectedValueOnce(new Error('network'))
    await visit('/review?resume=true')
    expect(wrapper.text()).toContain('加载失败')
    expect(api.progress.saveProgressDirect).not.toHaveBeenCalled()

    api.progress.getRestoreDataDirect.mockResolvedValueOnce(savedProgress)
    await retry()
    expect(wrapper.find('.card').text()).toBe('word2')
    expect(api.progress.saveProgressDirect).not.toHaveBeenCalled()
  })

  it('没有可恢复的进度时提示并回到首页，不默认开一场普通复习', async () => {
    api.progress.getRestoreDataDirect.mockResolvedValueOnce(null)
    const router = await visit('/review?resume=true')
    expect(router.currentRoute.value.path).toBe('/')
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(api.progress.saveProgressDirect).not.toHaveBeenCalled()
  })

  it('恢复请求返回前已离开复习页，不会再把用户带走', async () => {
    let respond!: (value: null) => void
    api.progress.getRestoreDataDirect.mockReturnValueOnce(new Promise(resolve => { respond = resolve }))
    const router = await visit('/review?resume=true')
    await router.push('/stats')
    respond(null)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/stats')
    expect(toast.info).not.toHaveBeenCalled()
  })

  it.each(['mode_review', 'mode_lapse'])('%s 首次加载失败时显示错误与重试，重试成功后进入复习', async (mode) => {
    api.words.getReviewWordIdsDirect.mockRejectedValueOnce(new Error('network'))
    api.words.getLapseWordsDirect.mockRejectedValueOnce(new Error('network'))
    await visit(`/review?mode=${mode}`)
    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.text()).not.toContain('恭喜完成')

    await retry()
    expect(wrapper.find('.card').text()).toBe('word1')
  })

  it('后台加载失败时，答完已有的词后显示重试，重试后续上', async () => {
    api.words.getReviewWordIdsDirect.mockImplementation(async () => range(30))
    await visit('/review')
    api.words.getWordsByIdsDirect.mockRejectedValue(new Error('network'))
    for (let i = 0; i < 20; i++) {
      expect(wrapper.text()).not.toContain('加载失败')
      await wrapper.find('.card').trigger('click')
      await flushPromises()
    }
    expect(wrapper.text()).toContain('加载失败')

    api.words.getWordsByIdsDirect.mockImplementation(async (ids: number[]) => ids.map(makeWord))
    await retry()
    expect(wrapper.find('.card').text()).toBe('word21')
  })
})
