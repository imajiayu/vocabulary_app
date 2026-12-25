// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import type { Word } from '@/shared/types'

const words = vi.hoisted(() => ({ updateWordDirect: vi.fn(), getRelatedWordsDirect: vi.fn(async () => []) }))
vi.mock('@/shared/api', () => ({ api: { words } }))
vi.mock('@/shared/composables/useSettings', () => ({ useSettings: () => ({ settings: ref({}) }) }))
vi.mock('@/features/vocabulary/stores/review', () => ({ useReviewStore: () => ({ isCompleted: false }) }))

import WordSideBar from '../WordSideBar.vue'
import { useWordEditorStore } from '../../stores/wordEditor'
import { useTimerPause } from '@/shared/composables/useTimerPause'

const word = {
  id: 1, word: 'abandon', definition: { definitions: ['放弃'] }, source: 'IELTS', ease_factor: 2.5,
  stop_review: 0, stop_spell: 0, lapse: 0, spell_strength: 1, updated_at: '2026-12-01',
} as Word
const mountSidebar = () => mount(WordSideBar, {
  props: { words: [word], rememberHistory: new Map([[1, true]]), mode: 'mode_review' },
  attachTo: document.body,
})

beforeEach(() => {
  setActivePinia(createPinia())
  window.scrollTo = vi.fn()
})

it('详情打开时离开复习页，计时暂停请求随之释放', async () => {
  const { pauseCount } = useTimerPause()
  const sidebar = mountSidebar()
  await sidebar.find('.word-drop').trigger('click')
  expect(pauseCount.value).toBe(1)

  sidebar.unmount()

  expect(pauseCount.value).toBe(0)
})

it('详情关闭后写入才失败，队列里的词也退回原值', async () => {
  let fail!: (error: Error) => void
  words.updateWordDirect.mockReturnValue(new Promise((_, reject) => { fail = reject }))
  const sidebar = mountSidebar()
  const store = useWordEditorStore()
  await sidebar.find('.word-drop').trigger('click')

  store.markMastered()
  store.close()
  fail(new Error('net'))
  await flushPromises()

  const changes = sidebar.emitted<[Word]>('sidebarWordChange')!.map(([w]) => w.stop_review)
  expect(changes).toEqual([1, 0])
  sidebar.unmount()
})
