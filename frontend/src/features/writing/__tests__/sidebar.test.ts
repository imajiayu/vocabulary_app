// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { addFolder, addPrompt, addSession, api, db, deferred, resetBackend } from './fakeBackend'
import { mountWriting, toast, type WritingHarness } from './mountWriting'
import { useConfirmState } from '@/shared/composables/useConfirm'

vi.mock('@/shared/api/writing', async () => ({ WritingApi: (await import('./fakeBackend')).api }))
vi.mock('@/shared/services/writing-ai', async () => (await import('./fakeBackend')).ai)

beforeEach(() => {
  localStorage.clear()
  resetBackend()
  Object.values(toast).forEach(fn => fn.mockReset())
  addFolder(1, '交通')
  addPrompt(1, { folder_id: 1 })
  addPrompt(2)
})

const fail = async () => { throw new Error('Failed to fetch') }
const modal = () => document.querySelector<HTMLElement>('.modal-content')!
const submitButton = () => modal().querySelector<HTMLButtonElement>('.btn--primary')!

async function type(el: HTMLTextAreaElement, value: string) {
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flushPromises()
}

async function openFolder(page: WritingHarness) {
  await page.wrapper.find('.folder-header').trigger('click')
}

describe('写作侧栏', () => {
  it('写操作期间和之后，展开的文件夹、练习记录都不收起', async () => {
    addSession(10, 2)
    const page = await mountWriting()
    await openFolder(page)
    await page.promptItem(2).find('.prompt-header').trigger('click')
    const moving = deferred<void>()
    api.movePrompt.mockImplementationOnce(async (id, folderId) => {
      await moving.promise
      db.prompts.find(p => p.id === id)!.folder_id = folderId
    })
    await page.promptItem(1).find('.move-btn').trigger('click')
    await page.promptItem(1).find('.move-menu-item').trigger('click')
    expect(page.wrapper.find('.folder-item.is-expanded').exists()).toBe(true)
    moving.resolve()
    await flushPromises()

    expect(page.wrapper.find('.folder-item.is-expanded').exists()).toBe(true)
    expect(page.promptItem(2).find('.sessions-list').exists()).toBe(true)
  })

  it('没打开任何会话时删除一条练习记录，列表里随即消失', async () => {
    addSession(10, 2)
    addSession(11, 2)
    const page = await mountWriting()
    await page.promptItem(2).find('.prompt-header').trigger('click')
    await page.promptItem(2).find('.session-delete').trigger('click')
    useConfirmState().respond(true)
    await flushPromises()
    expect(db.sessions.map(s => s.id)).toEqual([10])
    expect(page.promptItem(2).findAll('.session-row')).toHaveLength(1)
  })

  it('改题保存失败：弹窗和改好的文字都还在，可以重试', async () => {
    api.updatePrompt.mockImplementationOnce(fail)
    const page = await mountWriting()
    await page.promptItem(2).find('.edit-btn').trigger('click')
    await type(modal().querySelector('textarea')!, '改过的题干')
    submitButton().click()
    await flushPromises()

    expect(toast.error).toHaveBeenCalled()
    expect(modal().querySelector('textarea')!.value).toBe('改过的题干')
    submitButton().click()
    await flushPromises()
    expect(db.prompts.find(p => p.id === 2)!.prompt_text).toBe('改过的题干')
    expect(modal()).toBeNull()
  })

  it('新建题目失败：按钮恢复可点，重试成功；所选文件夹自动展开', async () => {
    api.createPrompt.mockImplementationOnce(fail)
    const page = await mountWriting()
    await page.wrapper.find('.header-btn--primary').trigger('click')
    await type(modal().querySelector('textarea')!, '新题')
    const select = modal().querySelector('select')!
    select.selectedIndex = 1
    select.dispatchEvent(new Event('change'))
    submitButton().click()
    await flushPromises()

    expect(submitButton().disabled).toBe(false)
    expect(modal().querySelector('textarea')!.value).toBe('新题')
    submitButton().click()
    await flushPromises()
    expect(modal()).toBeNull()
    expect(db.prompts.map(p => p.prompt_text)).toContain('新题')
    expect(page.wrapper.find('.folder-item.is-expanded').text()).toContain('新题')
  })

  it('文件夹重命名失败：输入框和新名字都还在', async () => {
    api.updateFolder.mockImplementationOnce(fail)
    const page = await mountWriting()
    await page.wrapper.find('.folder-item .action-btn').trigger('click')
    const input = page.wrapper.find<HTMLInputElement>('.folder-edit-input')
    await input.setValue('城市交通')
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('keyup', { key: 'Enter' })
    await flushPromises()
    expect(toast.error).toHaveBeenCalled()
    expect(page.wrapper.find<HTMLInputElement>('.folder-edit-input').element.value).toBe('城市交通')
  })

  it('连按回车只建一个文件夹', async () => {
    const page = await mountWriting()
    await page.wrapper.findAll('.header-btn')[1].trigger('click')
    const input = page.wrapper.find('.new-folder-input input')
    await input.setValue('教育')
    for (const event of ['keydown', 'keyup', 'keydown', 'keyup']) void input.trigger(event, { key: 'Enter' })
    await flushPromises()
    expect(db.folders.filter(f => f.name === '教育')).toHaveLength(1)
  })

  it('每次展开只加载一遍数据', async () => {
    await mountWriting()
    expect(api.getSessions).toHaveBeenCalledTimes(1)
  })
})

describe('一步操作失败', () => {
  it('打开练习失败时提示，再点一次能打开', async () => {
    addSession(10, 2)
    const page = await mountWriting()
    api.getSession.mockRejectedValueOnce(new Error('network'))
    await page.clickSession(2)
    expect(toast.error).toHaveBeenCalledTimes(1)
    await page.clickSession(2)
    expect(page.workspace.exists()).toBe(true)
  })
})

describe('题目笔记', () => {
  async function editNotes(page: WritingHarness, text: string) {
    await page.clickButton('笔记')
    await page.clickButton('编辑')
    await page.workspace.find('.notes-textarea').setValue(text)
  }

  it('保存失败：留在编辑态并提示；重试成功后显示新内容', async () => {
    addSession(10, 2)
    api.updatePromptNotes.mockImplementationOnce(fail)
    const page = await mountWriting()
    await page.clickSession(2)
    await editNotes(page, '下次先写主题句')
    await page.clickButton('保存')

    expect(toast.error).toHaveBeenCalled()
    expect(page.workspace.find<HTMLTextAreaElement>('.notes-textarea').element.value).toBe('下次先写主题句')

    await page.clickButton('保存')
    expect(page.workspace.find('.notes-text').text()).toBe('下次先写主题句')
    expect(db.prompts.find(p => p.id === 2)!.notes).toBe('下次先写主题句')
  })

  it('没保存就切到别的面板或别的会话，回来接着写', async () => {
    addSession(10, 2)
    addSession(11, 2)
    const page = await mountWriting()
    await page.clickSession(2)
    await editNotes(page, '写到一半的复盘')
    await page.clickButton('大纲')
    await page.clickButton('笔记')
    expect(page.workspace.find<HTMLTextAreaElement>('.notes-textarea').element.value).toBe('写到一半的复盘')

    await page.clickSession(2, 1)
    await page.clickButton('笔记')
    expect(page.workspace.find<HTMLTextAreaElement>('.notes-textarea').element.value).toBe('写到一半的复盘')
  })
})
