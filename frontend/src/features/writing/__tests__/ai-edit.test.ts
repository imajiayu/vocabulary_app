// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { FEEDBACK, addPrompt, addSession, ai, deferred, resetBackend, session } from './fakeBackend'
import { mountWriting, toast } from './mountWriting'

vi.mock('@/shared/api/writing', async () => ({ WritingApi: (await import('./fakeBackend')).api }))
vi.mock('@/shared/services/writing-ai', async () => (await import('./fakeBackend')).ai)

const ESSAY = 'First sentence here.\n\nSecond sentence here.'
const OUTLINE = 'Intro: 引出话题\nBody 1: 成本\nBody 2: 环境'

beforeEach(() => {
  localStorage.clear()
  resetBackend()
  Object.values(toast).forEach(fn => fn.mockReset())
  addPrompt(1)
  addPrompt(2)
})

describe('AI 改正文', () => {
  it('等待期间改选别的句子，仍然替换发起时选中的那句', async () => {
    addSession(10, 1, { draft_content: ESSAY })
    const pending = deferred<string>()
    ai.editWritingText.mockReturnValueOnce(pending.promise)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.requestEdit(page.essay.element, 'First sentence')
    await page.select(page.essay.element, 'Second sentence')
    pending.resolve('Opening line')
    await flushPromises()
    expect(page.essay.element.value).toBe('Opening line here.\n\nSecond sentence here.')

    // 替换完成后，等待期间选的那句仍然可以接着改
    await page.sendChat('也改一下')
    expect(page.essay.element.value).toBe('Opening line here.\n\nEDITED here.')
  })

  it('等待期间原句被删掉：不动正文，提示未替换', async () => {
    addSession(10, 1, { draft_content: ESSAY })
    const pending = deferred<string>()
    ai.editWritingText.mockReturnValueOnce(pending.promise)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.requestEdit(page.essay.element, 'First sentence')
    await page.essay.setValue('Totally different text.')
    pending.resolve('Opening line')
    await flushPromises()
    expect(page.essay.element.value).toBe('Totally different text.')
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('未替换'))
    expect(page.workspace.find('.chat-messages').text()).toContain('Opening line') // 结果仍可手动取用
  })

  it('等待期间切到别的会话：结果丢弃，两边正文和聊天都不受影响', async () => {
    addSession(10, 1, { draft_content: ESSAY })
    addSession(20, 2, { draft_content: ESSAY })
    const pending = deferred<string>()
    ai.editWritingText.mockReturnValueOnce(pending.promise)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.requestEdit(page.essay.element, 'First sentence')
    await page.clickSession(2)
    pending.resolve('Opening line')
    await flushPromises()
    expect(page.essay.element.value).toBe(ESSAY)
    expect(page.workspace.find('.chat-messages').text()).not.toContain('Opening line')
    await page.switchTab('words') // 离开时会把未保存的草稿全部写库
    expect(session(10).draft_content).toBe(ESSAY)
    expect(session(20).draft_content).toBe(ESSAY)
  })

  it('反馈阶段让 AI 改原文，改动带进修改阶段，初稿不变', async () => {
    addSession(10, 1, { status: 'feedback', draft_content: ESSAY, feedback: FEEDBACK })
    const page = await mountWriting()
    await page.clickSession(1)
    const original = page.workspace.find('.para-original').element
    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false, toString: () => 'First sentence', anchorNode: original,
    } as unknown as Selection)
    await page.workspace.find('.feedback-scroll').trigger('mouseup')
    vi.mocked(window.getSelection).mockRestore()
    await page.clickButton('改')
    await page.sendChat('改一下')
    await page.clickButton('开始修改')
    expect(page.essay.element.value).toBe('EDITED here.\n\nSecond sentence here.')
    expect(session(10).draft_content).toBe(ESSAY)
  })

  it('改的是 AI 改进版时，只更新该会话的反馈，正文不动', async () => {
    addSession(10, 1, { status: 'feedback', draft_content: ESSAY, feedback: FEEDBACK })
    ai.editWritingText.mockResolvedValueOnce('A $& stronger')
    const page = await mountWriting()
    await page.clickSession(1)
    vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false, toString: () => 'Improved', anchorNode: page.workspace.findAll('.para-improved')[1].element,
    } as unknown as Selection)
    await page.workspace.find('.feedback-scroll').trigger('mouseup')
    vi.mocked(window.getSelection).mockRestore()
    await page.clickButton('改')
    await page.sendChat('改一下')
    expect(session(10).feedback!.map(f => f.improved)).toEqual([
      'Improved first paragraph.', 'A $& stronger second paragraph.',
    ])
    expect(session(10)).toMatchObject({ draft_content: ESSAY, final_content: null })
  })

  it('修改阶段发给 AI 的是编辑框里的实时文本', async () => {
    addSession(10, 1, { status: 'revision', draft_content: ESSAY, feedback: FEEDBACK })
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue('Rewritten essay text.')
    await page.sendChat('第二段够不够？')
    expect(ai.streamWritingQuestion.mock.calls[0][1]).toBe('Rewritten essay text.')
    await page.requestEdit(page.essay.element, 'Rewritten')
    expect((ai.editWritingText.mock.calls[0] as unknown[])[1]).toBe('Rewritten essay text.')
  })
})

