/**
 * 关系生成（SSE）状态与操作 — 从 SettingsPage.vue 抽出
 *
 * 收敛关系统计 + 生成任务的全部状态机：SSE 进度流、启动/停止/清空、
 * 启动时拉取活跃任务。纯 script 逻辑，模板与 CSS 仍留在 SettingsPage。
 *
 * 生命周期由调用方负责：onMounted 调 loadRelationStats/initGenerationStatus，
 * onUnmounted 调 closeSSE。showToast 由调用方注入（toast UI 属页面）。
 */
import { ref } from 'vue'
import { api } from '@/shared/api'
import type { GenerationTaskStatus } from '@/shared/api/relations'
import { logger } from '@/shared/utils/logger'
import { type IconName } from '@/shared/components/controls/Icons.vue'
import { useConfirm } from '@/shared/composables/useConfirm'

const emptyStatus = (status: GenerationTaskStatus['status']): GenerationTaskStatus => ({
  status,
  processed: 0,
  total: 0,
  found: 0,
  saved: 0,
  skipped: 0,
  save_errors: 0,
})

const isActive = (s?: GenerationTaskStatus) => s?.status === 'queued' || s?.status === 'running'

export function useRelationsGeneration(showToast: (message: string) => void) {
  const { confirm } = useConfirm()
  // 关系统计
  const relationStats = ref({
    synonym: 0,
    antonym: 0,
    root: 0,
    confused: 0,
    topic: 0,
    total: 0,
  })

  const loadRelationStats = async () => {
    try {
      const data = await api.relations.getStatsDirect()
      relationStats.value = data
    } catch (error) {
      logger.error('加载关系统计失败:', error)
    }
  }

  const relationTypes: { type: string; label: string; icon: IconName }[] = [
    { type: 'synonym', label: '同义词', icon: 'synonym' },
    { type: 'antonym', label: '反义词', icon: 'antonym' },
    { type: 'root', label: '词根', icon: 'word-root' },
    { type: 'confused', label: '易混淆', icon: 'confused' },
    { type: 'topic', label: '主题', icon: 'topic' },
  ]

  const generationStatus = ref<Record<string, GenerationTaskStatus>>({})
  let eventSource: EventSource | null = null

  /** 进行中（含排队） */
  const isRunning = (type: string) => isActive(generationStatus.value[type])

  const hasResult = (type: string) => {
    const s = generationStatus.value[type]
    return s && (s.status === 'completed' || s.status === 'stopped')
  }

  const clearResultAfterDelay = (type: string, delay = 5000) => {
    setTimeout(() => {
      const s = generationStatus.value[type]
      if (s && (s.status === 'completed' || s.status === 'stopped')) {
        generationStatus.value[type] = { ...s, status: 'idle' }
      }
    }, delay)
  }

  const progressPercent = (type: string) => {
    const s = generationStatus.value[type]
    if (!s || !s.total) return 0
    return Math.round((s.processed / s.total) * 100)
  }

  const progressLabel = (type: string) =>
    generationStatus.value[type]?.status === 'queued' ? '排队中' : `${progressPercent(type)}%`

  /** 任务结束（含后端重启导致任务丢失，此时服务端状态为 idle） */
  const finishTask = (type: string, status: GenerationTaskStatus) => {
    // 每次建连服务端都会重放此前已结束任务的终态，只处理本页正在等的
    if (!isRunning(type)) return

    generationStatus.value[type] = status
    loadRelationStats()
    clearResultAfterDelay(type)

    const label = relationTypes.find((r) => r.type === type)?.label
    if (status.status === 'idle' || status.status === 'error') {
      showToast(`${label}关系生成中断，请重新生成`)
    } else if (status.save_errors) {
      showToast(`${label}关系有 ${status.save_errors} 批保存失败，请重新生成`)
    }
  }

  const ensureSSE = async () => {
    if (eventSource) return

    eventSource = await api.relations.createProgressStream()

    eventSource.addEventListener('progress', (e) => {
      const data = JSON.parse((e as MessageEvent).data)
      for (const [rt, status] of Object.entries(data)) {
        generationStatus.value[rt] = status as GenerationTaskStatus
      }
    })

    const onFinished = (e: Event) => {
      const data = JSON.parse((e as MessageEvent).data)
      finishTask(data.relation_type, data)
    }
    eventSource.addEventListener('completed', onFinished)
    eventSource.addEventListener('stopped', onFinished)

    eventSource.addEventListener('error', (e) => {
      if (e instanceof MessageEvent && e.data) {
        // 后端推送的任务失败事件
        onFinished(e)
      } else if (eventSource?.readyState === EventSource.CLOSED) {
        // 浏览器自身的连接错误：多数会自动重连，CLOSED 表示它已放弃（如重连时 token 过期返回 401）
        syncAfterDisconnect()
      }
    })

    eventSource.addEventListener('done', syncAfterDisconnect)
  }

  /**
   * 进度流断开后与服务端对账。断开不等于任务结束（空闲超时、后端重启、token 过期都会断），
   * 不对账的话界面会一直停在「运行中」。
   */
  const syncAfterDisconnect = async () => {
    closeSSE()
    const pending = relationTypes.map((r) => r.type).filter(isRunning)
    if (!pending.length) return

    try {
      const status = await api.relations.getGenerationStatus()
      for (const type of pending) {
        if (isActive(status[type])) generationStatus.value[type] = status[type]
        else finishTask(type, status[type])
      }
      if (pending.some(isRunning)) await ensureSSE()
    } catch (error) {
      logger.error('同步生成状态失败:', error)
      showToast('生成进度连接已断开，请刷新页面查看结果')
    }
  }

  const closeSSE = () => {
    if (eventSource) {
      eventSource.close()
      eventSource = null
    }
  }

  const handleGenerate = async (type: string) => {
    try {
      generationStatus.value[type] = emptyStatus('running')
      await api.relations.startGeneration(type)
      ensureSSE()
    } catch (error: any) {
      logger.error('启动生成失败:', error)
      generationStatus.value[type] = emptyStatus('idle')
      showToast(error.apiMessage || '启动生成失败')
    }
  }

  const handleStop = async (type: string) => {
    try {
      await api.relations.stopGeneration(type)
    } catch (error) {
      logger.error('停止生成失败:', error)
    }
  }

  const handleClear = async (type: string, label: string) => {
    const count = relationStats.value[type as keyof typeof relationStats.value] || 0
    if (!(await confirm({
      message: `确定清空所有${label}关系（${count} 对）？此操作不可撤销。`,
      danger: true,
    }))) return

    try {
      await api.relations.clearByType(type)
      await loadRelationStats()
      showToast(`已清空${label}关系`)
    } catch (error) {
      logger.error('清空关系失败:', error)
      showToast('清空失败，请重试')
    }
  }

  const initGenerationStatus = async () => {
    try {
      const status = await api.relations.getGenerationStatus()
      generationStatus.value = status

      // 有活跃任务则开启 SSE
      if (Object.values(status).some(isActive)) {
        ensureSSE()
      }

      // 已完成的任务 5 秒后自动消失
      for (const [rt, s] of Object.entries(status)) {
        if (s.status === 'completed' || s.status === 'stopped') {
          clearResultAfterDelay(rt)
        }
      }
    } catch {
      // 后端未启动时忽略
    }
  }

  return {
    relationStats,
    relationTypes,
    generationStatus,
    loadRelationStats,
    isRunning,
    hasResult,
    progressPercent,
    progressLabel,
    handleGenerate,
    handleStop,
    handleClear,
    initGenerationStatus,
    closeSSE,
  }
}
