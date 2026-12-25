// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import {
  FEEDBACK, SCORES, addPrompt, addSession, ai, api, db, deferred, real, resetBackend, session,
} from './fakeBackend'
import { mountWriting, toast } from './mountWriting'
import type { ParagraphFeedback, WritingScores } from '@/shared/types/writing'

vi.mock('@/shared/api/writing', async () => ({ WritingApi: (await import('./fakeBackend')).api }))
vi.mock('@/shared/services/writing-ai', async () => (await import('./fakeBackend')).ai)

const ESSAY_A = 'Many people believe that cities should invest in trains.\n\nHowever, roads still matter a lot.'
const ESSAY_B = 'Old essay about education that was already finished last week by me.'

beforeEach(() => {
  localStorage.clear()
  resetBackend()
  Object.values(toast).forEach(fn => fn.mockReset())
  addPrompt(1)
  addPrompt(2)
})

describe('等待 AI 期间切走会话', () => {
  beforeEach(() => {
    addSession(20, 2, {
      status: 'completed', draft_content: ESSAY_B, final_content: ESSAY_B,
      feedback: [{ improved: 'B 的反馈' }], scores: { ...SCORES, summary: 'B 的总结' },
    })
  })

  it('初稿的反馈写进发起提交的会话，不碰当前打开的会话', async () => {
    addSession(10, 1)
    const pending = deferred<ParagraphFeedback[]>()
    ai.getParagraphFeedback.mockReturnValue(pending.promise)

    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(ESSAY_A)
    await page.clickButton('提交初稿')
    await page.clickSession(2)
    const before = { ...session(20) }

    pending.resolve(FEEDBACK)
    await flushPromises()

    expect(session(10)).toMatchObject({ status: 'feedback', draft_content: ESSAY_A, feedback: FEEDBACK })
    expect(session(20)).toEqual(before)
    expect(page.essay.element.value).toBe(ESSAY_B)
    expect(page.hasButton('重新练习')).toBe(true)
  })

  it('终稿的评分写进发起提交的会话，用的是发起时的题目；离开写作 tab 也不丢', async () => {
    addSession(10, 1, { status: 'revision', draft_content: ESSAY_A, feedback: FEEDBACK })
    const saving = deferred<void>()
    const scoring = deferred<WritingScores>()
    ai.getFinalScores.mockReturnValue(scoring.promise)

    const page = await mountWriting()
    await page.clickSession(1)
    api.updateSession.mockImplementationOnce(async (id, payload) => { await saving.promise; return real.updateSession(id, payload) })
    await page.clickButton('提交终稿')
    await page.clickSession(2)
    saving.resolve()
    await flushPromises()
    await page.switchTab('words')
    scoring.resolve(SCORES)
    await flushPromises()

    expect((ai.getFinalScores.mock.calls[0] as unknown[])[0]).toBe('题目1')
    expect(session(10)).toMatchObject({ status: 'completed', scores: { overall: 6 } })
    expect(session(20).scores?.summary).toBe('B 的总结')
  })

  it('等待期间该会话的编辑框锁定，切走再切回仍然锁定，但不影响别的会话', async () => {
    addSession(10, 1)
    addPrompt(3)
    addSession(30, 3)
    const pending = deferred<ParagraphFeedback[]>()
    ai.getParagraphFeedback.mockReturnValue(pending.promise)

    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(ESSAY_A)
    await page.clickButton('提交初稿')
    expect(page.essay.element.disabled).toBe(true)

    await page.clickSession(3)
    expect(page.essay.element.disabled).toBe(false)
    expect(page.hasButton('提交中...')).toBe(false)

    await page.clickSession(1)
    expect(page.essay.element.disabled).toBe(true)
    expect(page.hasButton('提交中...')).toBe(true)
  })

  it('提交失败时停在原阶段，内容还在，可以重试', async () => {
    addSession(10, 1)
    ai.getParagraphFeedback.mockRejectedValueOnce(new Error('上游挂了'))

    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(ESSAY_A)
    await page.clickButton('提交初稿')

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('上游挂了'))
    expect(page.essay.element.value).toBe(ESSAY_A)
    expect(page.essay.element.disabled).toBe(false)

    await page.clickButton('提交初稿')
    expect(session(10).status).toBe('feedback')
    expect(page.hasButton('开始修改')).toBe(true)
  })
})

