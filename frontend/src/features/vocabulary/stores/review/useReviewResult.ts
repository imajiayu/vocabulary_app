/**
 * 复习结果处理：submitResult, stopReviewWord, notification, loads cache
 */
import { ref } from 'vue'
import type { Ref } from 'vue'
import type { SpellingData, Word, UserSettings } from '@/shared/types'
import type { ReviewNotificationData } from '@/shared/api/words'
import type { ReviewMode } from '../review'
import { api } from '@/shared/api'
import {
  calculateReviewResult,
  persistReviewResult,
  calculateSpellingResult,
  persistSpellingResult,
} from '@/shared/services/wordResultService'
import { addDays, getUtcToday } from '@/shared/utils/date'
import { findOptimalDay } from '@/shared/core/loadBalancer'
import { calculateSpellStrength } from '@/shared/core/spellRepetition'
import { useSettings } from '@/shared/composables/useSettings'
import { reviewLogger as log } from '@/shared/utils/logger'

export interface ReviewNotificationState {
  show: boolean
  data: ReviewNotificationData | null
}

/** 本次会话的正确/错误与参数变化累计，用于完成界面的统计展示。 */
export interface SessionStats {
  reviewCorrect: number
  reviewWrong: number
  reviewCount: number
  reviewEfDeltaSum: number
  spellCorrect: number
  spellWrong: number
  spellCount: number
  spellStrengthDeltaSum: number
}

/**
 * 判定本次拼写是否算"弱表现"（即 strength 没有增加且非满分锁顶）。
 * 与 WordSidebar 红色标记使用同一套规则。
 */
export function isSpellWeak(prevStrength: number, gain: number): boolean {
  const isLockedAtMax = prevStrength >= 5.0 && gain === 0
  return gain <= 0 && !isLockedAtMax
}

// 处理上下文：各模式处理函数共用的参数
interface ProcessContext {
  wordForCalc: Word
  result: { is_spelling: boolean; remembered: boolean; elapsed_time?: number; spelling_data?: SpellingData }
  source: string
  wordQueue: Word[]
  wordId: number
  userSettings: UserSettings
}

// 辅助：递增 loads cache 中对应天的负荷
function incrementLoadsCache(cache: number[] | null, dayIndex: number): void {
  if (cache && dayIndex >= 0 && dayIndex < cache.length) {
    cache[dayIndex]++
  }
}

// 辅助：更新 wordQueue 中对应单词的字段
function updateWordInQueue(wordQueue: Word[], wordId: number, updates: Partial<Word>): void {
  const idx = wordQueue.findIndex(w => w.id === wordId)
  if (idx !== -1) {
    wordQueue[idx] = { ...wordQueue[idx], ...updates }
  }
}

// 辅助：构造"复习重置"通知（EF 走低，ease_factor 变体）。
// 被 handleMasteredReview 与侧边栏 applyForgetReset 共用，避免逐字复刻通知 blob。
function buildEaseFactorResetNotification(
  word: string,
  easeChange: number,
  newEaseValue: number,
  nextReviewDate: string,
  interval: number,
  elapsedTime = 0,
): ReviewNotificationData {
  return {
    word,
    param_type: 'ease_factor',
    param_change: easeChange,
    new_param_value: newEaseValue,
    next_review_date: nextReviewDate,
    breakdown: {
      elapsed_time: elapsedTime,
      remembered: false,
      score: 0,
      repetition: 0,
      interval,
    },
  }
}

