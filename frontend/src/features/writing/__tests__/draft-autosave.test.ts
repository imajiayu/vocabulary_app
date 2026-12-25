// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { FEEDBACK, addPrompt, addSession, api, deferred, real, resetBackend, session } from './fakeBackend'
import { mountWriting, toast } from './mountWriting'
import { useConfirmState } from '@/shared/composables/useConfirm'

vi.mock('@/shared/api/writing', async () => ({ WritingApi: (await import('./fakeBackend')).api }))
vi.mock('@/shared/services/writing-ai', async () => (await import('./fakeBackend')).ai)

const DRAFT = 'Many people believe that cities should invest in trains.\n\nHowever, roads still matter a lot.'
const offline = async () => { throw new Error('Failed to fetch') }
const draftKeys = () => Object.keys(localStorage).filter(k => k.startsWith('writing.draft.'))

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  resetBackend()
  Object.values(toast).forEach(fn => fn.mockReset())
  addPrompt(1)
  addPrompt(2)
})
afterEach(() => { vi.useRealTimers() })

describe('未提交的内容不会丢', () => {
  it('写到一半切到「单词」再回来，正文还在', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(DRAFT)
    await page.switchTab('words')
    await page.switchTab('writing')
    await page.toggleSidebar()
    await page.clickSession(1)
    expect(page.essay.element.value).toBe(DRAFT)
  })

  it('点别的会话或点当前会话行取消选中，再打开时正文还在', async () => {
    addSession(10, 1)
    addSession(20, 2)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(DRAFT)
    await page.clickSession(2)
    expect(page.essay.element.value).toBe('')
    await page.clickSession(1)
    expect(page.essay.element.value).toBe(DRAFT)
    await page.clickSession(1)
    await page.clickSession(1)
    expect(page.essay.element.value).toBe(DRAFT)
    expect(session(20).draft_content).toBeNull()
  })

  it.each([
    ['outline', 'outline'],
    ['writing', 'draft_content'],
    ['revision', 'final_content'],
  ] as const)('断网时 %s 阶段刷新页面，从本地恢复并在联网后补写 %s', async (status, field) => {
    addSession(10, 1, { status, draft_content: status === 'revision' ? 'old draft' : null, feedback: FEEDBACK })
    api.updateSession.mockImplementation(offline)

    const page = await mountWriting()
    await page.clickSession(1)
    const editor = () => status === 'outline' ? page.outline : page.essay
    await editor().setValue(DRAFT)
    page.unmount()
    await flushPromises()
    expect(session(10)[field]).toBeNull()

    api.updateSession.mockImplementation(real.updateSession)
    const reopened = await mountWriting()
    await reopened.clickSession(1)
    const restored = status === 'outline' ? reopened.outline : reopened.essay
    expect(restored.element.value).toBe(DRAFT) // 大纲恢复后是编辑态，不是预览态

    await vi.advanceTimersByTimeAsync(10_000)
    expect(session(10)).toMatchObject({ status, [field]: DRAFT })
    // 修改阶段只写终稿，初稿要留给反馈面板对齐段落
    if (status === 'revision') expect(session(10).draft_content).toBe('old draft')
    expect(draftKeys()).toEqual([])
  })

  it('连续输入时节流写库，不打断正在输入的内容', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    let text = ''
    for (let i = 0; i < 20; i++) {
      text += `word${i} `
      await page.essay.setValue(text)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(session(10).draft_content).toContain('word5')
    expect(api.updateSession.mock.calls.length).toBeLessThanOrEqual(4)
    expect(page.essay.element.value).toBe(text)
  })

  it('页面转入后台时立即写库', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(DRAFT)
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    hidden.mockRestore()
    expect(session(10).draft_content).toBe(DRAFT)
  })

  it('自动保存还在路上时提交：库里留下的是提交的内容', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue('half finished')
    const slow = deferred<void>()
    api.updateSession.mockImplementationOnce(async (id, payload) => { await slow.promise; return real.updateSession(id, payload) })
    await vi.advanceTimersByTimeAsync(10_000)
    await page.essay.setValue(DRAFT)
    await page.clickButton('提交初稿')
    slow.resolve()
    await flushPromises()
    expect(session(10)).toMatchObject({ status: 'feedback', draft_content: DRAFT })
    expect(page.essay.exists()).toBe(false) // 已进入反馈视图
  })

  it('保存还在路上时切走又切回：读到的是新内容', async () => {
    addSession(10, 1, { draft_content: 'old text' })
    addSession(20, 2)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(DRAFT)
    const writing = deferred<void>()
    const reading = deferred<void>()
    api.updateSession.mockImplementationOnce(async (id, payload) => { await writing.promise; return real.updateSession(id, payload) })
    await page.clickSession(2)
    api.getSession.mockImplementationOnce(async (id) => { const row = await real.getSession(id); await reading.promise; return row })
    await page.clickSession(1)
    writing.resolve()
    await flushPromises()
    reading.resolve()
    await flushPromises()
    expect(page.essay.element.value).toBe(DRAFT)
  })

  it('提交成功后清掉本地草稿', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(DRAFT)
    expect(draftKeys()).toHaveLength(1)
    await page.clickButton('提交初稿')
    expect(session(10)).toMatchObject({ status: 'feedback', draft_content: DRAFT })
    expect(draftKeys()).toEqual([])
  })

  it('删除会话时一并清掉它的本地草稿', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(DRAFT)
    await page.promptItem(1).find('.session-delete').trigger('click')
    useConfirmState().respond(true)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(draftKeys()).toEqual([])
  })
})

describe('本地与库里版本不同', () => {
  async function leaveUnsynced(text: string) {
    api.updateSession.mockImplementation(offline)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue(text)
    page.unmount()
    await flushPromises()
    api.updateSession.mockImplementation(real.updateSession)
  }

  it('本机已同步过，之后别的设备又写了：用库里的', async () => {
    addSession(10, 1)
    const page = await mountWriting()
    await page.clickSession(1)
    await page.essay.setValue('synced here')
    page.unmount()
    await flushPromises()
    session(10).draft_content = 'continued on the phone'

    const reopened = await mountWriting()
    await reopened.clickSession(1)
    expect(reopened.essay.element.value).toBe('continued on the phone')
  })

  it.each([
    [false, 'written on another device'],
    [true, 'typed offline here'],
  ])('两边都有对方没有的改动：先显示云端并询问，选本机=%s', async (keepLocal, expected) => {
    addSession(10, 1)
    await leaveUnsynced('typed offline here')
    session(10).draft_content = 'written on another device'

    const page = await mountWriting()
    await page.clickSession(1)
    expect(page.essay.element.value).toBe('written on another device')
    expect(useConfirmState().isOpen.value).toBe(true)
    useConfirmState().respond(keepLocal)
    await flushPromises()
    expect(page.essay.element.value).toBe(expected)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(session(10).draft_content).toBe(expected)
  })
})
