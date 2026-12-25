// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'

const checkCourseAccess = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', async (original) => ({
  ...await original<typeof import('vue-router')>(),
  useRouter: () => ({ push }),
}))
vi.mock('@/shared/api', () => ({ api: { words: {} } }))
vi.mock('@/features/courses/composables/useCourseAccess', () => ({ checkCourseAccess }))
vi.mock('@/features/courses/composables/useCourseSource', () => ({
  useCourseSource: () => ({ selectedSource: ref('UKA'), loadSources: vi.fn() }),
}))
vi.mock('@/features/courses/composables/useCourseDefinitionLookup', () => ({
  lookupCourseDefinition: vi.fn(),
  prefetchCourseDefinitions: vi.fn(),
}))
vi.mock('@/features/courses/composables/useLessonData', () => ({
  useLessonData: () => ({ lesson: ref(null), loading: ref(true), error: ref(null) }),
}))

import CourseLessonPage from '../CourseLessonPage.vue'
import { useWordEditorStore } from '@/features/vocabulary/stores/wordEditor'

it('准入检查返回前就离开课时页：不留下点词监听，也不再跳转', async () => {
  let respond!: (access: { allowed: boolean }) => void
  checkCourseAccess.mockImplementation(() => new Promise(resolve => { respond = resolve }))
  setActivePinia(createPinia())
  const openForCourse = vi.spyOn(useWordEditorStore(), 'openForCourse').mockResolvedValue()
  const wordEl = document.body.appendChild(document.createElement('span'))
  wordEl.className = 'uk-word'
  wordEl.textContent = 'слово'
  wordEl.dataset.def = '词'

  for (const allowed of [true, false]) {
    const page = mount(CourseLessonPage, {
      props: { courseId: 'ukrainian', lessonId: 'w1d1' }, shallow: true, attachTo: document.body,
    })
    page.unmount()
    respond({ allowed })
    await flushPromises()
    wordEl.click()
    await flushPromises()
  }

  expect(openForCourse).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
  wordEl.remove()
})
