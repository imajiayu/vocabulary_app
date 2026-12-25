// router/index.ts
import { watch } from 'vue'
import { createRouter, createWebHistory, type RouteLocationNormalized } from 'vue-router'
import { useAuth } from '@/shared/composables/useAuth'
import { takeLoginRedirect, toInternalPath } from '@/shared/utils/loginRedirect'
import { courses } from '@/features/courses/data/courses'
import { lazyPage } from '@/shared/utils/lazyPage'

// 路由 meta 字段类型声明，消除使用处的 `as string` / `as number` 断言
declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    depth?: number
    public?: boolean
  }
}

const LoginPage = lazyPage(() => import('@/pages/LoginPage.vue'))
const HomePage = lazyPage(() => import('@/pages/HomePage.vue'))
const StatisticsPage = lazyPage(() => import('@/pages/StatisticsPage.vue'))
const VocabularyManagementPage = lazyPage(() => import('@/pages/VocabularyManagementPage.vue'))
const ReviewPage = lazyPage(() => import('@/pages/ReviewPage.vue'))
const AiReviewPage = lazyPage(() => import('@/pages/AiReviewPage.vue'))
const NotFoundPage = lazyPage(() => import('@/pages/NotFoundPage.vue'))
const CourseLessonPage = lazyPage(() => import('@/pages/CourseLessonPage.vue'))

const redirectToTab = (path: string, tab: string) => ({
  path,
  redirect: () => {
    localStorage.setItem('activeTab', tab)
    return '/'
  }
})

const routes = [
  {
    path: '/login',
    name: 'login',
    component: LoginPage,
    meta: { title: '登录', public: true }
  },
  {
    path: '/',
    name: 'index',
    component: HomePage,
    meta: { title: '雅思备考', depth: 0 }
  },
  {
    path: '/stats',
    name: 'stats',
    component: StatisticsPage,
    meta: { title: '单词统计', depth: 1 }
  },
  {
    path: '/management',
    name: 'management',
    component: VocabularyManagementPage,
    meta: { title: '单词管理', depth: 1 }
  },
  {
    path: '/review',
    name: 'review',
    component: ReviewPage,
    meta: { title: '单词复习', depth: 1 },
    props: (route: RouteLocationNormalized) => ({
      mode: route.query.mode || 'mode_review',
      shuffle: route.query.shuffle === 'true',
      limit: parseInt(route.query.limit as string) || 50
    })
  },
  {
    path: '/ai-review',
    name: 'ai-review',
    component: AiReviewPage,
    meta: { title: 'AI 复习', depth: 1 }
  },
  // 所有主 tab（含课程目录）共享 URL `/`，通过 localStorage 的 activeTab 区分；仅课时页有独立 URL。
  // 下面这些地址只为直接输入 / 旧书签服务：记下目标 tab 后跳回 `/`。
  redirectToTab('/speaking', 'speaking'),
  redirectToTab('/writing', 'writing'),
  redirectToTab('/settings', 'settings'),
  redirectToTab(courses.ukrainian.basePath, courses.ukrainian.tabId),
  {
    path: '/uk/:lessonId',
    name: 'course-uk-lesson',
    component: CourseLessonPage,
    props: (route: RouteLocationNormalized) => ({
      courseId: 'ukrainian',
      lessonId: route.params.lessonId
    }),
    meta: { title: '乌克兰语课程', depth: 2 }
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: NotFoundPage,
    meta: { title: '页面未找到', public: true }
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// Auth guard
router.beforeEach(async (to, _from, next) => {
  const { currentUser, isLoading, initAuth } = useAuth()

  // Initialize auth on first navigation (lazy)
  if (isLoading.value) {
    await initAuth()
  }

  if (!to.meta.public && !currentUser.value) {
    // OAuth 失败或取消会带着 error 参数回到 `/`：沿用登录前记下的目标，不把错误地址当成目标
    if (to.path === '/' && to.query.error) {
      next({ name: 'login', query: { redirect: takeLoginRedirect() ?? undefined, failed: '1' } })
      return
    }
    // Not authenticated → redirect to login, preserve intended destination
    next({ name: 'login', query: { redirect: to.fullPath } })
  } else if (to.name === 'login' && currentUser.value) {
    // Already authenticated → redirect to saved destination or home
    next(toInternalPath(to.query.redirect) ?? { name: 'index' })
  } else {
    // OAuth 登录后固定回到 `/`，在这里转往登录前想去的页面
    const target = to.path === '/' ? takeLoginRedirect() : null
    if (target) {
      next(target)
      return
    }
    document.title = to.meta.title || '雅思备考'
    next()
  }
})

// 会话在页面打开期间变化：其他标签页登出、refresh token 失效、断网放行后恢复
const { currentUser } = useAuth()
watch(currentUser, (user) => {
  const route = router.currentRoute.value
  if (!user && !route.meta.public) {
    router.replace({ name: 'login', query: { redirect: route.fullPath } })
  } else if (user && route.name === 'login') {
    router.replace(toInternalPath(route.query.redirect) ?? { name: 'index' })
  }
})

export default router
