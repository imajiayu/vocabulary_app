/**
 * 复习 Store — 薄编排层
 *
 * 组合 5 个子模块，保持对外接口不变：
 * - useReviewQueue:    队列管理、分页加载、进度恢复
 * - useReviewProgress: 会话快照与索引的持久化
 * - useReviewResult:   结果计算、通知、负荷缓存
 * - useLapseSession:   Expanding Retrieval Practice
 * - useAudioPreloader: 音频预加载、缓存清理
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { SpellingData, Word } from '@/shared/types'

import { useReviewQueue } from './review/useReviewQueue'
import { useReviewProgress } from './review/useReviewProgress'
import { useReviewResult } from './review/useReviewResult'
import { useLapseSession } from './review/useLapseSession'
import { useAudioPreloader } from './review/useAudioPreloader'

export interface WordResult {
  is_spelling: boolean
  remembered: boolean
  elapsed_time?: number
  spelling_data?: SpellingData
  mode?: ReviewMode
}

export type ReviewMode = 'mode_review' | 'mode_lapse' | 'mode_spelling' | 'mode_mastered_review' | 'mode_skilled_spelling'
export type AudioType = 'us' | 'uk'

export type { ReviewNotificationState } from './review/useReviewResult'

export const useReviewStore = defineStore('review', () => {
  // === 子模块 ===
  const progress = useReviewProgress()
  const queue = useReviewQueue(progress)
  const result = useReviewResult()
  const lapse = useLapseSession(progress, result.reportPersistError)

  // 状态
  const mode = ref<ReviewMode>('mode_review')
  const audioType = ref<AudioType>('us')

  // Lapse 模式队列原地修改时递增，驱动预加载 watcher 重新触发
  const queueVersion = ref(0)

  // 音频预加载（需要传入 refs）
  const audio = useAudioPreloader(queue.wordQueue, queue.currentIndex, audioType, mode, queueVersion)

  // === 计算属性（代理到子模块） ===
  const currentWord = computed(() => queue.currentWord(mode.value))

  const progressPercent = computed(() => {
    if (mode.value === 'mode_lapse') {
      return lapse.progressPercent(queue.totalWords.value)
    }
    return 0
  })

  const isCompleted = computed(() => queue.isCompleted(mode.value))
  const globalIndex = computed(() => queue.globalIndex(mode.value))

  // === 方法 ===
  const loadMore = () => queue.loadMore(mode.value)

  // 非 lapse 模式推进到下一个词。索引随推进立即落库，不等本次结果保存：
  // 结果保存失败的词 next_review 不变，下次会话仍会出现；反过来索引落后会让已答的词被重复计算
  const advanceQueue = () => {
    queue.currentIndex.value++
    progress.advanceIndex(globalIndex.value)
    void loadMore()
  }

  const submitResult = (wordId: number, wordResult: WordResult): void => {
    result.wordResults.value.set(wordId, wordResult.remembered)

    const wordForCalc = currentWord.value

    // === Lapse 模式 ===
    if (mode.value === 'mode_lapse') {
      lapse.processLapseResult(
        queue.wordQueue.value,
        wordId,
        wordResult.remembered,
        wordResult.elapsed_time ?? 3
      )
      queueVersion.value++
      return
    }

    // === 非 Lapse 模式 ===
    advanceQueue()

    if (!wordForCalc) return

    const source = wordForCalc.source || queue.currentSource.value || 'IELTS'

    result.processNonLapseResult(
      wordForCalc,
      wordResult,
      mode.value,
      source,
      queue.wordQueue.value,
      wordId
    )
  }

  const stopReviewWord = (wordId: number): void => {
    result.wordResults.value.set(wordId, true)

    if (mode.value === 'mode_lapse') {
      lapse.stopLapseWord(queue.wordQueue.value, wordId)
      queueVersion.value++
    } else {
      advanceQueue()
      result.stopWordNonLapse('stop_review', wordId, queue.wordQueue)
    }
  }

  const stopSpellWord = (wordId: number): void => {
    result.wordResults.value.set(wordId, true)
    advanceQueue()
    result.stopWordNonLapse('stop_spell', wordId, queue.wordQueue)
  }

  // 侧边栏「忘记 / 拼写重置」：注入当前 mode + 队列，逻辑在 useReviewResult 内
  const applyForgetReset = (wordId: number, updatedWord: Word, scheduledDay: number): void => {
    result.applyForgetReset(wordId, updatedWord, scheduledDay, mode.value, queue.wordQueue.value)
  }

  const applySpellReset = (wordId: number, updatedWord: Word, scheduledDay: number): void => {
    result.applySpellReset(wordId, updatedWord, scheduledDay, mode.value, queue.wordQueue.value)
  }

  const removeWordFromLapseSession = (wordId: number): void => {
    lapse.removeWordFromLapseSession(queue.wordQueue.value, wordId, queue.totalWords)
    queueVersion.value++
  }

  const removeWordFromSnapshot = (wordId: number): void => {
    queue.removeWordFromSnapshot(wordId, mode.value)
  }

  const switchMode = async (newMode: ReviewMode): Promise<void> => {
    mode.value = newMode
    queue.currentIndex.value = 0
    queue.initialOffset.value = 0
    result.reviewLoadsCache.value = null
    result.spellLoadsCache.value = null
    lapse.reset()
    await queue.loadWords(newMode, lapse.graduatedCount, lapse.wordGapLevels)
  }

  const setAudioType = (type: AudioType) => {
    audioType.value = type
  }

  const restoreFromProgress = async (): Promise<boolean> => {
    result.reviewLoadsCache.value = null
    result.spellLoadsCache.value = null
    lapse.reset()

    return queue.restoreFromProgress(
      mode,
      lapse.graduatedCount,
      lapse.wordGapLevels
    )
  }

  const reset = () => {
    queue.reset()
    result.reset()
    lapse.reset()
  }

  return {
    // 状态
    wordQueue: queue.wordQueue,
    currentIndex: queue.currentIndex,
    currentSource: queue.currentSource,
    mode,
    audioType,
    isLoading: queue.isLoading,
    isBackgroundLoading: queue.isBackgroundLoading,
    loadError: queue.loadError,
    totalWords: queue.totalWords,
    settings: queue.settings,
    wordResults: result.wordResults,
    shuffle: queue.shuffle,
    notification: result.notification,
    persistError: result.persistError,
    reviewLoadsCache: result.reviewLoadsCache,
    spellLoadsCache: result.spellLoadsCache,
    spellWeakWords: result.spellWeakWords,
    sessionStats: result.sessionStats,
    wordGapLevels: lapse.wordGapLevels,
    graduatedCount: lapse.graduatedCount,
    realGraduatedCount: lapse.realGraduatedCount,
    totalCorrect: lapse.totalCorrect,
    lastLapseResult: lapse.lastLapseResult,

    // 计算属性
    currentWord,
    progress: progressPercent,
    isCompleted,
    globalIndex,

    // 方法
    loadMore,
    submitResult,
    stopReviewWord,
    stopSpellWord,
    applyForgetReset,
    applySpellReset,
    removeWordFromLapseSession,
    removeWordFromSnapshot,
    switchMode,
    setAudioType,
    reset,
    restoreFromProgress,
    preloadUpcomingAudio: audio.preloadUpcomingAudio,
    closeNotification: result.closeNotification,
    clearSessionProgress: progress.clearSessionProgress,
  }
})
