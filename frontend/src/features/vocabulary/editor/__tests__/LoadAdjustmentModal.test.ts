// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { addDays, getUtcToday } from '@/shared/utils/date'

const today = getUtcToday()
const batchRescheduleReview = vi.hoisted(() => vi.fn())

vi.mock('@/shared/api/words', () => ({
  WordsApi: {
    getScheduleDataDirect: async () => [1, 2, 3].map(id => ({
      id, word: `w${id}`, next_review: today, spell_next_review: null, stop_review: 0, stop_spell: 0,
    })),
    batchRescheduleReview,
  },
}))
vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({
    loadSettings: async () => ({ sourceSettings: { IELTS: { learning: { dailyReviewLimit: 2, dailySpellLimit: 2 } } } }),
  }),
}))

import LoadAdjustmentModal from '../LoadAdjustmentModal.vue'

let wrapper: VueWrapper
afterEach(() => wrapper.unmount())

const clickButton = async (text: string) => {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent?.includes(text))
  if (!button) throw new Error(`找不到按钮：${text}`)
  button.click()
  await flushPromises()
}

const openAndFlatten = async () => {
  wrapper = mount(LoadAdjustmentModal, { attachTo: document.body })
  await (wrapper.vm as unknown as { open: (source: string) => Promise<void> }).open('IELTS')
  await flushPromises()
  await clickButton('削峰')
}

describe('LoadAdjustmentModal', () => {
  it('应用成功后把被移动的词和新日期通知页面', async () => {
    batchRescheduleReview.mockResolvedValueOnce(undefined)
    await openAndFlatten()
    await clickButton('应用')
    expect(wrapper.emitted('applied')).toEqual([
      ['next_review', [{ wordId: 3, newDate: addDays(today, 1) }]],
    ])
  })

  it('写库失败时不通知', async () => {
    batchRescheduleReview.mockRejectedValueOnce(new Error('network'))
    await openAndFlatten()
    await clickButton('应用')
    expect(wrapper.emitted('applied')).toBeUndefined()
  })
})
