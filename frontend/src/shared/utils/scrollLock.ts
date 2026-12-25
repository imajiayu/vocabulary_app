/**
 * 锁定背景滚动（引用计数，嵌套的覆盖层共用一把锁）。
 * 组件里请用 useOverlayLock，它保证卸载时释放。
 */
let lockCount = 0
let lockedAt = { scrollY: 0, href: '' }

const LOCK_STYLES = ['overflow', 'position', 'top', 'width', 'paddingRight'] as const

export function lockScroll(): void {
  if (++lockCount > 1) return

  const { body } = document
  lockedAt = { scrollY: window.scrollY, href: location.href }
  // 本应用的滚动容器是 body（App.vue 给 html/body 都设了 overflow-y: auto），
  // 锁定后它的滚动条消失，补上同宽内边距，背景内容才不会横向跳动
  body.style.paddingRight = `${body.offsetWidth - body.clientWidth}px`
  body.style.overflow = 'hidden'
  // iOS Safari 单设 overflow: hidden 锁不住，需要 position: fixed；
  // 若滚动的是视口而非 body，fixed 会让页面跳回顶部，用 top 抵消
  body.style.position = 'fixed'
  body.style.top = `-${lockedAt.scrollY}px`
  body.style.width = '100%'
}

export function unlockScroll(): void {
  if (--lockCount > 0) return

  for (const prop of LOCK_STYLES) document.body.style[prop] = ''
  // 因路由离开而解锁时，旧位置对新页面没有意义
  if (location.href === lockedAt.href) window.scrollTo(0, lockedAt.scrollY)
}
