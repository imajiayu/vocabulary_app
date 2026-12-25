/**
 * 设置页保存 / 脏状态机 — 从 SettingsPage.vue 抽出
 *
 * 维护「最后保存快照」与当前值的差异：isDirty 驱动 save bar，统一保存
 * saveAllSettings、放弃修改 discardChanges，以及自动保存类操作专用的
 * patchSnapshot（同 tick 局部 patch 快照，避免把内存中未持久化的修改纳入快照、
 * 导致 isDirty 误清除而使 save bar 闪现）。
 *
 * 快照只覆盖手动保存字段：sourceSettings / management / hotkeys。
 * patchSnapshot 由本页 setAccent 与 useSourceManagement 共用同一函数实例。
 */
import { ref, computed, onBeforeUnmount, type Ref } from 'vue'
import type { SettingsPatch } from '@/shared/api/settings-supabase'
import type { UserSettings, SourceSpecificSettings } from '@/shared/types'
import { useToast } from '@/shared/composables/useToast'
import { logger } from '@/shared/utils/logger'

type SavableSettings = Pick<UserSettings, 'sourceSettings' | 'management' | 'hotkeys'>

interface SnapshotDeps {
  globalSettings: Ref<UserSettings | null>
  updateSettings: (
    newSettings: SettingsPatch,
    oldSourceSettings?: Record<string, SourceSpecificSettings>
  ) => Promise<UserSettings>
  showToast: (message: string) => void
}

export function useSettingsSnapshot({
  globalSettings,
  updateSettings,
  showToast,
}: SnapshotDeps) {
  const toast = useToast()

  // 脏状态追踪 - 记录最后保存的快照，与当前值对比
  const savedSnapshot = ref<string>('')

  const takeSavableSnapshot = () => {
    if (!globalSettings.value) return ''
    const { sourceSettings, management, hotkeys } = globalSettings.value
    return JSON.stringify({ sourceSettings, management, hotkeys })
  }

  const currentSavableState = computed(takeSavableSnapshot)

  const isDirty = computed(() => {
    if (!savedSnapshot.value || !currentSavableState.value) return false
    return savedSnapshot.value !== currentSavableState.value
  })

  const isSaving = ref(false)
  /** 正在写库的内容，保存成功后成为新快照 */
  let savingSnapshot: string | null = null
  let savePromise: Promise<void> | null = null

  /**
   * 自动保存后 patch 快照中对应字段，而非重拍整个快照
   * （避免将内存中未持久化的 learning/hotkeys 修改纳入快照，导致 isDirty 误清除）
   */
  const patchSnapshot = (patcher: (snap: Record<string, unknown>) => void) => {
    const patch = (snapshot: string) => {
      const snap = JSON.parse(snapshot || '{}')
      patcher(snap)
      return JSON.stringify(snap)
    }
    savedSnapshot.value = patch(savedSnapshot.value)
    if (savingSnapshot !== null) savingSnapshot = patch(savingSnapshot)
  }

  // 统一保存 - 一次性保存所有需要手动保存的设置
  const saveAllSettings = () => {
    savePromise = persistAll().finally(() => { savePromise = null })
    return savePromise
  }

  const persistAll = async () => {
    isSaving.value = true
    // 以点击保存这一刻的内容为准：保存期间的新改动不在请求里，也不能算已保存
    savingSnapshot = takeSavableSnapshot()
    try {
      // v-model 已原地修改内存对象，maxPrepDays 变小检测要用的旧值只能取自快照
      const { sourceSettings: oldSourceSettings } = JSON.parse(savedSnapshot.value) as SavableSettings
      await updateSettings(JSON.parse(savingSnapshot) as SavableSettings, oldSourceSettings)
      savedSnapshot.value = savingSnapshot
      showToast('设置已保存')
    } catch (error) {
      logger.error('保存设置失败:', error)
      showToast('保存失败，请重试')
    } finally {
      savingSnapshot = null
      isSaving.value = false
    }
  }

  // 放弃修改 - 还原到快照状态
  const discardChanges = () => {
    if (!savedSnapshot.value || !globalSettings.value) return
    try {
      const snapshot = JSON.parse(savedSnapshot.value) as SavableSettings
      globalSettings.value.sourceSettings = JSON.parse(JSON.stringify(snapshot.sourceSettings))
      globalSettings.value.management = { ...snapshot.management }
      globalSettings.value.hotkeys = JSON.parse(JSON.stringify(snapshot.hotkeys))
    } catch (error) {
      logger.error('放弃修改失败:', error)
    }
  }

  // 表单直接绑定全局设置，未保存的修改留在内存里会继续参与排期，还可能被别处的保存带进数据库。
  // 正在保存时要等它结束再判断，否则会把刚提交的值还原成旧值
  const discardOnLeave = () => {
    if (savePromise) {
      void savePromise.then(discardOnLeave)
      return
    }
    if (!isDirty.value) return
    discardChanges()
    toast.info('未保存的修改已放弃')
  }
  onBeforeUnmount(discardOnLeave)

  return {
    savedSnapshot,
    takeSavableSnapshot,
    isDirty,
    isSaving,
    patchSnapshot,
    saveAllSettings,
    discardChanges,
  }
}
