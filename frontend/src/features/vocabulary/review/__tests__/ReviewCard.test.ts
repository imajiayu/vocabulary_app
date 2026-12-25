// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed, defineComponent, h, ref } from 'vue'
import type { Word } from '@/shared/types'

const env = vi.hoisted(() => ({
  loadSettings: (async () => {}) as () => Promise<void>,
}))

vi.mock('@/shared/utils/audio', () => ({
  playWordAudio: vi.fn(),
  stopWordAudio: vi.fn(),
  preloadMultipleWordAudio: vi.fn(async () => {}),
  clearPreloadCache: vi.fn(),
}))
vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({ settings: ref(null), loadSettings: () => env.loadSettings() }),
}))
vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({ session: ref(null) }),
  getCurrentUserId: () => 'user-1',
}))

import ReviewCard from '../ReviewCard.vue'
import { playWordAudio } from '@/shared/utils/audio'
import { useTimerPause } from '@/shared/composables/useTimerPause'

const makeWord = (id: number) => ({ id, word: `word${id}`, source: 'IELTS', definition: {} }) as unknown as Word

interface Submission { id: number; remembered: boolean; elapsedTime: number }

/** 复现 ReviewPage 的用法：提交后同步推进队列，队列空则移除卡片 */
const mountCard = async (initial: Word[], next: (queue: Word[]) => Word[] = q => q.slice(1)) => {
  const queue = ref(initial) as { value: Word[] }
  const submissions: Submission[] = []
  const skipped: number[] = []
  const Host = defineComponent({
    setup: () => {
      const current = computed(() => queue.value[0])
      return () => current.value && h(ReviewCard, {
        word: current.value,
        audioType: 'us',
        onResult: async (result: { remembered: boolean; elapsedTime: number }) => {
          submissions.push({ id: current.value.id, ...result })
          queue.value = next(queue.value)
        },
        onSkip: async () => {
          skipped.push(current.value.id)
          queue.value = next(queue.value)
        },
      })
    },
  })
  const wrapper = mount(Host, {
    attachTo: document.body,
    global: { stubs: { transition: false } },
  })
  await flushPromises()
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent!.includes(label))!
  const click = async (label: string) => {
    button(label).click()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(50)
  }
  return { wrapper, submissions, skipped, button, click }
}

describe('ReviewCard', () => {
  let wrapper: { unmount: () => void } | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    env.loadSettings = async () => {}
    vi.mocked(playWordAudio).mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it.each([
    ['下一个', '没记住', false],
    ['记错了', '记住了', false],
  ])('双击「%s」只提交当前词，不会把下一个词一起判分', async (label, choice, remembered) => {
    const card = await mountCard([makeWord(1), makeWord(2), makeWord(3)])
    wrapper = card.wrapper
    await card.click(choice)

    const target = card.button(label)
    target.click()
    await flushPromises()
    target.click()
    await flushPromises()

    expect(card.submissions).toMatchObject([{ id: 1, remembered }])
  })

  it('选择「不再复习」后点「下一个」走停止流程', async () => {
    const card = await mountCard([makeWord(1), makeWord(2)])
    wrapper = card.wrapper
    await card.click('不再复习')
    await card.click('下一个')
    expect(card.skipped).toEqual([1])
    expect(card.submissions).toEqual([])
  })

  it('错题只剩一个词时，每一轮都重新计时并播放发音', async () => {
    const card = await mountCard([makeWord(1)], queue => queue)
    wrapper = card.wrapper
    for (let round = 0; round < 3; round++) {
      await vi.advanceTimersByTimeAsync(6000)
      vi.mocked(playWordAudio).mockClear()
      await card.click('记住了')
      vi.mocked(playWordAudio).mockClear()
      await card.click('下一个')
      expect(playWordAudio).toHaveBeenCalledTimes(1)
    }
    expect(card.submissions).toHaveLength(3)
    for (const { elapsedTime } of card.submissions) expect(elapsedTime).toBeGreaterThanOrEqual(6)
  })

  it('切到下一个词时发音只播一次', async () => {
    const card = await mountCard([makeWord(1), makeWord(2)])
    wrapper = card.wrapper
    await card.click('记住了')
    vi.mocked(playWordAudio).mockClear()
    await card.click('下一个')
    expect(playWordAudio).toHaveBeenCalledTimes(1)
    expect(vi.mocked(playWordAudio).mock.calls[0][0]).toBe('word2')
  })

  it('提交后卡片被移除，不再播放发音', async () => {
    const card = await mountCard([makeWord(1)])
    wrapper = card.wrapper
    await card.click('记住了')
    vi.mocked(playWordAudio).mockClear()
    await card.click('下一个')
    expect(playWordAudio).not.toHaveBeenCalled()
  })

  it('设置加载完成前已离开页面，不再播放发音', async () => {
    let finishLoading!: () => void
    const loading = new Promise<void>(resolve => { finishLoading = resolve })
    env.loadSettings = () => loading
    const card = await mountCard([makeWord(1)])
    card.wrapper.unmount()
    finishLoading()
    await flushPromises()
    expect(playWordAudio).not.toHaveBeenCalled()
  })

  it('覆盖层打开期间切到新词，关闭后才开始计时', async () => {
    const { requestPause, releasePause } = useTimerPause()
    const card = await mountCard([makeWord(1), makeWord(2)])
    wrapper = card.wrapper
    await card.click('记住了')
    requestPause()
    await card.click('下一个')
    await vi.advanceTimersByTimeAsync(5000)
    releasePause()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1000)
    await card.click('记住了')
    await card.click('下一个')
    expect(card.submissions[1].elapsedTime).toBeLessThan(2)
  })
})
