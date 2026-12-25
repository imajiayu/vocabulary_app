/**
 * 复习队列管理：wordQueue, currentIndex, allWordIds, 分页加载
 */
import { ref, shallowRef } from 'vue'
import type { Word } from '@/shared/types'
import type { ReviewMode } from '../review'
import type { ReviewProgress } from './useReviewProgress'
import { api } from '@/shared/api'
import { useShuffleSelection } from '@/shared/composables/useShuffleSelection'
import { useSourceSelectionReadOnly } from '@/shared/composables/useSourceSelection'
import { useSettings } from '@/shared/composables/useSettings'
import { reviewLogger as log } from '@/shared/utils/logger'

const QUEUE_THRESHOLD = 5      // 剩余词数低于此值时触发后台加载
const BATCH_SIZE = 20           // 每次分页加载的单词数
const TOTAL_LIMIT = 100         // 单次会话的最大单词数

function shuffleInPlace<T>(items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
}

export function useReviewQueue(progress: ReviewProgress) {
  const { shuffle, initializeFromData: initializeShuffle } = useShuffleSelection()
  const { currentSource: configuredSource, initializeFromData: initializeSource } = useSourceSelectionReadOnly()
  const { loadSettings } = useSettings()

  const wordQueue = ref<Word[]>([])
  const currentIndex = ref(0)
  // 本会话的来源：恢复的会话可能与首页当前选中的来源不同
  const currentSource = ref('')
  const isLoading = ref(false)
  const isBackgroundLoading = ref(false)
  const loadError = ref(false)
  const hasMore = ref(true)
  const totalWords = ref(0)
  const initialOffset = ref(0)
  const allWordIds = shallowRef<number[]>([])
  let loadGeneration = 0

  const settings = ref({
    queueThreshold: QUEUE_THRESHOLD,
    batchSize: BATCH_SIZE,
    totalLimit: TOTAL_LIMIT
  })

  const shouldLoadMore = (mode: ReviewMode) => {
    if (mode === 'mode_lapse') return false
    const remaining = wordQueue.value.length - currentIndex.value
    return remaining <= settings.value.queueThreshold && hasMore.value && !isLoading.value && !isBackgroundLoading.value
  }

  const isCompleted = (mode: ReviewMode) => {
    if (mode === 'mode_lapse') {
      return wordQueue.value.length === 0
    }
    return currentIndex.value >= wordQueue.value.length && !hasMore.value
  }

  const globalIndex = (mode: ReviewMode) => {
    if (mode === 'mode_lapse') return 0
    return initialOffset.value + currentIndex.value
  }

  const currentWord = (mode: ReviewMode) => {
    if (wordQueue.value.length === 0) return null
    if (mode === 'mode_lapse') {
      return wordQueue.value[0] || null
    }
    return currentIndex.value < wordQueue.value.length
      ? wordQueue.value[currentIndex.value]
      : null
  }

  /** 作废所有在途加载，返回「本次加载是否已被取代」的判断函数 */
  const supersedeLoads = () => {
    const generation = ++loadGeneration
    isLoading.value = false
    isBackgroundLoading.value = false
    loadError.value = false
    return () => generation !== loadGeneration
  }

  /**
   * 追加下一批单词，返回是否剔除了已不存在的词。
   *
   * 下一批的起点由 initialOffset + wordQueue.length 推算，前提是每个 id 都取回了一行；
   * 快照里的词可能已在别处被删除，取不回来的 id 必须同步剔除，否则后续批次会重复取词。
   */
  const appendNextBatch = async (isStale: () => boolean): Promise<boolean> => {
    let pruned = false
    let words: Word[] = []
    while (words.length === 0) {
      const start = initialOffset.value + wordQueue.value.length
      const batchIds = allWordIds.value.slice(start, start + settings.value.batchSize)
      if (batchIds.length === 0) break

      words = await api.words.getWordsByIdsDirect(batchIds)
      if (isStale()) return false

      if (words.length < batchIds.length) {
        const found = new Set(words.map(w => w.id))
        const missing = new Set(batchIds.filter(id => !found.has(id)))
        allWordIds.value = allWordIds.value.filter(id => !missing.has(id))
        totalWords.value = allWordIds.value.length
        pruned = true
      }
    }
    wordQueue.value.push(...words)
    hasMore.value = initialOffset.value + wordQueue.value.length < allWordIds.value.length
    return pruned
  }

  /** 按当前来源新开一场会话 */
  const loadWords = async (
    mode: ReviewMode,
    graduatedCountRef: { value: number },
    wordGapLevelsRef: { value: Map<number, number> }
  ): Promise<void> => {
    const isStale = supersedeLoads()
    isLoading.value = true

    try {
      await initializeSource()
      if (isStale()) return
      const source = configuredSource.value || 'IELTS'
      currentSource.value = source
      await initializeShuffle(source)
      if (isStale()) return

      if (mode === 'mode_lapse') {
        const newWords = await api.words.getLapseWordsDirect(source, settings.value.totalLimit)
        if (isStale()) return

        if (shuffle.value) shuffleInPlace(newWords)

        wordQueue.value = newWords
        currentIndex.value = 0
        totalWords.value = newWords.length
        graduatedCountRef.value = 0
        wordGapLevelsRef.value = new Map()
        hasMore.value = false

        progress.beginSession({
          mode,
          source,
          shuffle: shuffle.value,
          word_ids: newWords.map(w => w.id),
          initial_lapse_count: newWords.length,
          initial_lapse_word_count: newWords.length
        })
        return
      }

      const userSettings = await loadSettings()
      const lowEfExtra = userSettings.sourceSettings[source]?.learning?.lowEfExtraCount || 0
      const totalLimit = settings.value.totalLimit
      let ids: number[]
      if (mode === 'mode_spelling') {
        ids = await api.words.getSpellingWordIdsDirect(source, totalLimit, shuffle.value)
      } else if (mode === 'mode_mastered_review') {
        ids = await api.words.getMasteredReviewWordIdsDirect(source)
      } else if (mode === 'mode_skilled_spelling') {
        ids = await api.words.getSkilledSpellingWordIdsDirect(source)
      } else {
        ids = await api.words.getReviewWordIdsDirect(source, totalLimit, lowEfExtra)
        if (shuffle.value) shuffleInPlace(ids)
      }
      if (isStale()) return

      wordQueue.value = []
      currentIndex.value = 0
      initialOffset.value = 0
      allWordIds.value = ids
      totalWords.value = ids.length

      await appendNextBatch(isStale)
      if (isStale()) return

      progress.beginSession({
        mode,
        source,
        shuffle: shuffle.value,
        word_ids: allWordIds.value,
        initial_lapse_count: 0,
        initial_lapse_word_count: 0
      })
    } catch (error) {
      if (isStale()) return
      log.error('Failed to load words:', error)
      throw error
    } finally {
      if (!isStale()) isLoading.value = false
    }
  }

  /** 剩余词数不足时在后台续下一批。失败记入 loadError，由页面在队列用尽后提供重试 */
  const loadMore = async (mode: ReviewMode): Promise<void> => {
    if (!shouldLoadMore(mode)) return

    const isStale = supersedeLoads()
    isBackgroundLoading.value = true

    try {
      const pruned = await appendNextBatch(isStale)
      if (pruned) progress.updateSnapshot(allWordIds.value)
    } catch (error) {
      if (isStale()) return
      log.error('Failed to load more words:', error)
      loadError.value = true
    } finally {
      if (!isStale()) isBackgroundLoading.value = false
    }
  }

  /**
   * 恢复上次未完成的会话。没有可恢复的进度时返回 false；
   * 请求失败则抛出 —— 调用方若把失败当成「没有进度」去新开会话，会覆盖掉原会话的快照。
   */
  const restoreFromProgress = async (
    modeRef: { value: ReviewMode },
    graduatedCountRef: { value: number },
    wordGapLevelsRef: { value: Map<number, number> }
  ): Promise<boolean> => {
    const isStale = supersedeLoads()
    isLoading.value = true

    try {
      await progress.settled()
      await loadSettings()
      const data = await api.progress.getRestoreDataDirect()
      if (isStale()) return false

      if (!data) {
        log.log('No valid progress data to restore')
        return false
      }

      const saved = data.progress
      modeRef.value = saved.mode as ReviewMode
      currentSource.value = saved.source
      shuffle.value = saved.shuffle

      if (saved.mode === 'mode_lapse') {
        const words = await api.words.getWordsByIdsDirect(saved.word_ids)
        if (isStale()) return false
        const lapseWords = words.filter(w => w.lapse > 0)

        wordQueue.value = lapseWords
        totalWords.value = saved.initial_lapse_word_count || lapseWords.length
        graduatedCountRef.value = Math.max(0, totalWords.value - lapseWords.length)
        wordGapLevelsRef.value = new Map()
        hasMore.value = false
        currentIndex.value = 0
        progress.resumeSession(0)
      } else {
        wordQueue.value = []
        currentIndex.value = 0
        initialOffset.value = saved.current_index
        allWordIds.value = saved.word_ids
        totalWords.value = data.total

        const pruned = await appendNextBatch(isStale)
        if (isStale()) return false
        progress.resumeSession(saved.current_index)
        if (pruned) progress.updateSnapshot(allWordIds.value)
      }

      return wordQueue.value.length > 0
    } catch (error) {
      if (isStale()) return false
      log.error('Failed to restore progress:', error)
      throw error
    } finally {
      if (!isStale()) isLoading.value = false
    }
  }

  const removeWordFromSnapshot = (wordId: number, mode: ReviewMode): void => {
    if (!allWordIds.value.includes(wordId)) return

    allWordIds.value = allWordIds.value.filter(id => id !== wordId)
    totalWords.value = Math.max(0, totalWords.value - 1)
    progress.updateSnapshot(allWordIds.value, globalIndex(mode))
  }

  const reset = () => {
    supersedeLoads()
    wordQueue.value = []
    currentIndex.value = 0
    totalWords.value = 0
    hasMore.value = true
    initialOffset.value = 0
    allWordIds.value = []
  }

  return {
    wordQueue,
    currentIndex,
    isLoading,
    isBackgroundLoading,
    loadError,
    totalWords,
    initialOffset,
    settings,
    shuffle,
    currentSource,
    shouldLoadMore,
    isCompleted,
    globalIndex,
    currentWord,
    loadWords,
    loadMore,
    restoreFromProgress,
    removeWordFromSnapshot,
    reset,
  }
}
