// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ToastContainer from '@/shared/components/base/ToastContainer.vue'
import { useToast } from '../useToast'

it('组件外（如 Pinia store）发出的提示也由 ToastContainer 显示，到时自动消失', async () => {
  vi.useFakeTimers()
  const wrapper = mount(ToastContainer, { attachTo: document.body })

  useToast().error('保存失败', { duration: 1000 })
  await nextTick()
  expect(document.querySelector('.toast--error')?.textContent).toContain('保存失败')

  vi.advanceTimersByTime(1000)
  await nextTick()
  expect(document.querySelector('.toast--error:not(.toast-leave-active)')).toBeNull()

  wrapper.unmount()
  vi.useRealTimers()
})
