/**
 * 来源（source）管理 — 从 SettingsPage.vue 抽出
 *
 * 内聚特性：来源增删、统计加载、桌面拖拽 + 移动端 Touch 排序（含乐观更新 +
 * 失败回滚）。来源的增删改均为「自动保存」，不走统一保存条。
 *
 * 与页面共享的状态从外部注入：globalSettings / updateSettings 来自 useSettings；
 * patchSnapshot 来自页面快照机制（同 tick patch 快照避免 save bar 闪现）；
 * activeTab 删除当前源后需回退；showToast 为页面 toast UI。
 */
import { ref, computed, type Ref } from 'vue'
import { api } from '@/shared/api'
import type { SourceLang, UserSettings } from '@/shared/types'
import { createDefaultSourceSettings, type SettingsPatch } from '@/shared/api/settings-supabase'
import { getSourceLangConfig } from '@/shared/config/sourceLanguage'
import { deleteTtsCacheSource } from '@/shared/utils/audio'
import { logger } from '@/shared/utils/logger'
import { useConfirm } from '@/shared/composables/useConfirm'

/** 与 words.source / current_progress.source 的列宽一致，超长写库会报错 */
export const SOURCE_NAME_MAX_LENGTH = 20

interface SourceManagementDeps {
  globalSettings: Ref<UserSettings | null>
  updateSettings: (newSettings: SettingsPatch) => Promise<UserSettings>
  patchSnapshot: (patcher: (snap: Record<string, unknown>) => void) => void
  activeTab: Ref<string>
  showToast: (message: string) => void
}

