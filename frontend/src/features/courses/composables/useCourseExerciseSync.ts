/**
 * course_progress 表的读写入口
 *
 * 每门课一行，progress 是单个 JSON 列，多种数据共用：
 *   - progress[lessonId]: boolean        打卡（useCourseProgress）
 *   - progress._exercises[lessonId]      练习 envelope（useExerciseState）
 *   - 其余键本代码不认识，写入时必须原样保留
 *
 * 写入一律走 updateCourseProgress，不要在别处直接 upsert 本表。
 */

import { supabase } from '@/shared/config/supabase'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import type { StoredEnvelope } from './useExerciseState'

type CourseProgressData = Record<string, unknown>

/** 读取整份进度；没有记录返回 null，读取失败抛错（supabase-js 只返回 error、不抛异常） */
export async function readCourseProgress(courseId: string): Promise<CourseProgressData | null> {
  const { data, error } = await supabase
    .from('course_progress')
    .select('progress')
    .eq('user_id', getCurrentUserId())
    .eq('course', courseId)
    .maybeSingle()
  if (error) throw new Error(`读取课程进度失败: ${error.message}`)
  return (data?.progress as CourseProgressData | undefined) ?? null
}

/**
 * 整行读-改-写若并发会互相覆盖，用一条全局 promise 链串行化：
 * 每次写都在前一次完成后才重新读取。
 */
let writeChain: Promise<unknown> = Promise.resolve()

/**
 * 读取最新进度 → mutate → 写回。任何一步失败都抛错且不改动云端，由调用方重试。
 * mutate 必须保留传入对象中自己不认识的键。
 */
export function updateCourseProgress(
  courseId: string,
  mutate: (current: CourseProgressData) => CourseProgressData
): Promise<void> {
  const run = writeChain.then(async () => {
    const existing = await readCourseProgress(courseId)
    const row = {
      user_id: getCurrentUserId(),
      course: courseId,
      progress: mutate(existing ?? {}),
    }
    const table = supabase.from('course_progress')
    // 读到空结果时只允许插入：令牌失效期间的请求会以 anon 身份发出，RLS 把已有的行过滤成
    // 「无记录」且不报错；此时主键冲突会拒绝写入，而 upsert 会清空整行。
    const { error } = existing
      ? await table.upsert(row, { onConflict: 'user_id,course' })
      : await table.insert(row)
    if (error) throw new Error(`保存课程进度失败: ${error.message}`)
  })
  // 链尾吞掉异常，避免后续写被前一次失败阻断
  writeChain = run.catch(() => undefined)
  return run
}

// 与 useExerciseState.ts 的 ExerciseState 字段保持一致（map 类 / array 类）
const DATA_MAP_KEYS = ['radio', 'textarea', 'fillBlank', 'aiResults', 'hintsUsed'] as const
const DATA_ARRAY_KEYS = ['quizGraded', 'fillBlankGraded', 'translateGraded'] as const

/**
 * 写入前把本地 envelope 与云端现存 envelope 做字段级 union 合并，语义「只增不减」：
 * map 字段本地覆盖同 key、保留云端独有；array 字段取并集；云端未知 extras 兜底保留。
 *
 * 本地 state 只含本设备挂载时读到的内容，其他设备此后新答的题要靠这里带上，才不会被后写覆盖。
 */
function mergeEnvelopeForWrite(
  remote: Record<string, unknown> | undefined,
  local: StoredEnvelope
): StoredEnvelope {
  if (!remote || typeof remote !== 'object' || typeof remote.data !== 'object' || !remote.data) {
    return local
  }
  const rd = remote.data as Record<string, unknown>
  const ld = (local.data as unknown as Record<string, unknown>) || {}

  const mergedData: Record<string, unknown> = { ...ld }
  for (const k of DATA_MAP_KEYS) {
    mergedData[k] = {
      ...((rd[k] as Record<string, unknown>) || {}),
      ...((ld[k] as Record<string, unknown>) || {}),
    }
  }
  for (const k of DATA_ARRAY_KEYS) {
    const rArr = Array.isArray(rd[k]) ? (rd[k] as unknown[]) : []
    const lArr = Array.isArray(ld[k]) ? (ld[k] as unknown[]) : []
    mergedData[k] = [...new Set([...rArr, ...lArr])]
  }

  // 云端未知 extras（未来新增字段）兜底保留，再让本地 envelope 覆盖已知元数据
  const { data: _rd, schemaVersion: _rsv, updatedAt: _rua, ...remoteExtras } = remote
  return {
    ...remoteExtras,
    ...local,
    data: mergedData as unknown as StoredEnvelope['data'],
  }
}

/** 加载单个课时的练习 envelope；没有记录返回 null，读取失败抛错 */
export async function loadFromSupabase(
  courseId: string,
  lessonId: string
): Promise<StoredEnvelope | null> {
  const progress = await readCourseProgress(courseId)
  const exercises = progress?._exercises as Record<string, unknown> | undefined
  const envelope = exercises?.[lessonId] as StoredEnvelope | undefined
  return envelope && typeof envelope === 'object' ? envelope : null
}

/** 把单个课时的 envelope 合并写入云端，失败抛错 */
export function saveToSupabase(
  courseId: string,
  lessonId: string,
  envelope: StoredEnvelope
): Promise<void> {
  return updateCourseProgress(courseId, current => {
    const exercises = (current._exercises as Record<string, unknown>) || {}
    const remoteEnvelope = exercises[lessonId] as Record<string, unknown> | undefined
    return {
      ...current,
      _exercises: { ...exercises, [lessonId]: mergeEnvelopeForWrite(remoteEnvelope, envelope) },
    }
  })
}
