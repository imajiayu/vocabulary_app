// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, ref } from 'vue'
import type { Word } from '@/shared/types'

vi.mock('@/shared/api', () => ({ api: { words: {} } }))
vi.mock('@/shared/composables/useSettings', () => ({ useSettings: () => ({ settings: ref({}) }) }))
vi.mock('@/shared/utils/audio/ttsCacheCleanup', () => ({ deleteTtsCacheForWords: vi.fn() }))

let reachBottom: () => void
vi.stubGlobal('IntersectionObserver', class {
  constructor(callback: (entries: object[]) => void) { reachBottom = () => callback([{ isIntersecting: true }]) }
  observe() {}
  disconnect() {}
})

import WordGrid from '../WordGrid.vue'
import { useWordFilters } from '../useWordFilters'

const makeWord = (id: number) => ({
  id, word: `word${id}`, source: 'IELTS', ease_factor: 2.5, stop_review: 0, stop_spell: 0, lapse: 0,
  definition: { definitions: ['释义'] },
}) as Word

it('更新单词不截断已渲染的列表；切换筛选、搜索、排序才回到第一批', async () => {
  const words = ref(Array.from({ length: 300 }, (_, i) => makeWord(i + 1)))
  const filters = useWordFilters(words)
  const props = computed(() => ({
    words: words.value,
    filteredWords: filters.filteredWords.value,
    searchQuery: filters.search.value,
    filterKey: filters.filterKey.value,
  }))
  const wrapper = mount(defineComponent(() => () => h(WordGrid, props.value)), {
    global: { stubs: { WordCard: true } },
  })
  const rendered = () => wrapper.findAll('.word-item').length
  const scrollDown = async () => { reachBottom(); await nextTick() }

  await scrollDown()
  expect(rendered()).toBe(200)

  words.value[150] = { ...words.value[150], stop_review: 1 }
  await nextTick()
  expect(rendered()).toBe(200)

  filters.reviewStatus.value = 'unremembered'
  await nextTick()
  expect(rendered()).toBe(100)

  await scrollDown()
  filters.search.value = 'word'
  await nextTick()
  expect(rendered()).toBe(100)

  await scrollDown()
  await wrapper.find('.sort-order-btn').trigger('click')
  expect(rendered()).toBe(100)
})