describe('切换会话时工作区状态', () => {
  it('从修改中的会话切到已完成的会话：只读、可重新练习', async () => {
    addSession(10, 1, { status: 'revision', draft_content: ESSAY_A, feedback: FEEDBACK })
    addSession(20, 2, { status: 'completed', draft_content: ESSAY_B, final_content: ESSAY_B, scores: SCORES })

    const page = await mountWriting()
    await page.clickSession(1)
    expect(page.hasButton('提交终稿')).toBe(true)
    await page.clickSession(2)

    expect(page.essay.element.disabled).toBe(true)
    expect(page.hasButton('提交终稿')).toBe(false)
    expect(page.hasButton('重新练习')).toBe(true)
  })

  it('两个大纲会话互不串内容', async () => {
    addSession(10, 1, { status: 'outline' })
    addSession(20, 2, { status: 'outline' })

    const page = await mountWriting()
    await page.clickSession(1)
    await page.outline.setValue('题目一的大纲')
    await page.clickSession(2)
    expect(page.outline.element.value).toBe('')

    await page.outline.setValue('题目二的大纲')
    await page.clickButton('确认大纲，开始写作')
    expect(session(20)).toMatchObject({ status: 'writing', outline: '题目二的大纲' })
    expect(session(10)).toMatchObject({ status: 'outline', outline: '题目一的大纲' })
  })

  it('点「开始修改」后立刻输入，状态写库返回时不还原正文', async () => {
    addSession(10, 1, { status: 'feedback', draft_content: ESSAY_A, feedback: FEEDBACK })
    const page = await mountWriting()
    await page.clickSession(1)

    const gate = deferred<void>()
    api.updateSession.mockImplementationOnce(async (id, payload) => { await gate.promise; return real.updateSession(id, payload) })
    await page.clickButton('开始修改')
    await page.essay.setValue(ESSAY_A + ' New sentence.')
    gate.resolve()
    await flushPromises()

    expect(page.essay.element.value).toBe(ESSAY_A + ' New sentence.')
    expect(session(10).status).toBe('revision')
  })

  it('计时按会话独立：切到别的会话从零计，切回来接着走', async () => {
    vi.useFakeTimers()
    try {
      addSession(10, 1)
      addSession(20, 2)
      const page = await mountWriting()
      await page.clickSession(1)
      await vi.advanceTimersByTimeAsync(90_000)
      expect(page.wrapper.find('.timer-value').text()).toBe('01:30')

      await page.clickSession(2)
      expect(page.wrapper.find('.timer-value').text()).toBe('00:00')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(page.wrapper.find('.timer-value').text()).toBe('00:05')

      await page.clickSession(1)
      expect(page.wrapper.find('.timer-value').text()).toBe('01:30')
    } finally {
      vi.useRealTimers()
    }
  })

  it('连点两个会话时，先发后到的响应不会顶掉后点的那个', async () => {
    addSession(10, 1, { draft_content: 'essay A' })
    addSession(20, 2, { draft_content: 'essay B' })
    const page = await mountWriting()
    await page.promptItem(1).find('.prompt-header').trigger('click')

    const slow = deferred<void>()
    api.getSession.mockImplementationOnce(async (id) => { await slow.promise; return real.getSession(id) })
    await page.clickSession(1)
    await page.clickSession(2)
    slow.resolve()
    await flushPromises()

    expect(page.essay.element.value).toBe('essay B')
  })
})

describe('评分结果', () => {
  it('总结和逐项点评随评分落库，重开会话仍能看到', async () => {
    addSession(10, 1, { status: 'revision', draft_content: ESSAY_A, feedback: FEEDBACK })
    const page = await mountWriting()
    await page.clickSession(1)
    await page.clickButton('提交终稿')
    expect(page.wrapper.find('.score-summary').text()).toContain('多练论证展开')
    page.unmount()

    const reopened = await mountWriting()
    await reopened.clickSession(1)
    const scores = reopened.wrapper.find('.score-summary').text()
    expect(scores).toContain('多练论证展开')
    expect(scores).toContain('立场清楚但展开不足')
    expect(scores).toContain('从句较少')
  })

  it('旧数据没有总结和点评时照常显示分数', async () => {
    const { summary: _s, feedback: _f, ...legacy } = SCORES
    addSession(10, 1, { status: 'completed', draft_content: ESSAY_A, final_content: ESSAY_A, scores: legacy })
    const page = await mountWriting()
    await page.clickSession(1)
    expect(page.wrapper.find('.score-summary').text()).toContain('6.5')
    expect(page.wrapper.find('.feedback-detail').exists()).toBe(false)
  })
})

describe('选中状态', () => {
  it('写题 1 时删除题 2，不打断正在写的作文', async () => {
    const { useConfirmState } = await import('@/shared/composables/useConfirm')
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue('typing in progress')
    await page.promptItem(2).find('.delete-btn').trigger('click')
    useConfirmState().respond(true)
    await flushPromises()

    expect(db.prompts.map(p => p.id)).toEqual([1])
    expect(page.essay.element.value).toBe('typing in progress')
  })

  it('删除当前题会回到欢迎页', async () => {
    const { useConfirmState } = await import('@/shared/composables/useConfirm')
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.promptItem(1).find('.delete-btn').trigger('click')
    useConfirmState().respond(true)
    await flushPromises()

    expect(page.workspace.exists()).toBe(false)
    expect(page.wrapper.find('.welcome-stage').exists()).toBe(true)
  })

  it('离开写作 tab 再回来，点一次就能打开原来的会话', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.switchTab('words')
    await page.switchTab('writing')
    await page.toggleSidebar()
    expect(page.workspace.exists()).toBe(false)

    await page.clickSession(1)
    expect(page.workspace.exists()).toBe(true)
  })

  it('保存笔记、改题后工作区立即跟着更新', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.promptItem(1).find('.edit-btn').trigger('click')
    const modal = document.querySelector('.modal-content')!
    const textarea = modal.querySelector('textarea')!
    textarea.value = '改过的题干'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()
    modal.querySelector<HTMLButtonElement>('.btn--primary')!.click()
    await flushPromises()

    expect(page.workspace.find('.prompt-bar .prompt-text').text()).toBe('改过的题干')
  })
})
