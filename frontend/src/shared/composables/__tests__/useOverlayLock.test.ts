// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useOverlayLock } from '../useOverlayLock'

const locked = () => document.body.style.position === 'fixed'

beforeEach(() => {
  window.scrollTo = vi.fn()
  Object.defineProperty(window, 'scrollY', { value: 800, configurable: true })
})

it('两个覆盖层叠放时，关掉上面那个不会解锁下面的', async () => {
  const outer = ref(true)
  const inner = ref(true)
  const scope = effectScope()
  scope.run(() => {
    useOverlayLock(() => outer.value)
    useOverlayLock(() => inner.value)
  })

  inner.value = false
  await nextTick()
  expect(locked()).toBe(true)
  expect(window.scrollTo).not.toHaveBeenCalled()

  outer.value = false
  await nextTick()
  expect(locked()).toBe(false)
  expect(window.scrollTo).toHaveBeenCalledWith(0, 800)
  scope.stop()
})

it('没打开过的覆盖层卸载时，不影响别人持有的锁', async () => {
  const holder = effectScope()
  const idle = effectScope()
  holder.run(() => useOverlayLock(() => true))
  idle.run(() => useOverlayLock(() => false))

  idle.stop()
  expect(locked()).toBe(true)

  holder.stop()
  expect(locked()).toBe(false)
})
