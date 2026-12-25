/**
 * 登录后回到原页面
 *
 * OAuth 的回跳地址固定为站点根路径（受 Supabase 白名单限制），且会离开本站再整页加载回来，
 * 因此跳转前把目标存进 sessionStorage，回到 `/` 时由路由守卫取出。
 */

const STORAGE_KEY = 'login_redirect'

/** 只接受站内路径。`//host` 与 `/\host` 会被浏览器解析成外部地址 */
export function toInternalPath(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value)) return null
  return value.startsWith('/login') ? null : value
}

export function rememberLoginRedirect(value: unknown): void {
  const path = toInternalPath(value)
  if (path) sessionStorage.setItem(STORAGE_KEY, path)
  else sessionStorage.removeItem(STORAGE_KEY)
}

/** 取出并清除，保证只跳一次 */
export function takeLoginRedirect(): string | null {
  const path = toInternalPath(sessionStorage.getItem(STORAGE_KEY))
  sessionStorage.removeItem(STORAGE_KEY)
  return path
}
