// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed, defineComponent, h, ref } from 'vue'
import type { SpellingData, Word } from '@/shared/types'

const env = vi.hoisted(() => ({
  loadSettings: (async () => {}) as () => Promise<void>,
  stopSpellKey: '',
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
vi.mock('@/shared/composables/useHotkeys', () => ({
  useHotkeys: () => ({
    hotkeys: computed(() => ({
      spelling: { next: 'Enter', playAudio: '', forgot: '', resetInput: '', stopSpell: env.stopSpellKey },
    })),
    loadHotkeys: async () => {},
  }),
}))
vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({ session: ref(null) }),
  getCurrentUserId: () => 'user-1',
}))

import SpellingCard from '../SpellingCard.vue'
import { playWordAudio } from '@/shared/utils/audio'
import { useTimerPause } from '@/shared/composables/useTimerPause'

const makeWord = (id: number, word: string) =>
  ({ id, word, source: 'IELTS', definition: {} }) as unknown as Word

const mountCard = async (words = [makeWord(1, 'cat'), makeWord(2, 'dog'), makeWord(3, 'sun')]) => {
  const index = ref(0)
  const results: { remembered: boolean; spellingData: SpellingData }[] = []
  const skipped: number[] = []
  const Host = defineComponent({
    setup: () => () => h(SpellingCard, {
      word: words[index.value],
      audioType: 'us',
      onResult: async (result: { remembered: boolean; spellingData: SpellingData }) => {
        results.push(result)
        index.value++
      },
      onSkip: () => {
        skipped.push(words[index.value].id)
        index.value++
      },
    }),
  })
  const wrapper = mount(Host, { attachTo: document.body })
  await flushPromises()
  await vi.advanceTimersByTimeAsync(1000)

  const input = () => document.querySelector<HTMLInputElement>('.spelling-input')!
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent!.includes(label))!
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
    await flushPromises()
  }
  const type = async (text: string, gapMs = 100) => {
    for (const char of text) {
      await vi.advanceTimersByTimeAsync(gapMs)
      await press(char)
      input().value += char
      input().dispatchEvent(new Event('input'))
      await flushPromises()
    }
  }
  const click = async (label: string) => {
    button(label).click()
    await flushPromises()
  }
  return { wrapper, results, skipped, input, type, press, click }
}

describe('SpellingCard', () => {
  let wrapper: { unmount: () => void } | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    env.loadSettings = async () => {}
    env.stopSpellKey = ''
    vi.mocked(playWordAudio).mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('双击「不再拼写」只停掉当前词', async () => {
    const card = await mountCard()
    wrapper = card.wrapper
    await card.click('不再拼写')
    await vi.advanceTimersByTimeAsync(200)
    await card.click('不再拼写')
    expect(card.skipped).toEqual([1])

    await vi.advanceTimersByTimeAsync(500)
    await card.click('不再拼写')
    expect(card.skipped).toEqual([1, 2])
  })

  it('长按「不再拼写」快捷键只停掉当前词', async () => {
    env.stopSpellKey = 'F2'
    const card = await mountCard()
    wrapper = card.wrapper
    await card.press('F2')
    await vi.advanceTimersByTimeAsync(500)
    await card.press('F2', { repeat: true })
    expect(card.skipped).toEqual([1])
  })

  it('看过提示后重置输入再拼对，仍记为没记住', async () => {
    const card = await mountCard()
    wrapper = card.wrapper
    await card.click('提示')
    await card.click('重置输入')
    expect(card.input().value).toBe('')
    await card.type('cat')
    await card.press('Enter')
    expect(card.results.map(r => r.remembered)).toEqual([false])

    // 忘记标记只跟随当前词
    await card.type('dog')
    await card.press('Enter')
    expect(card.results.map(r => r.remembered)).toEqual([false, true])
  })

  it('覆盖层打开的时间不计入拼写耗时，关闭后焦点回到输入框', async () => {
    const { requestPause, releasePause } = useTimerPause()
    const card = await mountCard()
    wrapper = card.wrapper
    await card.type('ca')
    requestPause()
    await flushPromises()
    card.input().blur()
    await vi.advanceTimersByTimeAsync(60_000)
    releasePause()
    await flushPromises()
    expect(document.activeElement).toBe(card.input())
    await card.type('t')
    await card.press('Enter')
    expect(card.results[0].spellingData.inputAnalysis.longestPause).toBeLessThan(1000)
  })

  it('设置加载完成前已离开页面，不再播放发音', async () => {
    let finishLoading!: () => void
    env.loadSettings = () => new Promise<void>(resolve => { finishLoading = resolve })
    const card = await mountCard()
    card.wrapper.unmount()
    finishLoading()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1000)
    expect(playWordAudio).not.toHaveBeenCalled()
  })
})
