// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 走真实的 auth-js：重试时长、哪些错误会清除本地会话都由库决定，mock 掉就测不出问题
const STORAGE_KEY = 'sb-localhost-auth-token'

const persistSession = (expiresInSeconds: number) => localStorage.setItem(STORAGE_KEY, JSON.stringify({
  access_token: 'old-access', refresh_token: 'old-refresh', token_type: 'bearer', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  user: { id: 'user-1', email: 'me@example.com' },
}))

let respondToRefresh: () => Promise<Response>

async function startApp() {
  vi.resetModules()
  const { useAuth } = await import('../useAuth')
  const auth = useAuth()
  let restoredAt: number | undefined
  const startedAt = Date.now()
  void auth.initAuth().then(() => { restoredAt = Date.now() - startedAt })
  return { auth, restoredAt: () => restoredAt }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  localStorage.clear()
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input).includes('grant_type=refresh_token')) return respondToRefresh()
    throw new Error(`未预期的请求: ${input}`)
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const offline = async (): Promise<Response> => { throw new TypeError('Failed to fetch') }

describe('initAuth 恢复会话', () => {
  it('令牌过期且断网时，几秒内用本地会话放行，持续断网也不登出', async () => {
    persistSession(-60)
    respondToRefresh = offline
    const { auth, restoredAt } = await startApp()

    await vi.advanceTimersByTimeAsync(6_000)
    expect(restoredAt()).toBeLessThanOrEqual(6_000)
    expect(auth.isLoading.value).toBe(false)
    expect(auth.currentUser.value?.id).toBe('user-1')

    await vi.advanceTimersByTimeAsync(180_000)
    expect(auth.currentUser.value?.id).toBe('user-1')
  })

  it('放行后网络恢复，换成刷新得到的新会话', async () => {
    persistSession(-60)
    respondToRefresh = offline
    const { auth } = await startApp()
    await vi.advanceTimersByTimeAsync(6_000)

    respondToRefresh = async () => new Response(JSON.stringify({
      access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'bearer', expires_in: 3600,
      user: { id: 'user-1' },
    }), { headers: { 'Content-Type': 'application/json' } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(auth.session.value?.access_token).toBe('new-access')
  })

  it('放行后发现 refresh token 已失效，变为未登录', async () => {
    persistSession(-60)
    respondToRefresh = offline
    const { auth } = await startApp()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(auth.currentUser.value?.id).toBe('user-1')

    respondToRefresh = async () => new Response(
      JSON.stringify({ code: 'refresh_token_not_found', message: 'Invalid Refresh Token' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )
    await vi.advanceTimersByTimeAsync(120_000)
    expect(auth.currentUser.value).toBeNull()
  })

  it('没有本地会话时为未登录', async () => {
    respondToRefresh = offline
    const { auth } = await startApp()
    await vi.advanceTimersByTimeAsync(0)
    expect(auth.isLoading.value).toBe(false)
    expect(auth.currentUser.value).toBeNull()
  })

  it('本地会话未过期时直接恢复', async () => {
    persistSession(3600)
    respondToRefresh = offline
    const { auth } = await startApp()
    await vi.advanceTimersByTimeAsync(0)
    expect(auth.currentUser.value?.id).toBe('user-1')
  })
})
