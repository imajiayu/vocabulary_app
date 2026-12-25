// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'

const isMobile = ref(true)
vi.mock('@/shared/composables/useBreakpoint', () => ({ useBreakpoint: () => ({ isMobile }) }))
vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({ session: ref(null) }),
  getCurrentUserId: () => 'user-1',
}))

import ReviewRightPanel from '../ReviewRightPanel.vue'
import { useReviewStore } from '@/features/vocabulary/stores/review'
import { useTimerPause } from '@/shared/composables/useTimerPause'

const { pauseCount } = useTimerPause()

const mountPanel = () => mount(ReviewRightPanel, {
  attachTo: document.body,
  props: {
    notificationData: {
      word: 'apple', param_type: 'ease_factor', param_change: 0.1, new_param_value: 2.6,
      next_review_date: '2026-01-02', breakdown: { remembered: true, score: 5, elapsed_time: 1 },
    } as never,
  },
  global: { stubs: { AiChatDrawer: true, ReviewLoadPreview: true } },
})

describe('ReviewRightPanel — 遮罩打开期间暂停计时', () => {
  let wrapper: VueWrapper

  beforeEach(() => {
    isMobile.value = true
    setActivePinia(createPinia())
    pauseCount.value = 0
  })
  afterEach(() => {
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  it('移动端反馈面板', async () => {
    wrapper = mountPanel()
    await wrapper.find('.mobile-notif-badge').trigger('click')
    expect(document.querySelector('.mobile-notif-overlay')).not.toBeNull()
    expect(pauseCount.value).toBe(1)

    document.querySelector<HTMLElement>('.notif-close-btn')!.click()
    await flushPromises()
    expect(pauseCount.value).toBe(0)
  })

  it('移动端错题面板', async () => {
    const store = useReviewStore()
    store.mode = 'mode_lapse'
    store.lastLapseResult = {
      word: 'apple', remembered: true, elapsed_time: 1, previousLevel: 0, newLevel: 1, graduated: false,
    }
    wrapper = mountPanel()
    await wrapper.find('.mobile-lapse-badge').trigger('click')
    expect(pauseCount.value).toBe(1)

    document.querySelector<HTMLElement>('.notif-close-btn')!.click()
    await flushPromises()
    expect(pauseCount.value).toBe(0)
  })

  it('面板打开时切到桌面断点会释放暂停', async () => {
    wrapper = mountPanel()
    await wrapper.find('.mobile-notif-badge').trigger('click')
    expect(pauseCount.value).toBe(1)
    isMobile.value = false
    await flushPromises()
    expect(pauseCount.value).toBe(0)
  })

  it('面板打开时组件卸载会释放暂停', async () => {
    wrapper = mountPanel()
    await wrapper.find('.mobile-notif-badge').trigger('click')
    expect(pauseCount.value).toBe(1)
    wrapper.unmount()
    expect(pauseCount.value).toBe(0)
  })

  it('AI 助手开关配对暂停与释放', async () => {
    wrapper = mountPanel()
    await wrapper.find('.mobile-ai-btn').trigger('click')
    expect(pauseCount.value).toBe(1)
    await wrapper.find('.mobile-ai-btn').trigger('click')
    expect(pauseCount.value).toBe(0)
  })
})
