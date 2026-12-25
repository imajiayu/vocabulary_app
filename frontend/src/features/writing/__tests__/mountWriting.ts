/**
 * 挂载真实的 HomePage（侧栏 + 写作页 + context 都是真的），停在写作 tab。
 * 再挂一次就等价于用户刷新页面：组件内存全部丢失，只剩 localStorage 和库。
 */
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, vi } from 'vitest'
import HomePage from '@/pages/HomePage.vue'
import { spyToast } from '@/shared/testing/spyToast'

enableAutoUnmount(afterEach)

export const toast = spyToast()

const STUBS = {
  WordIndex: true, SpeakingIndex: true, SpeakingSidebar: true, SettingsPage: true,
  CourseIndexPage: true, MainNavigation: true, UserProfile: true,
}

export async function mountWriting() {
  localStorage.setItem('activeTab', 'writing')
  localStorage.setItem('writingSidebarExpanded', 'false')
  const wrapper = mount(HomePage, {
    attachTo: document.body,
    global: { stubs: STUBS },
  })
  // 侧栏和写作页是异步组件，等它们加载完
  await vi.dynamicImportSettled()
  await flushPromises()
  const page = new WritingHarness(wrapper)
  await page.toggleSidebar()
  return page
}

export class WritingHarness {
  constructor(readonly wrapper: VueWrapper) {}

  unmount() {
    this.wrapper.unmount()
  }

  async toggleSidebar() {
    document.querySelector<HTMLButtonElement>('.desktop-tab')!.click()
    await flushPromises()
  }

  async switchTab(tab: string) {
    this.wrapper.findComponent({ name: 'MainNavigation' }).vm.$emit('tab-change', tab)
    await flushPromises()
  }

  promptItem(promptId: number) {
    const item = this.wrapper.findAll('.prompt-item')
      .find(w => w.find('.prompt-header .prompt-text').text() === `题目${promptId}`)
    if (!item) throw new Error(`侧栏里没有题目${promptId}`)
    return item
  }

  /** 点题目下的第 index 条练习记录（记录按新到旧排列） */
  async clickSession(promptId: number, index = 0) {
    if (!this.promptItem(promptId).find('.sessions-list').exists()) {
      await this.promptItem(promptId).find('.prompt-header').trigger('click')
      await flushPromises()
    }
    await this.promptItem(promptId).findAll('.session-row')[index].trigger('click')
    await flushPromises()
  }

  get workspace() { return this.wrapper.find('.writing-workspace') }
  get essay() { return this.wrapper.find<HTMLTextAreaElement>('.editor-textarea') }
  get outline() { return this.wrapper.find<HTMLTextAreaElement>('.outline-textarea') }

  hasButton(label: string) {
    return this.workspace.findAll('button').some(b => b.text() === label)
  }

  async clickButton(label: string) {
    const button = this.workspace.findAll('button').find(b => b.text() === label)
    if (!button) throw new Error(`工作区里没有「${label}」按钮`)
    await button.trigger('click')
    await flushPromises()
  }

  /** 选中 textarea 里的一段文字，对 AI 面板选「改」并发出指令；不等 AI 返回 */
  async requestEdit(textarea: HTMLTextAreaElement, text: string, instruction = '改一下') {
    await this.select(textarea, text)
    await this.clickButton('改')
    await this.sendChat(instruction)
  }

  async select(textarea: HTMLTextAreaElement, text: string) {
    const start = textarea.value.indexOf(text)
    if (start === -1) throw new Error(`文本里没有「${text}」`)
    textarea.setSelectionRange(start, start + text.length)
    textarea.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await flushPromises()
  }

  async sendChat(text: string) {
    await this.workspace.find('.chat-input input').setValue(text)
    await this.workspace.find('.send-btn').trigger('click')
    await flushPromises()
  }
}
