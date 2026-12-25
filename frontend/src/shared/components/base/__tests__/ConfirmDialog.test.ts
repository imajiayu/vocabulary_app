// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ConfirmDialog from '../ConfirmDialog.vue'
import { useConfirm } from '@/shared/composables/useConfirm'

const { confirm } = useConfirm()
let wrapper: VueWrapper
let trigger: HTMLButtonElement

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === text)!
const press = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  document.activeElement!.dispatchEvent(event)
  return event
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  trigger = document.body.appendChild(document.createElement('button'))
  trigger.focus()
  wrapper = mount(ConfirmDialog, { attachTo: document.body })
})
afterEach(() => {
  wrapper.unmount()
  trigger.remove()
})

describe('ConfirmDialog', () => {
  it('点确定 resolve true，点取消 resolve false', async () => {
    for (const [text, expected] of [['确定', true], ['取消', false]] as const) {
      const result = confirm('继续？')
      await nextTick()
      button(text).click()
      expect(await result).toBe(expected)
      await nextTick()
    }
  })

  it('打开时焦点落在确定按钮，危险操作落在取消按钮', async () => {
    const plain = confirm('继续？')
    await flush()
    expect(document.activeElement).toBe(button('确定'))
    button('确定').click()
    await plain
    await flush()

    confirm({ message: '删除？', danger: true })
    await flush()
    expect(document.activeElement).toBe(button('取消'))
    button('取消').click()
  })

  it('关闭后焦点回到触发按钮', async () => {
    const result = confirm('继续？')
    await flush()
    button('确定').click()
    await result
    await flush()
    expect(document.activeElement).toBe(trigger)
  })

  it('Tab 在对话框内首尾循环', async () => {
    confirm('继续？')
    await flush()

    expect(press('Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(button('取消'))
    expect(press('Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(button('确定'))
    button('确定').click()
  })

  it('Esc 取消，按键不冒泡到页面', async () => {
    const leaked: string[] = []
    const onKeydown = (e: KeyboardEvent) => leaked.push(e.key)
    document.addEventListener('keydown', onKeydown)

    const result = confirm('继续？')
    await flush()
    press('a')
    press('Escape')
    expect(await result).toBe(false)

    document.removeEventListener('keydown', onKeydown)
    expect(leaked).toEqual([])
  })
})
