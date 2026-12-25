import { defineAsyncComponent, type Component } from 'vue'
import PageLoadError from '@/shared/components/feedback/PageLoadError.vue'

const STORAGE_KEY = 'chunk_reload_at'
/** 这段时间内刷新过仍失败，说明不是版本过期（资源损坏等），再刷新只会死循环 */
const MIN_INTERVAL_MS = 60_000
/** 刷新被用户在「离开此页？」里拦下时，过这么久改为显示错误页 */
const RELOAD_TIMEOUT_MS = 5_000

let reloading: Promise<never> | null = null

/**
 * 发版后旧标签页引用的 hash 资源（JS 或 CSS）会 404，整页刷新即可拿到新版本。
 *
 * 只用于页面级组件：此时用户正要离开当前内容，刷新后仍落在目标页。
 * 不能全局监听 vite:preloadError —— 页面内部的可选动态加载失败时，刷新会打断正在进行的写库。
 *
 * 返回的 Promise 在刷新期间保持 pending，由骨架屏撑着；不刷新时抛出原错误，显示 PageLoadError。
 */
function reloadForNewVersion(error: unknown): Promise<never> {
  if (reloading) return reloading

  const lastReload = Number(sessionStorage.getItem(STORAGE_KEY))
  if (!navigator.onLine || Date.now() - lastReload < MIN_INTERVAL_MS) return Promise.reject(error)

  sessionStorage.setItem(STORAGE_KEY, String(Date.now()))
  reloading = new Promise((_, reject) => {
    setTimeout(() => {
      reloading = null
      reject(error)
    }, RELOAD_TIMEOUT_MS)
  })
  window.location.reload()
  return reloading
}

/** 懒加载页面级组件：路由立即导航、tab 立即切换，chunk 加载期间由外层骨架屏或过渡占位 */
export const lazyPage = (loader: () => Promise<{ default: Component }>) =>
  defineAsyncComponent({
    loader: () => loader().catch(reloadForNewVersion),
    errorComponent: PageLoadError
  })
