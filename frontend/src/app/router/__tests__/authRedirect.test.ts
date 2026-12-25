// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref, type Ref } from 'vue'
import type { Router } from 'vue-router'

type FakeUser = { id: string } | null

let currentUser: Ref<FakeUser>
const signInWithGoogle = vi.fn(async () => {})

/** 模拟一次整页加载：模块与登录状态重建，sessionStorage 保留 */
async function loadApp(url: string, user: FakeUser): Promise<Router> {
  vi.resetModules()
  currentUser = ref(user)
  vi.doMock('@/shared/composables/useAuth', () => ({
    useAuth: () => ({
      currentUser,
      isLoading: ref(false),
      initAuth: async () => {},
      signInWithGoogle,
      signInWithGitHub: async () => {},
    }),
  }))
  window.history.replaceState(null, '', url)
  const { default: router } = await import('..')
  await router.push(url).catch(() => {})
  await flushPromises()
  return router
}

/** 在登录页点 Google 登录（此后浏览器会离开本站） */
async function clickGoogleLogin(router: Router) {
  const { default: LoginPage } = await import('@/pages/LoginPage.vue')
  const wrapper = mount(LoginPage, { global: { plugins: [router] } })
  await wrapper.find('.sign-in-btn').trigger('click')
  await flushPromises()
  wrapper.unmount()
}

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
})

describe('登录后回到原页面', () => {
  it('OAuth 固定回到 /，再跳回登录前想去的课时，且只跳一次', async () => {
    const before = await loadApp('/uk/w3d1', null)
    expect(before.currentRoute.value.name).toBe('login')
    await clickGoogleLogin(before)
    expect(signInWithGoogle).toHaveBeenCalled()

    const after = await loadApp('/', { id: 'user-1' })
    expect(after.currentRoute.value.fullPath).toBe('/uk/w3d1')

    await after.push('/')
    expect(after.currentRoute.value.fullPath).toBe('/')
  })

  it('第一次登录失败、第二次成功，仍回到最初想去的课时', async () => {
    await clickGoogleLogin(await loadApp('/uk/w3d1', null))
    const failed = await loadApp('/?error=server_error&error_description=x', null)
    expect(failed.currentRoute.value.query).toEqual({ redirect: '/uk/w3d1', failed: '1' })
    await clickGoogleLogin(failed)
    expect((await loadApp('/', { id: 'user-1' })).currentRoute.value.fullPath).toBe('/uk/w3d1')
  })

  it.each(['//evil.example', '/\\evil.example', 'https://evil.example'])('忽略站外地址 %s', async target => {
    const before = await loadApp(`/login?redirect=${encodeURIComponent(target)}`, null)
    await clickGoogleLogin(before)
    expect((await loadApp('/', { id: 'user-1' })).currentRoute.value.fullPath).toBe('/')

    const signedIn = await loadApp(`/login?redirect=${encodeURIComponent(target)}`, { id: 'user-1' })
    expect(signedIn.currentRoute.value.fullPath).toBe('/')
  })
})

describe('会话变化时的跳转', () => {
  it('停在登录页时会话恢复，自动前往原页面', async () => {
    const router = await loadApp('/uk/w3d1', null)
    currentUser.value = { id: 'user-1' }
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/uk/w3d1')
  })

  it('使用中登出（含本地会话放行后被判定失效），跳转登录页并记住当前页', async () => {
    const router = await loadApp('/uk/w3d1', { id: 'user-1' })
    expect(router.currentRoute.value.name).toBe('course-uk-lesson')
    currentUser.value = null
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/uk/w3d1')
  })
})
