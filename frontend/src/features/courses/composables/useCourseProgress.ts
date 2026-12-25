/**
 * 课程进度 composable
 *
 * 管理 checkbox 进度同步到 Supabase course_progress 表
 */

import { ref } from 'vue'
import { readCourseProgress, updateCourseProgress } from './useCourseExerciseSync'
import { useRetryingSync } from './useRetryingSync'

export function useCourseProgress(courseId: string) {
  const progress = ref<Record<string, boolean>>({})
  /** 已勾选但尚未写入云端的课时 */
  const pending = new Map<string, boolean>()
  let loaded = false

  async function pullProgress() {
    const remote = (await readCourseProgress(courseId)) ?? {}
    // 只取打卡布尔值，跳过 _exercises 等其他数据；加载期间的勾选优先于云端旧值
    const checked = Object.entries(remote).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === 'boolean'
    )
    progress.value = Object.fromEntries([...checked, ...pending])
    loaded = true
  }

  const sync = useRetryingSync(async () => {
    if (!loaded) await pullProgress()
    if (pending.size === 0) return
    const batch = new Map(pending)
    await updateCourseProgress(courseId, current => ({ ...current, ...Object.fromEntries(batch) }))
    for (const [lessonId, done] of batch) {
      if (pending.get(lessonId) === done) pending.delete(lessonId)
    }
  }, { label: '学习进度', hasUnsaved: () => pending.size > 0 })

  function toggleLesson(lessonId: string) {
    const done = !progress.value[lessonId]
    progress.value[lessonId] = done
    pending.set(lessonId, done)
    void sync.flush()
  }

  function isCompleted(lessonId: string): boolean {
    return !!progress.value[lessonId]
  }

  return { fetchProgress: sync.flush, toggleLesson, isCompleted }
}
