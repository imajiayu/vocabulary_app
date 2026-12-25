// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, RouterLinkStub } from '@vue/test-utils'

const speak = vi.hoisted(() => vi.fn())
vi.mock('@/features/courses/composables/useCourseTts', () => ({ useCourseTts: () => ({ speak }) }))
vi.mock('@/features/courses/composables/useCourseProgress', () => ({
  useCourseProgress: () => ({ isCompleted: () => false, toggleLesson: vi.fn(), fetchProgress: async () => {} }),
}))

import CourseIndexPage from '../CourseIndexPage.vue'

let wide: boolean
let notifyWidthChange: () => void
const resizeTo = async (isWide: boolean) => {
  wide = isWide
  notifyWidthChange()
  await flushPromises()
}
const mountPage = async () => {
  const page = mount(CourseIndexPage, {
    props: { courseId: 'ukrainian', embedded: true },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await flushPromises()
  return page
}
const isOpen = (page: Awaited<ReturnType<typeof mountPage>>) => page.find('#alphabet-panel').exists()

enableAutoUnmount(afterEach)
beforeEach(() => {
  localStorage.clear()
  speak.mockClear()
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return wide },
    addEventListener: (_: string, fn: () => void) => { notifyWidthChange = fn },
    removeEventListener: () => {},
  }))
})
afterEach(() => vi.unstubAllGlobals())

it('宽屏：字母表默认展开，点字母播放例词，收起后下次仍是收起', async () => {
  wide = true
  const page = await mountPage()
  expect(page.findAll('.alphabet-cell')).toHaveLength(33)

  await page.find('.alphabet-cell').trigger('click')
  expect(speak).toHaveBeenCalledWith('автобус')

  await page.find('.alphabet-close').trigger('click')
  expect(isOpen(page)).toBe(false)
  expect(isOpen(await mountPage())).toBe(false)
})

it('窄屏：字母表会盖住课时，默认收起；临时打开不影响宽屏的偏好', async () => {
  wide = false
  const page = await mountPage()
  const toggle = page.find('.alphabet-toggle')
  expect(isOpen(page)).toBe(false)
  expect(toggle.attributes('aria-expanded')).toBe('false')

  await toggle.trigger('click')
  expect(isOpen(page)).toBe(true)
  expect(toggle.attributes('aria-expanded')).toBe('true')

  await toggle.trigger('click')
  expect(isOpen(page)).toBe(false)

  await resizeTo(true)
  expect(isOpen(page)).toBe(true)
})
