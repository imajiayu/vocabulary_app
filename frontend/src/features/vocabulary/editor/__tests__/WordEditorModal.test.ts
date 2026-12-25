// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import type { Word } from '@/shared/types'

const words = vi.hoisted(() => ({
  updateWordDirect: vi.fn(async () => ({})),
  deleteWordDirect: vi.fn(async () => {}),
  getRelatedWordsDirect: vi.fn(async () => []),
}))
vi.mock('@/shared/api', () => ({ api: { words } }))
vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({ settings: ref({}), loadSettings: async () => ({ sourceSettings: {} }) }),
}))
vi.mock('@/shared/utils/audio/ttsCacheCleanup', () => ({ deleteTtsCacheForWord: vi.fn() }))

import WordEditorModal from '../WordEditorModal.vue'
import ConfirmDialog from '@/shared/components/base/ConfirmDialog.vue'
import { useWordEditorStore } from '../../stores/wordEditor'
import { useKeyboardManager } from '@/shared/composables/useKeyboardManager'

const word = {
  id: 7, word: 'abandon', definition: { definitions: ['放弃'] }, source: 'IELTS', ease_factor: 2.5,
  stop_review: 0, stop_spell: 0, lapse: 0, spell_strength: 1, repetition: 1, interval: 1,
  next_review: '2026-12-30', date_added: '2026-12-01', updated_at: '2026-12-01',
} as Word

const mounted: VueWrapper[] = []
const mountHost = (component: object) => {
  const wrapper = mount(component as never, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === text)!
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  history.replaceState(null, '', '/management')
  window.scrollTo = vi.fn()
  Object.defineProperty(window, 'scrollY', { value: 1500, configurable: true })
})
afterEach(() => mounted.splice(0).forEach(w => w.unmount()))

describe('离开页面', () => {
  it('打开时离开：解除 body 锁定、关闭弹窗，且不把新页面滚到旧位置', async () => {
    const store = useWordEditorStore()
    const host = mountHost(WordEditorModal)
    store.open(word)
    const onClose = vi.fn()
    store.onClose(onClose)
    await nextTick()
    expect(document.body.style.position).toBe('fixed')

    history.pushState(null, '', '/')
    host.unmount()

    expect(document.body.style.cssText).toBe('')
    expect(window.scrollTo).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(store.isOpen).toBe(false)
  })

  it('没有宿主时迟到的打开请求，不会在下一个页面弹出来', async () => {
    const store = useWordEditorStore()
    mountHost(WordEditorModal).unmount()
    store.open(word)

    mountHost(WordEditorModal)
    await nextTick()

    expect(store.isOpen).toBe(false)
    expect(document.querySelector('.modal-content')).toBeNull()
  })

  it('原地关闭时恢复滚动位置', async () => {
    const store = useWordEditorStore()
    mountHost(WordEditorModal)
    store.open(word)
    await nextTick()

    store.close()
    await nextTick()

    expect(document.body.style.cssText).toBe('')
    expect(window.scrollTo).toHaveBeenCalledWith(0, 1500)
  })
})

describe('删除单词', () => {
  async function openDeleteConfirm() {
    const store = useWordEditorStore()
    mountHost(ConfirmDialog)
    mountHost(WordEditorModal)
    store.open(word)
    await nextTick()
    button('删除单词').focus()
    button('删除单词').click()
    await flush()
    return store
  }

  it('确认框取消后编辑弹窗仍锁定滚动，焦点回到删除按钮', async () => {
    const store = await openDeleteConfirm()

    button('取消').click()
    await flush()

    expect(words.deleteWordDirect).not.toHaveBeenCalled()
    expect(store.isOpen).toBe(true)
    expect(document.body.style.position).toBe('fixed')
    expect(document.activeElement).toBe(button('删除单词'))
  })

  it('确认框能收到键盘事件：Esc 只关掉确认框', async () => {
    const store = await openDeleteConfirm()

    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()

    expect(document.querySelector('[role="dialog"][aria-modal]')).toBeNull()
    expect(store.isOpen).toBe(true)
  })

  it('等待确认期间弹窗换了词，不删错', async () => {
    const store = await openDeleteConfirm()
    store.open({ ...word, id: 8 })

    button('确定').click()
    await flush()

    expect(words.deleteWordDirect).not.toHaveBeenCalled()
  })
})

it('弹窗和确认框打开期间，页面快捷键不响应；都关掉后恢复', async () => {
  const onEnter = vi.fn()
  mountHost({
    setup() { useKeyboardManager().registerKeys({ Enter: onEnter }) },
    template: '<div />',
    render: () => null,
  })
  const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  const store = useWordEditorStore()
  mountHost(ConfirmDialog)
  mountHost(WordEditorModal)

  store.open(word)
  await nextTick()
  press()
  button('删除单词').click()
  await flush()
  press()
  button('取消').click()
  await flush()
  press()
  expect(onEnter).not.toHaveBeenCalled()

  store.close()
  await nextTick()
  press()
  expect(onEnter).toHaveBeenCalledTimes(1)
})
