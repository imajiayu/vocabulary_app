// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { useExerciseState, type ExerciseState } from '../useExerciseState'
import { useCourseProgress } from '../useCourseProgress'
import { installProgressServer } from './courseProgressServer'
import { spyToast } from '@/shared/testing/spyToast'

vi.mock('@/shared/composables/useAuth', async () => {
  const { ref } = await import('vue')
  const currentUser = ref({ id: 'user-1' })
  return {
    getCurrentUserId: () => currentUser.value.id,
    useAuth: () => ({ currentUser }),
  }
})

let toast: ReturnType<typeof spyToast>

const savedLesson = (fillBlank: Record<string, string>) => ({
  schemaVersion: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  data: { fillBlank },
})

/** 一份有历史数据的云端进度：打卡、其他课时答案、本代码不认识的键 */
const existingRow = () => ({
  w1d1: true,
  _exercises: { w1d2: savedLesson({ fb0_0: 'стіл' }), w2d1: savedLesson({ fb0_0: 'книга' }) },
  _notes: { __all: { body: '保留我' } },
})

let wrapper: VueWrapper | undefined

function withSetup<T>(setup: () => T): T {
  let result!: T
  wrapper = mount(
    defineComponent({ setup() { result = setup(); return () => h('div') } }),
  )
  return result
}

const openLesson = (lessonId: string) =>
  withSetup(() => useExerciseState({ courseId: 'ukrainian', lessonId }))

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

const answersInCloud = (row: Record<string, unknown> | null, lessonId: string) =>
  (row?._exercises as Record<string, { data: ExerciseState }> | undefined)?.[lessonId]?.data.fillBlank

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
  Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  toast = spyToast()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  wrapper?.unmount()
  wrapper = undefined
  await settle(120_000)
  setHidden(false)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('写入课程进度不得覆盖已有数据', () => {
  it('写入前的读取失败时，其他课时、打卡与未知键原样保留，重试后新答案落库', async () => {
    const server = installProgressServer(existingRow())
    const { state } = openLesson('w2d1')
    await settle()

    server.failReads = 1
    state.fillBlank.fb0_1 = 'кава'
    await settle(800)
    expect(server.row).toEqual(existingRow())

    await settle(60_000)
    expect(server.row).toMatchObject({ ...existingRow(), _exercises: { w1d2: existingRow()._exercises.w1d2 } })
    expect(answersInCloud(server.row, 'w2d1')).toEqual({ fb0_0: 'книга', fb0_1: 'кава' })
  })

  it('标记完成时读取失败，不会清掉练习答案，重试后打卡落库', async () => {
    const server = installProgressServer(existingRow())
    const { fetchProgress, toggleLesson, isCompleted } = withSetup(() => useCourseProgress('ukrainian'))
    await fetchProgress()

    server.failReads = 1
    toggleLesson('w5d1')
    await settle()
    expect(server.row).toEqual(existingRow())

    await settle(60_000)
    expect(server.row).toEqual({ ...existingRow(), w5d1: true })
    expect(isCompleted('w5d1')).toBe(true)
  })

  it('读到空结果但行其实存在（令牌失效走了 anon）时，写入被拒绝而不是覆盖', async () => {
    const server = installProgressServer(existingRow())
    const { state } = openLesson('w2d1')
    await settle()

    server.hideRowOnRead = true
    state.fillBlank.fb0_1 = 'кава'
    await settle(800)
    expect(server.writeAttempts).toBeGreaterThan(0)
    expect(server.row).toEqual(existingRow())

    server.hideRowOnRead = false
    await settle(60_000)
    expect(answersInCloud(server.row, 'w1d2')).toEqual({ fb0_0: 'стіл' })
    expect(answersInCloud(server.row, 'w2d1')).toEqual({ fb0_0: 'книга', fb0_1: 'кава' })
  })

  it('首次使用没有行时能正常建行', async () => {
    const server = installProgressServer(null)
    const { state } = openLesson('w1d2')
    await settle()

    state.fillBlank.fb0_0 = 'стіл'
    await settle(800)
    expect(answersInCloud(server.row, 'w1d2')).toEqual({ fb0_0: 'стіл' })
  })

  it('打卡只写本次勾选的课时，不把页面加载时的旧值写回去', async () => {
    const server = installProgressServer({ w1d1: true })
    const { fetchProgress, toggleLesson } = withSetup(() => useCourseProgress('ukrainian'))
    await fetchProgress()

    server.row = { w1d1: false }
    toggleLesson('w1d2')
    await settle(800)
    expect(server.row).toEqual({ w1d1: false, w1d2: true })
  })
})

describe('练习答案同步失败不静默', () => {
  it('写入被拒后无需再次作答即自动重试', async () => {
    const server = installProgressServer(null)
    const { state } = openLesson('w1d2')
    await settle()

    server.failWrites = 1
    state.fillBlank.fb0_0 = 'стіл'
    await settle(800)
    expect(server.row).toBeNull()

    await settle(60_000)
    expect(answersInCloud(server.row, 'w1d2')).toEqual({ fb0_0: 'стіл' })
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('连续失败只提示一次，恢复后告知已同步', async () => {
    const server = installProgressServer(null)
    const { state } = openLesson('w1d2')
    await settle()

    server.failWrites = Infinity
    state.fillBlank.fb0_0 = 'стіл'
    await settle(300_000)
    expect(server.writeAttempts).toBeGreaterThan(3)
    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(toast.warning.mock.calls[0][0]).toContain('未同步')

    server.failWrites = 0
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(answersInCloud(server.row, 'w1d2')).toEqual({ fb0_0: 'стіл' })
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('切到后台时立即写入，不等防抖', async () => {
    const server = installProgressServer(null)
    const { state } = openLesson('w1d2')
    await settle()

    state.fillBlank.fb0_0 = 'стіл'
    await nextTick()
    setHidden(true)
    await settle()
    expect(answersInCloud(server.row, 'w1d2')).toEqual({ fb0_0: 'стіл' })
  })

  it('离开课时页时立即写入，失败则在后台继续重试到成功', async () => {
    const server = installProgressServer(null)
    const { state } = openLesson('w1d2')
    await settle()

    server.failWrites = 1
    state.fillBlank.fb0_0 = 'стіл'
    await nextTick()
    wrapper!.unmount()
    await settle()
    expect(server.writeAttempts).toBe(1)

    await settle(60_000)
    expect(answersInCloud(server.row, 'w1d2')).toEqual({ fb0_0: 'стіл' })
  })

  it('加载失败时提示并重试，成功后云端答案与期间的作答合并', async () => {
    const server = installProgressServer(existingRow())
    server.failReads = 3
    const { state, remoteVersion } = openLesson('w2d1')
    await settle()
    state.fillBlank.fb0_1 = 'кава'
    await settle(60_000)

    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(remoteVersion.value).toBe(1)
    expect(state.fillBlank).toEqual({ fb0_0: 'книга', fb0_1: 'кава' })
    expect(answersInCloud(server.row, 'w2d1')).toEqual({ fb0_0: 'книга', fb0_1: 'кава' })
  })

  it('打开课时但不作答，不产生任何写入', async () => {
    const server = installProgressServer(existingRow())
    openLesson('w2d1')
    await settle(60_000)
    expect(server.writeAttempts).toBe(0)
  })
})