export function useSourceManagement({
  globalSettings,
  updateSettings,
  patchSnapshot,
  activeTab,
  showToast,
}: SourceManagementDeps) {
  const { confirm } = useConfirm()
  const localSources = ref<Record<string, SourceLang>>({})
  const localSourceOrder = ref<string[]>([])
  const sourceCount = computed(() => localSourceOrder.value.length)
  const sourceStats = ref<Record<string, number>>({})
  const newSourceName = ref('')
  const newSourceLang = ref<SourceLang>('en')
  const isDeleting = ref(false)

  // 拖拽状态
  const dragIndex = ref<number | null>(null)
  const dropIndex = ref<number | null>(null)

  // 来源管理（自动保存，不受统一保存控制）
  const addSource = async () => {
    const name = newSourceName.value.trim()
    const lang = newSourceLang.value
    if (!name || sourceCount.value >= 3 || name in localSources.value) return
    if (name.length > SOURCE_NAME_MAX_LENGTH) {
      showToast(`来源名称不能超过 ${SOURCE_NAME_MAX_LENGTH} 个字符`)
      return
    }

    // 乐观更新：先更新本地状态防止快速重复提交
    localSources.value[name] = lang
    localSourceOrder.value.push(name)
    newSourceName.value = ''
    newSourceLang.value = 'en'

    // 为新 source 创建默认 sourceSettings
    if (globalSettings.value) {
      globalSettings.value.sourceSettings[name] = createDefaultSourceSettings()
    }
    // 同步 patch 快照，与响应式变更在同一 tick 内完成，避免 save bar 闪现
    patchSnapshot(snap => {
      const ss = snap.sourceSettings as Record<string, unknown> | undefined
      if (ss) ss[name] = JSON.parse(JSON.stringify(createDefaultSourceSettings()))
    })

    try {
      await updateSettings({
        sources: {
          customSources: { ...localSources.value },
          sourceOrder: [...localSourceOrder.value],
        },
        sourceSettings: { [name]: createDefaultSourceSettings() },
      })
      activeTab.value = name
      showToast(`已添加来源"${name}"`)
    } catch (error) {
      delete localSources.value[name]
      localSourceOrder.value = localSourceOrder.value.filter(s => s !== name)
      if (globalSettings.value) delete globalSettings.value.sourceSettings[name]
      // 回滚快照
      patchSnapshot(snap => {
        const ss = snap.sourceSettings as Record<string, unknown> | undefined
        if (ss) delete ss[name]
      })
      logger.error('添加来源失败:', error)
      showToast('添加失败，请重试')
    }
  }

  const confirmDeleteSource = async (source: string) => {
    const wordCount = sourceStats.value[source] || 0
    if (!(await confirm({
      message: `删除来源"${source}"将删除 ${wordCount} 个单词，不可撤销！`,
      danger: true,
    }))) return

    try {
      isDeleting.value = true
      const ttsLang = getSourceLangConfig(source, localSources.value).ttsLang
      await api.config.deleteSource(source)
      if (ttsLang) deleteTtsCacheSource(source)
      delete localSources.value[source]
      if (globalSettings.value) delete globalSettings.value.sourceSettings[source]
      localSourceOrder.value = localSourceOrder.value.filter(s => s !== source)
      if (globalSettings.value?.sources) {
        delete globalSettings.value.sources.customSources[source]
        globalSettings.value.sources.sourceOrder = localSourceOrder.value
      }
      // 同步 patch 快照，与响应式变更在同一 tick 内完成，避免 await 期间 save bar 闪现
      patchSnapshot(snap => {
        const ss = snap.sourceSettings as Record<string, unknown> | undefined
        if (ss) delete ss[source]
      })
      if (activeTab.value === source) {
        activeTab.value = localSourceOrder.value[0] || '__global__'
      }
      await loadSourceStats()
      showToast(`已删除来源"${source}"`)
    } catch (error) {
      logger.error('删除来源失败:', error)
      showToast('删除失败，请重试')
    } finally {
      isDeleting.value = false
    }
  }

  // 拖拽排序（桌面端 HTML5 Drag and Drop）
  const onDragStart = (index: number, e: DragEvent) => {
    dragIndex.value = index
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
    }
  }

  const onDragOver = (index: number) => {
    dropIndex.value = index
  }

  const onDragEnd = () => {
    commitDrag()
  }

  // 拖拽排序（移动端 Touch Events）
  const touchStartY = ref(0)
  const touchStartX = ref(0)
  const touchMoved = ref(false)

  const onTouchStart = (index: number, e: TouchEvent) => {
    if (localSourceOrder.value.length <= 1) return
    dragIndex.value = index
    const touch = e.touches[0]
    touchStartY.value = touch.clientY
    touchStartX.value = touch.clientX
    touchMoved.value = false
  }

  const onTouchMove = (e: TouchEvent) => {
    if (dragIndex.value === null) return
    const touch = e.touches[0]

    // 判断是否超过拖拽阈值（5px），避免误触
    if (!touchMoved.value) {
      const dx = Math.abs(touch.clientX - touchStartX.value)
      const dy = Math.abs(touch.clientY - touchStartY.value)
      if (dx < 5 && dy < 5) return
      touchMoved.value = true
    }

    // 进入拖拽后才阻止默认滚动
    e.preventDefault()

    // 找到手指下方的 source-chip 元素
    const el = document.elementFromPoint(touch.clientX, touch.clientY)
    if (!el) return
    const chip = el.closest('.source-chip') as HTMLElement | null
    if (!chip) return

    // 从 DOM 顺序确定目标索引
    const chips = Array.from(chip.parentElement!.querySelectorAll('.source-chip'))
    const targetIndex = chips.indexOf(chip)
    if (targetIndex !== -1) {
      dropIndex.value = targetIndex
    }
  }

  const onTouchEnd = () => {
    if (!touchMoved.value) {
      // 没有实际拖拽，清除状态
      dragIndex.value = null
      dropIndex.value = null
      return
    }
    commitDrag()
  }

  // 共用：提交拖拽结果
  const commitDrag = async () => {
    const from = dragIndex.value
    const to = dropIndex.value
    dragIndex.value = null
    dropIndex.value = null

    if (from === null || to === null || from === to) return

    // 保存旧顺序用于回滚
    const oldOrder = [...localSourceOrder.value]

    // 数组重排
    const order = [...oldOrder]
    const [moved] = order.splice(from, 1)
    order.splice(to, 0, moved)
    localSourceOrder.value = order

    // 自动保存
    try {
      await updateSettings({
        sources: {
          customSources: { ...localSources.value },
          sourceOrder: [...localSourceOrder.value],
        },
      })
      showToast('排序已保存')
    } catch (error) {
      localSourceOrder.value = oldOrder
      logger.error('保存排序失败:', error)
    }
  }

  const loadSourceStats = async () => {
    try {
      sourceStats.value = await api.config.getSourcesStats(Object.keys(localSources.value))
    } catch (error) {
      logger.error('加载来源统计失败:', error)
    }
  }

  return {
    localSources,
    localSourceOrder,
    sourceCount,
    sourceStats,
    newSourceName,
    newSourceLang,
    isDeleting,
    dragIndex,
    dropIndex,
    addSource,
    confirmDeleteSource,
    onDragStart,
    onDragOver,
    onDragEnd,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    loadSourceStats,
  }
}
