/**
 * 练习状态持久化 composable —— 云端单一真相源（Supabase only）。
 *
 * 不再使用 localStorage：所有答题记录只存 course_progress.progress._exercises[lessonId]。
 * 打开课时（挂载）即异步从云端拉取并填充 state；答题时短 debounce 实时写回云端，
 * 失败由 useRetryingSync 重试并提示。云端记录加载成功之前不写入。
 *
 * 多端语义：每台设备挂载时先把云端记录读入内存 state，新答案叠加其上后整体写回，
 * 因此「本设备未答、云端已答」的题目会被带入，「本设备本次新答」的题目也会保留。
 * 仅当两台设备在同一秒级窗口内并发答同一课时时，才可能后写覆盖（同一用户，罕见，可接受）。
 *
 * Envelope 格式（{schemaVersion, updatedAt, data, ...extras}）继续沿用以兼容历史云端数据，
 * 并为未来新增字段保留透传能力；updatedAt 仅作元数据，不再参与合并裁决。
 */

import { reactive, ref, watch, nextTick } from 'vue'
import { loadFromSupabase, saveToSupabase } from './useCourseExerciseSync'
import { useRetryingSync } from './useRetryingSync'

const SCHEMA_VERSION = 1

export interface ExerciseState {
  radio: Record<string, string>
  textarea: Record<string, string>
  fillBlank: Record<string, string>
  quizGraded: number[]
  fillBlankGraded: number[]
  translateGraded: number[]
  aiResults: Record<string, unknown>
  hintsUsed: Record<string, number>
}

export interface StoredEnvelope {
  schemaVersion: number
  updatedAt: string
  data: ExerciseState
  [extra: string]: unknown
}

function createEmpty(): ExerciseState {
  return {
    radio: {},
    textarea: {},
    fillBlank: {},
    quizGraded: [],
    fillBlankGraded: [],
    translateGraded: [],
    aiResults: {},
    hintsUsed: {}
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

/** 从任意形状的 parsed 对象提取 ExerciseState。兼容旧平铺格式与 envelope 格式。 */
function unwrapData(parsed: unknown): ExerciseState {
  if (!parsed || typeof parsed !== 'object') return createEmpty()
  const obj = parsed as Record<string, unknown>
  // Envelope 格式
  if (obj.data && typeof obj.data === 'object') {
    return { ...createEmpty(), ...(obj.data as Partial<ExerciseState>) }
  }
  // 旧平铺格式
  return { ...createEmpty(), ...(obj as Partial<ExerciseState>) }
}

const MAP_KEYS = ['radio', 'textarea', 'fillBlank', 'aiResults', 'hintsUsed'] as const
const ARRAY_KEYS = ['quizGraded', 'fillBlankGraded', 'translateGraded'] as const

/**
 * 把云端记录并入内存 state：云端为底，加载期间用户已输入的新答案胜（冲突取本地）。
 * 只补云端独有的键 / 数组元素，绝不删除本地已有内容 —— 保证两侧答案并集不丢失。
 */
function mergeRemoteInto(state: ExerciseState, remote: ExerciseState) {
  for (const key of MAP_KEYS) {
    const localMap = state[key] as Record<string, unknown>
    const remoteMap = remote[key] as Record<string, unknown>
    for (const k of Object.keys(remoteMap)) {
      if (!(k in localMap)) localMap[k] = remoteMap[k]
    }
  }
  for (const key of ARRAY_KEYS) {
    const union = [...new Set([...remote[key], ...state[key]])]
    state[key].splice(0, state[key].length, ...union)
  }
}

export interface UseExerciseStateOptions {
  /** 课程 ID，如 "ukrainian" */
  courseId: string
  /** 课时 ID，如 "w1d2" */
  lessonId: string
}

export function useExerciseState(options: UseExerciseStateOptions) {
  const { courseId, lessonId } = options

  const state = reactive<ExerciseState>(createEmpty())

  // 远端合并完成信号：bump 一次，供练习组件触发 restore（替代对 state 的 deep watch，
  // 避免每次本地输入都让全课时所有练习组件重跑 restore）
  const remoteVersion = ref(0)

  // envelope 中未知字段（未来版本可能新增），写回时透传
  let envelopeExtras: Record<string, unknown> = {}

  let loaded = false          // 云端记录是否已并入 state
  let dirty = false           // state 是否有未写入云端的改动
  let applyingRemote = false  // 合并云端数据期间，抑制 watcher 触发的自动保存
  let isFutureVersion = false // 云端记录由更高 schemaVersion 写入 → 本端只读，拒绝回写

  async function pullRemote() {
    const remote = await loadFromSupabase(courseId, lessonId)
    if (remote) {
      applyingRemote = true
      // 高于当前 schemaVersion 的数据可能含本端不认识的结构，回写会丢字段/降级 → 标记只读
      isFutureVersion = Number(remote.schemaVersion) > SCHEMA_VERSION
      mergeRemoteInto(state, unwrapData(remote))
      const { schemaVersion: _sv, updatedAt: _ua, data: _d, ...rest } = remote
      envelopeExtras = rest
      // 通知练习组件远端数据已并入 → 重跑一次 restore（新设备打开即显示云端记录）
      remoteVersion.value++
      // 合并产生的 state mutation 会异步触发 watcher，等这一轮 flush 完再解锁，
      // 避免把刚拉取的数据原样回写（多端 ping-pong）
      await nextTick()
      applyingRemote = false
    }
    loaded = true
  }

  function buildEnvelope(): StoredEnvelope {
    return {
      ...envelopeExtras,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: nowIso(),
      data: { ...state }
    }
  }

  const hasUnsaved = () => dirty && !isFutureVersion

  const sync = useRetryingSync(async () => {
    if (!loaded) await pullRemote()
    if (!hasUnsaved()) return
    dirty = false
    try {
      await saveToSupabase(courseId, lessonId, buildEnvelope())
    } catch (error) {
      dirty = true
      throw error
    }
  }, { label: '练习记录', hasUnsaved })

  void sync.flush()

  watch(state, () => {
    if (applyingRemote) return
    dirty = true
    sync.request()
  }, { deep: true })

  return { state, remoteVersion }
}