// 辅助：构造"拼写重置"通知（strength 归零，spell_strength 变体）。
// 被 handleSkilledSpelling 与侧边栏 applySpellReset 共用。
function buildSpellResetNotification(
  word: string,
  oldStrength: number,
  nextReviewDate: string,
  remembered: boolean,
): ReviewNotificationData {
  return {
    word,
    param_type: 'spell_strength',
    param_change: -oldStrength,
    new_param_value: 0,
    next_review_date: nextReviewDate,
    breakdown: {
      remembered,
      typed_count: 0,
      backspace_count: 0,
      word_length: word.length,
      avg_key_interval: 0,
      longest_pause: 0,
      total_typing_time: 0,
      audio_requests: 0,
      accuracy_score: 0,
      fluency_score: 0,
      independence_score: 0,
      weighted_accuracy: 0,
      weighted_fluency: 0,
      weighted_independence: 0,
      total_score: 0,
      strength_gain: -oldStrength,
    },
  }
}

export function useReviewResult() {
  const { loadSettings } = useSettings()

  const wordResults = ref<Map<number, boolean>>(new Map())
  const notification = ref<ReviewNotificationState>({
    show: false,
    data: null
  })
  const persistError = ref<string | null>(null)
  const reportPersistError = (message: string) => {
    persistError.value = message
  }

  // 负荷缓存：会话内复用
  const reviewLoadsCache = ref<number[] | null>(null)
  const spellLoadsCache = ref<number[] | null>(null)

  // 拼写模式：强度变化 <= 0 且非"满分锁顶"的单词（用于侧边栏红色标记）
  const spellWeakWords = ref<Set<number>>(new Set())

  // 本次会话统计（仅 mode_review / mode_spelling 计入，完成界面展示）
  const sessionStats = ref<SessionStats>({
    reviewCorrect: 0,
    reviewWrong: 0,
    reviewCount: 0,
    reviewEfDeltaSum: 0,
    spellCorrect: 0,
    spellWrong: 0,
    spellCount: 0,
    spellStrengthDeltaSum: 0,
  })

  const closeNotification = () => {
    notification.value = { show: false, data: null }
  }

  // === 模式 1：普通复习 ===
  const handleReviewMode = async (ctx: ProcessContext) => {
    if (!reviewLoadsCache.value) {
      reviewLoadsCache.value = await api.words.getDailyReviewLoadsDirect(
        ctx.source, ctx.userSettings.sourceSettings[ctx.source]?.learning?.maxPrepDays || 45
      )
    }
    const calcResult = calculateReviewResult(
      ctx.wordForCalc, ctx.result.remembered, ctx.result.elapsed_time ?? 3,
      ctx.userSettings, reviewLoadsCache.value
    )

    // 毕业（不再复习）时不纳入未来负荷：单词已从队列移除，不会在 scheduledDay 再次出现
    if (!calcResult.persistData.should_stop_review) {
      incrementLoadsCache(reviewLoadsCache.value, calcResult.scheduledDay - 1)
    }
    notification.value = { show: true, data: calcResult.notification }

    // 会话统计：正确/错误 + EF 变化（满分锁顶时 delta=0 自然计入平均）
    const efDelta = Math.round(
      (calcResult.persistData.ease_factor - ctx.wordForCalc.ease_factor) * 100
    ) / 100
    sessionStats.value.reviewCount++
    sessionStats.value.reviewEfDeltaSum += efDelta
    if (ctx.result.remembered) {
      sessionStats.value.reviewCorrect++
    } else {
      sessionStats.value.reviewWrong++
    }

    const pd = calcResult.persistData
    updateWordInQueue(ctx.wordQueue, ctx.wordId, {
      ease_factor: pd.ease_factor,
      repetition: pd.repetition,
      interval: pd.interval,
      next_review: pd.next_review,
      lapse: pd.lapse,
      remember_count: pd.current_remember_count + pd.remember_inc,
      forget_count: pd.current_forget_count + pd.forget_inc,
      avg_elapsed_time: pd.avg_elapsed_time,
      stop_review: pd.should_stop_review ? 1 : ctx.wordForCalc.stop_review,
    })

    await persistReviewResult(calcResult.persistData, {
      source: ctx.source,
      elapsed_time: Math.round(ctx.result.elapsed_time ?? 3),
      score: calcResult.persistData.score,
    })
  }

  // === 模式 2：拼写练习 ===
  const handleSpellingMode = async (ctx: ProcessContext) => {
    if (!ctx.result.spelling_data) {
      log.error('Missing spelling_data in spelling mode')
      return
    }
    if (!spellLoadsCache.value) {
      spellLoadsCache.value = await api.words.getDailySpellLoadsDirect(
        ctx.source, ctx.userSettings.sourceSettings[ctx.source]?.learning?.maxPrepDays || 45
      )
    }
    const calcResult = calculateSpellingResult(
      ctx.wordForCalc, ctx.result.remembered, ctx.result.spelling_data,
      ctx.userSettings, spellLoadsCache.value
    )

    // 毕业（不再拼写）时不纳入未来负荷：单词已从拼写队列移除
    if (!calcResult.persistData.should_stop_spell) {
      incrementLoadsCache(spellLoadsCache.value, calcResult.interval - 1)
    }
    notification.value = { show: true, data: calcResult.notification }

    // 强度变化 <= 0 且非"满分锁顶"→ 侧边栏标记为弱表现（红色）
    const prevStrength = ctx.wordForCalc.spell_strength ?? 0
    const gain = calcResult.notification.param_change
    const weak = isSpellWeak(prevStrength, gain)
    if (weak) {
      spellWeakWords.value.add(ctx.wordId)
    } else {
      spellWeakWords.value.delete(ctx.wordId)
    }

    // 会话统计：与 WordSidebar 绿/红判定一致 — 绿色（正确）= remembered && !weak。
    // 满分锁顶（prevStrength>=5.0 且 gain=0）由 isSpellWeak 排除在 weak 之外，自然算正确。
    sessionStats.value.spellCount++
    sessionStats.value.spellStrengthDeltaSum += gain
    if (ctx.result.remembered && !weak) {
      sessionStats.value.spellCorrect++
    } else {
      sessionStats.value.spellWrong++
    }

    updateWordInQueue(ctx.wordQueue, ctx.wordId, {
      spell_strength: calcResult.persistData.new_strength,
      spell_next_review: calcResult.persistData.next_review,
      stop_spell: calcResult.persistData.should_stop_spell ? 1 : ctx.wordForCalc.stop_spell,
    })

    await persistSpellingResult(calcResult.persistData, {
      source: ctx.source,
      elapsed_time: Math.round((ctx.result.spelling_data?.inputAnalysis?.totalTypingTime ?? 0) / 1000),
      score: ctx.result.remembered ? 5 : 1,
    })
  }

  // === 模式 3：已掌握复习 ===
  const handleMasteredReview = async (ctx: ProcessContext) => {
    const today = getUtcToday()

    if (ctx.result.remembered) {
      // 记住了：更新 last_review + remember_count
      await api.words.updateWordDirect(ctx.wordId, {
        last_review: today,
        remember_count: ctx.wordForCalc.remember_count + 1,
      })
      return
    }

    // 没记住：重置学习参数 + 取消掌握状态
    if (!reviewLoadsCache.value) {
      reviewLoadsCache.value = await api.words.getDailyReviewLoadsDirect(
        ctx.source, ctx.userSettings.sourceSettings[ctx.source]?.learning?.maxPrepDays || 45
      )
    }

    const { chosenDay } = findOptimalDay({
      baseInterval: 1,
      dailyLimit: ctx.userSettings.sourceSettings[ctx.source]?.learning?.dailyReviewLimit || 100,
      currentLoads: reviewLoadsCache.value,
    })

    const nextReview = addDays(today, chosenDay)
    const newEaseFactor = parseFloat(Math.max(1.3, ctx.wordForCalc.ease_factor - 0.4).toFixed(2))

    const updatePayload = {
      repetition: 0,
      interval: 1,
      next_review: nextReview,
      ease_factor: newEaseFactor,
      lapse: 1,
      stop_review: 0,
      last_review: today,
      forget_count: ctx.wordForCalc.forget_count + 1,
    }

    incrementLoadsCache(reviewLoadsCache.value, chosenDay - 1)
    updateWordInQueue(ctx.wordQueue, ctx.wordId, updatePayload)

    const easeChange = Math.round((newEaseFactor - ctx.wordForCalc.ease_factor) * 100) / 100
    notification.value = {
      show: true,
      data: buildEaseFactorResetNotification(
        ctx.wordForCalc.word, easeChange, newEaseFactor, nextReview, chosenDay,
        Math.round(ctx.result.elapsed_time ?? 3),
      ),
    }

    await api.words.updateWordDirect(ctx.wordId, updatePayload)
  }

  // === 模式 4：已熟练拼写 ===
  const handleSkilledSpelling = async (ctx: ProcessContext) => {
    if (!ctx.result.spelling_data) {
      log.error('Missing spelling_data in skilled spelling mode')
      return
    }

    const needsReset = (() => {
      if (!ctx.result.remembered) return true
      const [, breakdownInfo] = calculateSpellStrength(
        ctx.result.spelling_data!, true, ctx.wordForCalc.word, ctx.wordForCalc.spell_strength
      )
      return (breakdownInfo.total_score ?? 0) < 0.55
    })()

    if (!needsReset) {
      // remembered 且 totalScore >= 0.55：只更新 last_spell 检查时间
      const today = getUtcToday()
      await api.words.updateWordDirect(ctx.wordId, { last_spell: today })
      return
    }

    // 需要重置拼写进度
    if (!spellLoadsCache.value) {
      spellLoadsCache.value = await api.words.getDailySpellLoadsDirect(
        ctx.source, ctx.userSettings.sourceSettings[ctx.source]?.learning?.maxPrepDays || 45
      )
    }

    const today = getUtcToday()
    const { chosenDay } = findOptimalDay({
      baseInterval: 1,
      // fallback 100，与 wordResultService 普通拼写路径的默认上限对齐
      dailyLimit: ctx.userSettings.sourceSettings[ctx.source]?.learning?.dailySpellLimit || 100,
      currentLoads: spellLoadsCache.value,
    })

    const nextSpellReview = addDays(today, chosenDay)
    const updatePayload = {
      spell_strength: 0,
      spell_next_review: nextSpellReview,
      stop_spell: 0,
      last_spell: today,
    }

    incrementLoadsCache(spellLoadsCache.value, chosenDay - 1)
    updateWordInQueue(ctx.wordQueue, ctx.wordId, updatePayload)

    const oldStrength = ctx.wordForCalc.spell_strength ?? 0
    notification.value = {
      show: true,
      data: buildSpellResetNotification(
        ctx.wordForCalc.word, oldStrength, nextSpellReview, ctx.result.remembered,
      ),
    }

    await api.words.updateWordDirect(ctx.wordId, updatePayload)
  }

  // === 主调度函数 ===
  const processNonLapseResult = async (
    wordForCalc: Word,
    result: { is_spelling: boolean; remembered: boolean; elapsed_time?: number; spelling_data?: SpellingData },
    mode: ReviewMode,
    currentSource: string,
    wordQueue: Word[],
    wordId: number
  ) => {
    try {
      const userSettings = await loadSettings()
      const ctx: ProcessContext = {
        wordForCalc, result, wordQueue, wordId, userSettings,
        source: wordForCalc.source || currentSource,
      }

      if (!result.is_spelling && mode === 'mode_review') {
        await handleReviewMode(ctx)
      } else if (result.is_spelling && mode === 'mode_spelling') {
        await handleSpellingMode(ctx)
      } else if (!result.is_spelling && mode === 'mode_mastered_review') {
        await handleMasteredReview(ctx)
      } else if (result.is_spelling && mode === 'mode_skilled_spelling') {
        await handleSkilledSpelling(ctx)
      }

      api.stats.invalidateCache(ctx.source)
    } catch (err) {
      reportPersistError(`「${wordForCalc.word}」的结果未保存，下次会话会再次出现`)
      log.error('Failed to calculate/persist result:', err)
    }
  }

  // 非 lapse 路径的「停止复习/拼写」：两者只差更新的字段，参数化收敛
  const stopWordNonLapse = (
    field: 'stop_review' | 'stop_spell',
    wordId: number,
    wordQueue: Ref<Word[]>
  ) => {
    api.words.updateWordDirect(wordId, { [field]: 1 } as { stop_review?: number; stop_spell?: number })
      .then((updatedWord) => {
        const index = wordQueue.value.findIndex(w => w.id === updatedWord.id)
        if (index !== -1) {
          wordQueue.value[index] = updatedWord
        }
      })
      .catch((err) => {
        const action = field === 'stop_review' ? '不再复习' : '不再拼写'
        reportPersistError(`「${action}」未保存，该词下次会话会再次出现`)
        log.error('Failed to stop word:', err)
      })
  }

  // === 侧边栏「忘记 / 拼写重置」收尾：原在 ReviewPage 复刻队列/负荷/通知，收回 store 统一口径 ===
  // updatedWord 已由调用方（WordSidebar）算好并持久化，这里只做内存态收尾。
  const applyForgetReset = (
    wordId: number,
    updatedWord: Word,
    scheduledDay: number,
    mode: ReviewMode,
    wordQueue: Word[],
  ) => {
    wordResults.value.set(wordId, false)

    // 在替换队列前用旧 ease_factor 算变化量
    const queueWord = wordQueue.find(w => w.id === wordId)
    const oldEaseFactor = queueWord?.ease_factor ?? updatedWord.ease_factor
    const easeChange = Math.round((updatedWord.ease_factor - oldEaseFactor) * 100) / 100

    const index = wordQueue.findIndex(w => w.id === wordId)
    if (index !== -1) wordQueue[index] = updatedWord

    if (mode === 'mode_review') {
      incrementLoadsCache(reviewLoadsCache.value, scheduledDay - 1)
      notification.value = {
        show: true,
        data: buildEaseFactorResetNotification(
          updatedWord.word, easeChange, updatedWord.ease_factor, updatedWord.next_review, scheduledDay,
        ),
      }
    }
  }

  const applySpellReset = (
    wordId: number,
    updatedWord: Word,
    scheduledDay: number,
    mode: ReviewMode,
    wordQueue: Word[],
  ) => {
    // 在替换队列前取旧 spell_strength
    const queueWord = wordQueue.find(w => w.id === wordId)
    const oldStrength = queueWord?.spell_strength ?? 0

    const index = wordQueue.findIndex(w => w.id === wordId)
    if (index !== -1) wordQueue[index] = updatedWord

    if (mode === 'mode_spelling') {
      incrementLoadsCache(spellLoadsCache.value, scheduledDay - 1)
      notification.value = {
        show: true,
        data: buildSpellResetNotification(
          updatedWord.word, oldStrength, updatedWord.spell_next_review ?? '', false,
        ),
      }
    }
  }

  const reset = () => {
    wordResults.value.clear()
    notification.value = { show: false, data: null }
    persistError.value = null
    reviewLoadsCache.value = null
    spellLoadsCache.value = null
    spellWeakWords.value.clear()
    sessionStats.value = {
      reviewCorrect: 0,
      reviewWrong: 0,
      reviewCount: 0,
      reviewEfDeltaSum: 0,
      spellCorrect: 0,
      spellWrong: 0,
      spellCount: 0,
      spellStrengthDeltaSum: 0,
    }
  }

  return {
    wordResults,
    notification,
    persistError,
    reportPersistError,
    reviewLoadsCache,
    spellLoadsCache,
    spellWeakWords,
    sessionStats,
    closeNotification,
    processNonLapseResult,
    stopWordNonLapse,
    applyForgetReset,
    applySpellReset,
    reset,
  }
}
