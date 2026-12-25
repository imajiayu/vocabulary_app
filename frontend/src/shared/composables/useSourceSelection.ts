import { ref, reactive, readonly } from 'vue'
import type { SourceStats, SourceCounts } from '@/shared/api/stats'
import { supabase } from '@/shared/config/supabase'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import { useSettings } from '@/shared/composables/useSettings'
import { logger } from '@/shared/utils/logger'

export type Source = string  // 改为动态字符串
export type { SourceStats, SourceCounts }

// View 返回的原始数据类型
interface ViewRow {
  source: string
  total: number
  remembered: number
  unremembered: number
  due_count: number
  lapse_count: number
  spelling_count: number
  today_spell_count: number
}

// 共享逻辑：从设置加载 source 列表 + 从 sessionStorage 恢复选中项
// 走 useSettings 全局缓存（单一口径）：source 增删改在 SettingsPage 已 patch 该缓存，
// 避免每次切换 source 都重复查询 settings。
async function _loadSourceConfig() {
  const settings = await useSettings().loadSettings()
  const sourcesConfig = settings.sources
  const sources = sourcesConfig?.sourceOrder
    ?? Object.keys(sourcesConfig?.customSources || { IELTS: 'en' })

  let currentSource = ''
  const cached = sessionStorage.getItem('currentSource')
  if (cached && sources.includes(cached)) {
    currentSource = cached
  } else if (sources.length > 0) {
    currentSource = sources[0]
  }

  return { sources, currentSource, sourceSettings: settings.sourceSettings }
}

// 每个 source 各自的 lowEfExtraCount（默认 0，对齐 settings-supabase 全局默认）
type LowEfSettings = Record<string, { learning?: { lowEfExtraCount?: number } }>
function lowEfFor(sourceSettings: LowEfSettings | null, source: string): number {
  return sourceSettings?.[source]?.learning?.lowEfExtraCount ?? 0
}

export function useSourceSelection() {
  const currentSource = ref<Source>('')
  const availableSources = ref<string[]>([])  // 可用的 sources 列表
  const sourceStatsMap = reactive<Record<string, SourceStats>>({})  // 动态存储各 source 统计（total）
  const allCountsMap = reactive<Record<string, SourceCounts>>({})  // 缓存各 source 的 counts

  // 缓存各 source 的设置，避免重复请求（按 source 各自取 lowEfExtraCount）
  let cachedSourceSettings: LowEfSettings | null = null

  // 直接从 Supabase view 获取所有 source 的统计
  const fetchAllSourcesStats = async (): Promise<Record<string, {
    counts: SourceCounts
    source_stats: SourceStats
  }>> => {
    const userId = getCurrentUserId()
    const { data, error: supabaseError } = await supabase
      .from('word_source_stats')
      .select('*')
      .eq('user_id', userId)

    if (supabaseError) {
      throw new Error(`Supabase query failed: ${supabaseError.message}`)
    }

    const rows = (data || []) as ViewRow[]
    const result: Record<string, { counts: SourceCounts; source_stats: SourceStats }> = {}

    for (const row of rows) {
      // 各 source 用自己的 lowEfExtraCount，而非统一加当前 source 的值
      const lowEfExtra = lowEfFor(cachedSourceSettings, row.source)
      result[row.source] = {
        counts: {
          review: (row.due_count || 0) + lowEfExtra,
          lapse: row.lapse_count || 0,
          spelling: row.spelling_count || 0,
          today_spell: row.today_spell_count || 0
        },
        source_stats: {
          total: row.total || 0,
          remembered: row.remembered || 0,
          unremembered: row.unremembered || 0
        }
      }
    }

    return result
  }

  // 加载可用的 sources，同时从 Supabase 获取所有 source 的统计
  const loadAvailableSources = async () => {
    try {
      const config = await _loadSourceConfig()
      availableSources.value = config.sources
      cachedSourceSettings = config.sourceSettings

      if (!currentSource.value) {
        currentSource.value = config.currentSource
      }

      // 从 Supabase 获取所有 source 的统计数据
      try {
        const allStats = await fetchAllSourcesStats()
        updateAllCaches(allStats)
      } catch (e) {
        logger.error('Failed to fetch source stats from Supabase:', e)
      }
    } catch (e) {
      logger.error('Failed to load available sources:', e)
      availableSources.value = ['IELTS']
    }
  }

  // 更新所有缓存（sourceStatsMap 和 allCountsMap）
  const updateAllCaches = (allStats: Record<string, { counts: SourceCounts; source_stats: SourceStats }>) => {
    for (const [sourceName, stats] of Object.entries(allStats)) {
      sourceStatsMap[sourceName] = stats.source_stats
      allCountsMap[sourceName] = stats.counts
    }
  }

  // 切换 source - 立即返回缓存数据，异步刷新最新数据
  const switchSource = async (source: Source) => {
    // 立即更新 currentSource
    currentSource.value = source
    sessionStorage.setItem('currentSource', source)

    // 异步刷新最新统计数据（不阻塞 UI）
    fetchAllSourcesStats().then(allStats => {
      updateAllCaches(allStats)
    }).catch(e => {
      logger.error('Failed to refresh source stats:', e)
    })

    // 立即返回缓存的 counts（如果有），否则返回默认值
    return allCountsMap[source] || { review: 0, lapse: 0, spelling: 0, today_spell: 0 }
  }

  const initializeFromData = (data: {
    current_source?: string
    source_stats?: Record<string, SourceStats>
  }) => {
    // 设置当前源
    if (data.current_source) {
      currentSource.value = data.current_source
      sessionStorage.setItem('currentSource', data.current_source)
    }

    // 动态加载源统计数据（total）
    if (data.source_stats) {
      Object.keys(sourceStatsMap).forEach(key => delete sourceStatsMap[key])
      Object.entries(data.source_stats).forEach(([sourceName, stats]) => {
        if (sourceName !== 'all') {
          sourceStatsMap[sourceName] = stats
        }
      })
    }
  }

  return {
    currentSource,
    availableSources,
    sourceStatsMap,
    allCountsMap,
    switchSource,
    initializeFromData,
    loadAvailableSources,
    fetchAllSourcesStats,
    updateAllCaches
  }
}

// For other components - read-only access to WordIndex selection
export function useSourceSelectionReadOnly() {
  const currentSource = ref<Source>('')
  const availableSources = ref<string[]>(['IELTS'])

  const initializeFromData = async () => {
    try {
      const config = await _loadSourceConfig()
      availableSources.value = config.sources
      currentSource.value = config.currentSource
    } catch (error) {
      logger.error('Failed to get current source:', error)
      if (!currentSource.value && availableSources.value.length > 0) {
        currentSource.value = availableSources.value[0]
      }
    }
  }

  return {
    currentSource: readonly(currentSource),
    availableSources: readonly(availableSources),
    initializeFromData
  }
}
