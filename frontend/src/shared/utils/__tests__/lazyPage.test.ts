// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { h, type Component } from 'vue'

const staleChunk = () => Promise.reject(new Error('Unable to preload CSS for /css/ReviewPage-old.css'))
const reload = vi.fn()

/** 模拟一次整页加载：内存状态清空，sessionStorage 保留 */
async function openPage(loader: () => Promise<{ default: Component }>) {
  vi.resetModules()
  const { lazyPage } = await import('../lazyPage')
  const open = async () => {
    const page = lazyPage(loader)
    const wrapper = mount({ render: () => h(page) })
    await flushPromises()
    return wrapper
  }
  return { open, wrapper: await open() }
}
const showsError = (wrapper: { text: () => string }) => wrapper.text().includes('页面加载失败')

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.spyOn(window.location, 'reload').mockImplementation(reload)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  reload.mockClear()
  sessionStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('正常加载时直接显示页面', async () => {
  const { wrapper } = await openPage(async () => ({ __esModule: true, default: { render: () => h('p', '复习') } }))
  expect(wrapper.text()).toBe('复习')
  expect(reload).not.toHaveBeenCalled()
})

it('旧 chunk 失效时刷新整页；刷新完成前同时失败的其他组件不重复刷新、也不闪错误页', async () => {
  const { open, wrapper } = await openPage(staleChunk)
  const sidebar = await open()
  expect(reload).toHaveBeenCalledTimes(1)
  expect(showsError(wrapper) || showsError(sidebar)).toBe(false)
})

it('刷新后仍失败则显示错误页，不会循环刷新；隔久了再次发版仍会自动刷新', async () => {
  await openPage(staleChunk)
  vi.advanceTimersByTime(20_000)
  expect(showsError((await openPage(staleChunk)).wrapper)).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(10 * 60_000)
  await openPage(staleChunk)
  expect(reload).toHaveBeenCalledTimes(2)
})

it('断网时不刷新，否则整个标签页会变成浏览器错误页', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  expect(showsError((await openPage(staleChunk)).wrapper)).toBe(true)
  expect(reload).not.toHaveBeenCalled()
})

it('用户在离开确认里选了留下：不会一直停在骨架屏', async () => {
  const { wrapper } = await openPage(staleChunk)
  vi.advanceTimersByTime(5_000)
  await flushPromises()
  expect(showsError(wrapper)).toBe(true)
})