describe('AI 改大纲', () => {
  async function openOutline() {
    addSession(10, 1, { status: 'outline' })
    const page = await mountWriting()
    await page.clickSession(1)
    await page.outline.setValue(OUTLINE)
    return page
  }

  it('发给 AI 的是正在编辑的大纲', async () => {
    const page = await openOutline()
    await page.sendChat('结构合理吗？')
    expect(ai.streamOutlineQuestion.mock.calls[0][1]).toBe(OUTLINE)
    await page.requestEdit(page.outline.element, '成本')
    expect((ai.editOutlineText.mock.calls[0] as unknown[])[1]).toBe(OUTLINE)
  })

  it('等待期间在前面插入文字、又点了一下光标，仍替换原来那处', async () => {
    const page = await openOutline()
    const pending = deferred<{ reply: string; modified: string }>()
    ai.editOutlineText.mockReturnValueOnce(pending.promise)
    await page.requestEdit(page.outline.element, 'Body 1: 成本')
    await page.outline.setValue('立场：同意\n' + OUTLINE)
    page.outline.element.setSelectionRange(0, 0)
    await page.outline.trigger('mouseup')
    pending.resolve({ reply: '改好了', modified: 'Body 1: 建设成本' })
    await flushPromises()

    await page.clickButton('编辑')
    expect(page.outline.element.value).toBe('立场：同意\nIntro: 引出话题\nBody 1: 建设成本\nBody 2: 环境')
  })

  it('等待期间原文被改掉：不动大纲，提示未替换', async () => {
    const page = await openOutline()
    const pending = deferred<{ reply: string; modified: string }>()
    ai.editOutlineText.mockReturnValueOnce(pending.promise)
    await page.requestEdit(page.outline.element, 'Body 1: 成本')
    await page.outline.setValue('全部重写')
    pending.resolve({ reply: '改好了', modified: 'Body 1: 建设成本' })
    await flushPromises()
    expect(page.outline.element.value).toBe('全部重写')
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('未替换'))
  })
})

describe('输入法组合中按回车', () => {
  it.each([
    ['Chrome：组合未结束', { isComposing: true }],
    ['Safari：组合已结束但 keyCode 仍是 229', { keyCode: 229 }],
  ])('%s → 不发送', async (_label, init) => {
    addSession(10, 1, { draft_content: ESSAY })
    const page = await mountWriting()
    await page.clickSession(1)
    const input = page.workspace.find('.chat-input input')
    await input.setValue('这句的 grammar')
    await input.trigger('keydown', { key: 'Enter', ...init })
    await input.trigger('keyup', { key: 'Enter' })
    await flushPromises()
    expect(ai.streamWritingQuestion).not.toHaveBeenCalled()

    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(ai.streamWritingQuestion).toHaveBeenCalledTimes(1)
  })
})
