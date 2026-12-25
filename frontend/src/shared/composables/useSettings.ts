/**
 * 全局设置管理 - 统一加载和缓存用户设置
 * 使用 Supabase 直连，不经过后端 API
 */
import { ref } from 'vue'
import {
  SettingsSupabaseApi,
  applySettingsPatch,
  createDefaultSourceSettings,
  type SettingsPatch,
  type SourceSettingsPatch,
} from '@/shared/api/settings-supabase'
import type { UserSettings, LearningSettings, SourceSpecificSettings } from '@/shared/types'
import { logger } from '@/shared/utils/logger'

// 全局状态
const settings = ref<UserSettings | null>(null)
const isLoaded = ref(false)
let loadingPromise: Promise<UserSettings> | null = null

/**
 * 配置是一整份 JSON，每次保存都是"读整份 → 合并 → 写整份"，并发会互相覆盖，
 * 所以本标签页内的读写全部排队。前一个任务失败不影响后面的。
 */
let queue: Promise<unknown> = Promise.resolve()
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run
  return run
}

/** 已应用到内存、尚未写完库的局部更新，按提交顺序排列 */
const pendingPatches: SettingsPatch[] = []

/** 局部更新涉及的字段；sourceSettings 细到单个来源 */
interface Field { key: keyof UserSettings; source?: string }

function fieldsOf(patch: SettingsPatch): Field[] {
  return (Object.keys(patch) as (keyof UserSettings)[]).flatMap<Field>(key =>
    key === 'sourceSettings'
      ? Object.keys(patch.sourceSettings ?? {}).map(source => ({ key, source }))
      : [{ key }]
  )
}

function readField(from: UserSettings, { key, source }: Field): unknown {
  return source ? from.sourceSettings[source] : from[key]
}

function writeField(to: UserSettings, { key, source }: Field, value: unknown): void {
  if (source) to.sourceSettings[source] = value as SourceSpecificSettings
  else (to as unknown as Record<string, unknown>)[key] = value
}

/** 有写入在途的字段 → 最近一次落库后的值（JSON）。连续改同一项又接连失败时，要退回到它而不是退回到中间值 */
const confirmed = new Map<string, string | undefined>()
const fieldId = ({ key, source }: Field) => source ? `${key}.${source}` : key

function valueAfter(field: Field, base: string | undefined, patches: SettingsPatch[]): unknown {
  const config = JSON.parse(JSON.stringify(settings.value)) as UserSettings
  if (base === undefined && field.source) delete config.sourceSettings[field.source]
  else writeField(config, field, base === undefined ? undefined : JSON.parse(base))
  return readField(patches.reduce(applySettingsPatch, config), field)
}

/**
 * 立即把局部更新应用到内存，返回写库结束后的收尾函数（失败时撤销）
 *
 * 不等写完库再更新：那样排在前面的旧请求返回时，会把用户这期间的新改动盖回去。
 * 只动涉及的字段，其它字段上未保存的表单修改保持原样。
 */
function applyToMemory(patch: SettingsPatch): (succeeded: boolean) => void {
  const current = settings.value
  if (!current) {
    pendingPatches.push(patch)
    return () => { pendingPatches.splice(pendingPatches.indexOf(patch), 1) }
  }

  const merged = applySettingsPatch(current, patch)
  const changes = fieldsOf(patch).map(field => {
    const before = JSON.stringify(readField(current, field))
    const after = JSON.stringify(readField(merged, field))
    if (after !== before) writeField(current, field, readField(merged, field))
    if (!confirmed.has(fieldId(field))) confirmed.set(fieldId(field), before)
    return { field, after }
  })
  pendingPatches.push(patch)

  return (succeeded) => {
    pendingPatches.splice(pendingPatches.indexOf(patch), 1)
    for (const { field, after } of changes) {
      const id = fieldId(field)
      const stillPending = pendingPatches.filter(p => fieldsOf(p).some(f => fieldId(f) === id))
      const latest = settings.value
      if (latest && succeeded) {
        confirmed.set(id, JSON.stringify(valueAfter(field, confirmed.get(id), [patch])))
      } else if (latest && JSON.stringify(readField(latest, field)) === after) {
        // 之后又被改过的字段不撤销
        writeField(latest, field, valueAfter(field, confirmed.get(id), stillPending))
      }
      if (!stillPending.length) confirmed.delete(id)
    }
  }
}

/**
 * 统一的设置加载器
 * 只会发起一次网络请求，后续调用返回缓存的 Promise
 */
export function useSettings() {
  /**
   * 加载用户设置（带缓存和去重）
   * @param options.force - 强制重新查询，忽略缓存
   */
  const loadSettings = async (options?: { force?: boolean }): Promise<UserSettings> => {
    const force = options?.force ?? false

    // 如果已经加载过且不是强制刷新，直接返回缓存
    if (!force && isLoaded.value && settings.value) {
      return settings.value
    }

    // 强制刷新时清除之前的加载状态
    if (force) {
      loadingPromise = null
    }

    // 如果正在加载中，返回相同的 Promise
    if (loadingPromise) {
      return loadingPromise
    }

    // 创建新的加载 Promise（使用 Supabase 直连）
    loadingPromise = enqueue(() => SettingsSupabaseApi.getSettings())
      .then((data) => {
        // 读取期间提交的更新还没写进这份数据，补上
        settings.value = pendingPatches.reduce(applySettingsPatch, data)
        isLoaded.value = true
        loadingPromise = null
        return settings.value
      })
      .catch((error) => {
        logger.error('加载设置失败:', error)
        loadingPromise = null
        throw error
      })

    return loadingPromise
  }

  /**
   * 更新设置：内存立即生效，写库排队执行，失败时撤销内存改动并抛错
   * 如果某个 source 的 maxPrepDays 变小，会自动调用 Edge Function 调整
   */
  const updateSettings = async (
    newSettings: SettingsPatch,
    oldSourceSettings?: Record<string, SourceSpecificSettings>
  ): Promise<UserSettings> => {
    // 传入的常是表单绑定的响应式对象，排队期间还会变，先固定下来
    const patch = JSON.parse(JSON.stringify(newSettings)) as SettingsPatch
    const settle = applyToMemory(patch)
    try {
      const saved = await enqueue(() => SettingsSupabaseApi.updateSettings(patch, oldSourceSettings))
      settle(true)
      settings.value ??= saved
      return settings.value
    } catch (error) {
      settle(false)
      throw error
    }
  }

  /**
   * 更新指定 source 的设置
   */
  const updateSourceSettings = (
    source: string,
    partial: SourceSettingsPatch
  ): Promise<UserSettings> => {
    return updateSettings({ sourceSettings: { [source]: partial } })
  }

  /**
   * 获取指定 source 的学习设置
   */
  const getSourceLearning = (source: string): LearningSettings => {
    return settings.value?.sourceSettings[source]?.learning
      ?? createDefaultSourceSettings().learning
  }

  /**
   * 获取指定 source 的 accent
   */
  const getSourceAccent = (source: string): 'us' | 'uk' => {
    return settings.value?.sourceSettings[source]?.accent ?? 'us'
  }

  /**
   * 清除缓存（强制下次重新加载）
   */
  const clearCache = () => {
    settings.value = null
    isLoaded.value = false
    loadingPromise = null
  }

  return {
    settings,
    isLoaded,
    loadSettings,
    updateSettings,
    updateSourceSettings,
    getSourceLearning,
    getSourceAccent,
    clearCache
  }
}
