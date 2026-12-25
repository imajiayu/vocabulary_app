import { ref } from 'vue'
import { useSettings } from './useSettings'
import { logger } from '@/shared/utils/logger'

/** 复习会话的打乱状态：开始时取来源设置，恢复进度时由快照覆盖 */
export function useShuffleSelection() {
  const shuffle = ref<boolean>(false)
  const { loadSettings } = useSettings()

  const initializeFromData = async (source: string) => {
    try {
      const settings = await loadSettings()
      shuffle.value = settings.sourceSettings[source]?.learning.defaultShuffle ?? false
    } catch (error) {
      logger.error('Failed to get current shuffle:', error)
      shuffle.value = false
    }
  }

  return {
    shuffle,
    initializeFromData
  }
}
