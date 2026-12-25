// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { ref } from 'vue'

vi.mock('@/shared/composables/useAuth', () => ({
  useAuth: () => ({ currentUser: ref({ id: 'u1' }), isLoading: ref(false), initAuth: async () => {} }),
}))

import router from '..'

it.each([
  ['/speaking', 'speaking'],
  ['/writing', 'writing'],
  ['/settings', 'settings'],
  ['/uk', 'course-uk'],
  ['/uk/', 'course-uk'],
])('%s 记下目标 tab 后回到首页', async (url, tab) => {
  localStorage.clear()
  await router.push('/404')
  await router.push(url)
  expect(router.currentRoute.value.name).toBe('index')
  expect(localStorage.getItem('activeTab')).toBe(tab)
})

it('课时页仍有独立地址', async () => {
  await router.push('/uk/w3d1')
  expect(router.currentRoute.value.params.lessonId).toBe('w3d1')
})
