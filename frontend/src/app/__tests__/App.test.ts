// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '../App.vue'
import { useConfirm } from '@/shared/composables/useConfirm'

it('确认框打开时离开页面，按取消收尾，不带到下一页', async () => {
  const page = { template: '<div />', render: () => null }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: page }, { path: '/next', component: page }],
  })
  await router.push('/')
  const wrapper = mount(App, { global: { plugins: [router] }, attachTo: document.body })

  const answer = useConfirm().confirm('确定删除？')
  await flushPromises()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()

  await router.push('/next')
  expect(await answer).toBe(false)
  await flushPromises()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  wrapper.unmount()
})
