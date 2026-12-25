// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { addDays, getUtcToday } from '@/shared/utils/date'
import type { AiReviewSession } from '@/shared/api/aiReview'

const today = getUtcToday()
const yesterday = addDays(today, -1)

const api = vi.hoisted(() => ({
  getSession: vi.fn(), listSessionDates: vi.fn(), listHistoryDates: vi.fn(), getDailyReviewWords: vi.fn(),
}))
const generateSession = vi.hoisted(() => vi.fn())
vi.mock('@/shared/api/aiReview', () => ({ AiReviewApi: api }))
vi.mock('@/shared/services/aiReviewService', () => ({ generateAiReviewSession: generateSession }))
vi.mock('@/shared/composables/useSourceSelection', async () => {
  const { ref } = await import('vue')
  return {
    useSourceSelectionReadOnly: () => {
      const currentSource = ref('')
      return { currentSource, initializeFromData: async () => { currentSource.value = 'IELTS' } }
    },
  }
})

import AiReviewPage from '../AiReviewPage.vue'
import DateRail from '@/features/vocabulary/ai-review/DateRail.vue'
import { spyToast } from '@/shared/testing/spyToast'

const makeSession = (date: string, prompt: string, updated_at = `${date}T10:00:00Z`) => ({
  id: 1, date, source: 'IELTS', updated_at,
  questions: [{ type: 'zh_to_en', prompt, answer: `答案-${prompt}`, target_words: [] }],
}) as unknown as AiReviewSession

/** 手动控制完成时机的 Promise */
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const toast = spyToast()
let wrapper: VueWrapper
const mountPage = async () => {
  wrapper = mount(AiReviewPage, {
    global: {
      stubs: { PageLayout: defineComponent({ template: '<div><slot /></div>' }) },
    },
  })
  await flushPromises()
}
const selectDate = async (date: string) => {
  wrapper.findComponent(DateRail).vm.$emit('update:modelValue', date)
  await flushPromises()
}
const click = async (text: string) => {
  await wrapper.findAll('button').find(b => b.text().includes(text))!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  generateSession.mockReset()
  toast.error.mockClear()
  api.getSession.mockResolvedValue(null)
  api.listSessionDates.mockResolvedValue([])
  api.listHistoryDates.mockResolvedValue([today, yesterday])
  api.getDailyReviewWords.mockResolvedValue([{}])
})
afterEach(() => wrapper.unmount())

describe('生成期间切换日期', () => {
  it('结果归到发起时的日期，不显示在当前日期下', async () => {
    const pending = deferred<AiReviewSession>()
    generateSession.mockReturnValue(pending.promise)
    await mountPage()
    await click('生成 AI 复习')
    await selectDate(yesterday)
    pending.resolve(makeSession(today, '今天的题'))
    await flushPromises()

    expect(wrapper.text()).not.toContain('今天的题')
    expect([...wrapper.findComponent(DateRail).props('sessionDates')]).toEqual([today])
  })

  it('另一个日期可以照常生成', async () => {
    generateSession.mockReturnValue(deferred<AiReviewSession>().promise)
    await mountPage()
    await click('生成 AI 复习')
    await selectDate(yesterday)
    generateSession.mockResolvedValue(makeSession(yesterday, '昨天的题'))
    await click('生成 AI 复习')
    expect(wrapper.text()).toContain('昨天的题')
  })

  it('离开后生成失败用 toast 说明是哪天，不显示在当前日期下', async () => {
    const pending = deferred<AiReviewSession>()
    generateSession.mockReturnValue(pending.promise)
    await mountPage()
    await click('生成 AI 复习')
    await selectDate(yesterday)
    pending.reject(new Error('上游超时'))
    await flushPromises()
    expect(wrapper.text()).not.toContain('上游超时')
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(today))
  })
})

describe('加载', () => {
  it('较早日期的响应后到时被丢弃', async () => {
    const slow = deferred<AiReviewSession>()
    await mountPage()
    api.getSession.mockReturnValueOnce(slow.promise)
    await selectDate(yesterday)
    api.getSession.mockResolvedValueOnce(makeSession(today, '今天的题'))
    await selectDate(today)
    slow.resolve(makeSession(yesterday, '昨天的题'))
    await flushPromises()
    expect(wrapper.text()).toContain('今天的题')
    expect(wrapper.text()).not.toContain('昨天的题')
  })

  it('加载失败时只显示错误和重试，不残留上一个日期的题目，也不谎称还没生成', async () => {
    api.getSession.mockResolvedValueOnce(makeSession(today, '今天的题'))
    await mountPage()
    api.getSession.mockRejectedValueOnce(new Error('读取失败'))
    await selectDate(yesterday)
    expect(wrapper.text()).toContain('读取失败')
    expect(wrapper.text()).not.toContain('今天的题')
    expect(wrapper.text()).not.toContain('尚未生成')

    api.getSession.mockResolvedValueOnce(makeSession(yesterday, '昨天的题'))
    await click('重试')
    expect(wrapper.text()).toContain('昨天的题')
    expect(wrapper.text()).not.toContain('读取失败')
  })
})

describe('重新生成', () => {
  beforeEach(async () => {
    api.getSession.mockResolvedValue(makeSession(today, '旧题'))
    await mountPage()
  })

  it('新题的答案收起、输入框清空', async () => {
    await wrapper.find('textarea').setValue('旧译文')
    await click('查看答案')
    generateSession.mockResolvedValue(makeSession(today, '新题', `${today}T11:00:00Z`))
    await click('重新生成')
    expect(wrapper.text()).toContain('新题')
    expect(wrapper.text()).not.toContain('答案-新题')
    expect(wrapper.find('textarea').element.value).toBe('')
  })

  it('失败时提示原因，旧题保留', async () => {
    generateSession.mockRejectedValue(new Error('上游超时'))
    await click('重新生成')
    expect(wrapper.text()).toContain('上游超时')
    expect(wrapper.text()).toContain('旧题')
  })
})
