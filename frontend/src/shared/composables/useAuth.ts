/**
 * Auth Composable — Supabase Auth (Google OAuth)
 *
 * Replaces useUserSelection.ts. All API files import getCurrentUserId() from here.
 */
import { ref, computed, type Ref, type ComputedRef } from 'vue'
import { supabase } from '@/shared/config/supabase'
import { isAuthRetryableFetchError, type User, type Session } from '@supabase/supabase-js'

// ── Singleton reactive state ──
const currentUser = ref<User | null>(null)
const session = ref<Session | null>(null)
const isLoading = ref(true)
let _initPromise: Promise<void> | null = null

/** 首屏最多为联网刷新令牌等待这么久，超时先用本地会话放行 */
const RESTORE_TIMEOUT_MS = 4_000

/** auth-js 持久化在 localStorage 的会话（令牌可能已过期）；只有真正登出或 refresh token 失效时才会被它清除 */
function readPersistedSession(): Session | null {
  const raw = localStorage.getItem(supabase.auth['storageKey'])
  return raw ? (JSON.parse(raw) as Session) : null
}

/**
 * 恢复会话。令牌过期时 getSession 会联网刷新，断网下 auth-js 自带的退避重试要约 50 秒才放弃，
 * 且最终返回 session=null——但本地会话仍有效，不等于未登录，因此先放行，
 * 之后由 TOKEN_REFRESHED / SIGNED_OUT 事件修正。
 */
async function restoreSession(): Promise<Session | null> {
  const fromServer = supabase.auth.getSession().then(({ data, error }) =>
    isAuthRetryableFetchError(error) ? readPersistedSession() : data.session
  )
  // 没有本地会话可放行（未登录，或 OAuth 回调正在换取会话）时只能等结果
  if (!readPersistedSession()) return fromServer

  const timeout = new Promise<void>(resolve => setTimeout(resolve, RESTORE_TIMEOUT_MS))
  return Promise.race([fromServer, timeout.then(readPersistedSession)])
}

/**
 * Get current user UUID (non-reactive, for API calls).
 * Throws if not authenticated — callers should ensure auth guard is in place.
 */
export function getCurrentUserId(): string {
  const uid = currentUser.value?.id
  if (!uid) throw new Error('Not authenticated')
  return uid
}

/**
 * Auth composable
 */
export function useAuth() {
  const isAuthenticated: ComputedRef<boolean> = computed(() => !!currentUser.value)

  const userEmail: ComputedRef<string> = computed(
    () => currentUser.value?.email ?? ''
  )

  const userAvatarUrl: ComputedRef<string> = computed(
    () => (currentUser.value?.user_metadata?.avatar_url as string) ?? ''
  )

  const userName: ComputedRef<string> = computed(
    () => (currentUser.value?.user_metadata?.full_name as string) ?? userEmail.value
  )

  /**
   * Initialize auth state: restore session + listen for changes.
   * Safe to call multiple times — only runs once.
   */
  async function initAuth(): Promise<void> {
    if (_initPromise) return _initPromise

    _initPromise = (async () => {
      try {
        // Restore existing session
        const restored = await restoreSession()
        session.value = restored
        currentUser.value = restored?.user ?? null
      } catch {
        // Session restore failed — user will be redirected to login
      } finally {
        isLoading.value = false
      }

      // Listen for auth state changes (login, logout, token refresh)
      supabase.auth.onAuthStateChange((event, newSession) => {
        // 断网导致刷新失败时，INITIAL_SESSION 也会携带 null；本地会话还在就不算登出
        if (event === 'INITIAL_SESSION' && !newSession && readPersistedSession()) return
        session.value = newSession
        currentUser.value = newSession?.user ?? null
      })
    })()

    return _initPromise
  }

  /**
   * Sign in with Google OAuth.
   * Redirects to Google, then back to the app.
   */
  async function signInWithGoogle() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
        queryParams: {
          prompt: 'select_account',
        },
      },
    })
    if (error) throw error
  }

  /**
   * Sign in with GitHub OAuth.
   * Redirects to GitHub, then back to the app.
   */
  async function signInWithGitHub() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'github',
      options: {
        redirectTo: window.location.origin,
      },
    })
    if (error) throw error
  }

  /**
   * Sign out the current user.
   */
  async function signOut() {
    const { error } = await supabase.auth.signOut()
    if (error) throw error
    currentUser.value = null
    session.value = null
  }

  return {
    // State
    currentUser: currentUser as Ref<User | null>,
    session: session as Ref<Session | null>,
    isLoading: isLoading as Ref<boolean>,
    isAuthenticated,
    userEmail,
    userAvatarUrl,
    userName,

    // Methods
    initAuth,
    signInWithGoogle,
    signInWithGitHub,
    signOut,
  }
}
