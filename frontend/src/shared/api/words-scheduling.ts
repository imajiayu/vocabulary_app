/**
 * 单词调度 — 复习/拼写队列 ID 获取、负荷查询、结果持久化、批量改期
 *
 * 从 words.ts 抽出：这组函数只依赖 supabase / 分页 / 负荷算法，
 * 不涉及 transformWord 或关系查询，故与 words.ts 无循环依赖。
 * WordsApi 对应静态方法瘦身为一行委托，对外签名不变。
 */

import { supabase } from '@/shared/config/supabase'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import { selectDueWordIds, orderDueByUrgency } from '@/shared/core/dueSelection'
import { paginateSupabase } from './pagination'
import { throwIfError } from './errors'
import { getUtcToday } from '@/shared/utils/date'

// 负荷调整所需的轻量调度数据
export interface WordScheduleData {
  id: number
  word: string
  next_review: string | null
  spell_next_review: string | null
  stop_review: number
  stop_spell: number
}

/**
 * 获取已掌握的复习 ID（stop_review = 1），按 last_review 排序
 */
export async function getMasteredReviewWordIds(source: string): Promise<number[]> {
  const userId = getCurrentUserId()

  const allRows = await paginateSupabase<Record<string, unknown>>((from, to) =>
    supabase
      .from('words')
      .select('id, last_review')
      .eq('user_id', userId)
      .eq('stop_review', 1)
      .eq('source', source)
      .range(from, to)
  )

  allRows.sort((a, b) => {
    const da = a.last_review as string | null
    const db = b.last_review as string | null
    if (da === null && db === null) return 0
    if (da === null) return -1
    if (db === null) return 1
    return da.localeCompare(db)
  })

  return allRows.map(r => r.id as number)
}

/**
 * 获取已熟练的拼写 ID（stop_spell = 1），按字母排序
 */
export async function getSkilledSpellingWordIds(source: string): Promise<number[]> {
  const userId = getCurrentUserId()

  const allRows = await paginateSupabase<Record<string, unknown>>((from, to) =>
    supabase
      .from('words')
      .select('id, word, last_spell')
      .eq('user_id', userId)
      .eq('stop_spell', 1)
      .eq('source', source)
      .range(from, to)
  )

  // 按 last_spell 排序：NULL 优先（从未检查过），然后旧日期在前
  const sorted = allRows.sort((a, b) => {
    const aDate = a.last_spell as string | null
    const bDate = b.last_spell as string | null
    if (!aDate && !bDate) return 0
    if (!aDate) return -1
    if (!bDate) return 1
    return aDate.localeCompare(bDate)
  })
  return sorted.map(r => r.id as number)
}

/**
 * 获取需要复习的单词 ID 列表
 */
export async function getReviewWordIds(
  source: string,
  limit?: number,
  lowEfExtraCount = 0
): Promise<number[]> {
  const userId = getCurrentUserId()
  const today = getUtcToday()

  // 1. 查询到期的单词
  const dueRows = await paginateSupabase<Record<string, unknown>>((from, to) =>
    supabase
      .from('words')
      .select('id, word, next_review')
      .eq('user_id', userId)
      .eq('stop_review', 0)
      .not('next_review', 'is', null)
      .lte('next_review', today)
      .eq('source', source)
      .range(from, to)
  )

  // 按紧急度（next_review 最逾期优先）选取，再按字母重排展示——
  // 避免"先字母排序再截断 limit"导致字母靠后的词被长期饿死（B1）。
  const dueIds = selectDueWordIds(
    (dueRows || []).map(r => ({
      id: r.id as number,
      word: r.word as string,
      next_review: r.next_review as string,
    })),
    limit
  )

  // 2. 查询低 EF 额外单词（排除今天已复习的）
  if (lowEfExtraCount > 0) {
    let lowEfQuery = supabase
      .from('words')
      .select('id, word')
      .eq('user_id', userId)
      .eq('stop_review', 0)
      .eq('source', source)
      .not('next_review', 'is', null)
      .order('ease_factor', { ascending: true })
      .order('repetition', { ascending: true })
      .limit(lowEfExtraCount)

    // 排除今天已复习的单词（保留从未复习过的：last_review IS NULL）
    // 注意不能用 .not('last_review','eq',today)：对 NULL 行求值为 NULL → 会被静默排除
    lowEfQuery = lowEfQuery
      .or(`last_review.is.null,last_review.neq.${today}`)

    // 排除已在 dueIds 中的
    if (dueIds.length > 0) {
      lowEfQuery = lowEfQuery.not('id', 'in', `(${dueIds.join(',')})`)
    }

    const { data: lowEfRows, error: lowEfError } = await lowEfQuery
    throwIfError(lowEfError, '获取低EF单词失败')

    // 先按 EF 选出 N 个（DB 已排序），再按首字母排序用于展示
    const selectedLowEf = (lowEfRows || []).slice(0, lowEfExtraCount)
    selectedLowEf.sort((a, b) =>
      (a.word as string).toLowerCase().localeCompare((b.word as string).toLowerCase())
    )
    const lowEfIds = selectedLowEf.map(r => r.id as number)
    return [...dueIds, ...lowEfIds]
  }

  return dueIds
}

/**
 * 获取需要拼写练习的单词 ID 列表
 *
 * 排序逻辑：到期 > 从未拼写 > 未到期
 * - shuffle=false: 每个分组内按首字母升序
 * - shuffle=true: 保持分组顺序，但每个分组内部随机
 *
 * 使用 3 个独立查询按优先级分组获取，避免 PostgREST 默认行数限制（1000）
 * 导致高优先级单词被截断丢失。
 */
export async function getSpellingWordIds(
  source: string,
  limit?: number,
  shuffle = false
): Promise<number[]> {
  const userId = getCurrentUserId()
  const today = getUtcToday()

  // 公共筛选条件
  const baseFilter = {
    user_id: userId,
    stop_spell: 0,
    source,
  }

  // 3 个独立查询按优先级分组获取，使用 paginateSupabase 突破 PostgREST 1000 行限制
  type SpellRow = Record<string, unknown>

  // P0: 到期（spell_next_review <= today）
  const fetchDue = () => paginateSupabase<SpellRow>((from, to) =>
    supabase
      .from('words')
      .select('id, word, spell_next_review')
      .eq('user_id', baseFilter.user_id)
      .eq('stop_spell', baseFilter.stop_spell)
      .eq('source', baseFilter.source)
      .or('repetition.gte.3,spell_strength.not.is.null')
      .not('spell_next_review', 'is', null)
      .lte('spell_next_review', today)
      .range(from, to),
    1000, '获取到期拼写单词失败'
  )

  // P1: 从未拼写（spell_next_review IS NULL）
  const fetchNeverSpelled = () => paginateSupabase<SpellRow>((from, to) =>
    supabase
      .from('words')
      .select('id, word')
      .eq('user_id', baseFilter.user_id)
      .eq('stop_spell', baseFilter.stop_spell)
      .eq('source', baseFilter.source)
      .or('repetition.gte.3,spell_strength.not.is.null')
      .is('spell_next_review', null)
      .range(from, to),
    1000, '获取未拼写单词失败'
  )

  // P2: 未到期（spell_next_review > today）
  const fetchNotYetDue = () => paginateSupabase<SpellRow>((from, to) =>
    supabase
      .from('words')
      .select('id, word')
      .eq('user_id', baseFilter.user_id)
      .eq('stop_spell', baseFilter.stop_spell)
      .eq('source', baseFilter.source)
      .or('repetition.gte.3,spell_strength.not.is.null')
      .gt('spell_next_review', today)
      .range(from, to),
    1000, '获取未到期拼写单词失败'
  )

  // P0 + P1 先并行取；最终结果为 [P0,P1,P2].slice(0,limit)，故 P0+P1 已凑满 limit 时
  // P2 永远不会进入结果，可跳过其全量拉取（输出等价，省一次可能上千行的分页查询）
  const [dueRows, neverSpelledRows] = await Promise.all([fetchDue(), fetchNeverSpelled()])
  const notYetDueRows: SpellRow[] =
    (!limit || dueRows.length + neverSpelledRows.length < limit)
      ? await fetchNotYetDue()
      : []

  // Fisher-Yates 洗牌辅助函数
  const shuffleArray = <T>(arr: T[]): T[] => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }

  const sortByWord = (group: SpellRow[]) =>
    group.sort((a, b) =>
      (a.word as string).toLowerCase().localeCompare((b.word as string).toLowerCase())
    )

  const result: number[] = []

  // P0 到期组：非 shuffle 时按 spell_next_review 紧急度排序（最逾期优先），
  // 避免"先字母排序再截断 limit"导致字母靠后的到期词被饿死（S1）。shuffle 时随机本身即非饿死。
  if (dueRows.length > 0) {
    const ordered = shuffle
      ? shuffleArray(dueRows)
      : orderDueByUrgency(dueRows.map(r => ({
          id: r.id as number,
          word: r.word as string,
          next_review: r.spell_next_review as string,
        })))
    result.push(...ordered.map(r => r.id as number))
  }

  // P1 从未拼写 / P2 未到期：保持原有分组内排序（字母或随机）
  for (const group of [neverSpelledRows, notYetDueRows]) {
    if (group.length === 0) continue
    shuffle ? shuffleArray(group) : sortByWord(group)
    result.push(...group.map(r => r.id as number))
  }

  return limit ? result.slice(0, limit) : result
}

/**
 * 获取今日到期的复习单词数量（用于导入负荷均衡）
 */
export async function getTodayDueCount(source: string): Promise<number> {
  const userId = getCurrentUserId()
  const today = getUtcToday()

  const { count, error } = await supabase
    .from('words')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('source', source)
    .eq('stop_review', 0)
    .lte('next_review', today)

  throwIfError(error, '获取今日到期数量失败')
  return count ?? 0
}

/**
 * 获取未来每日的复习负荷（DB 端 GROUP BY 聚合）
 */
export async function getDailyReviewLoads(
  source: string,
  daysAhead = 45
): Promise<number[]> {
  const { data, error } = await supabase.rpc('get_daily_review_loads', {
    p_source: source,
    p_days_ahead: daysAhead
  })

  throwIfError(error, '获取复习负荷失败')

  // 将稀疏的 {day_offset, review_count} 映射为连续数组
  const loads = new Array(daysAhead).fill(0)
  for (const row of data || []) {
    const idx = (row.day_offset as number) - 1  // day_offset 从 1 开始
    if (idx >= 0 && idx < daysAhead) {
      loads[idx] = Number(row.review_count) || 0
    }
  }
  return loads
}

/**
 * 获取未来每日的拼写负荷（DB 端 GROUP BY 聚合）
 */
export async function getDailySpellLoads(
  source: string,
  daysAhead = 45
): Promise<number[]> {
  const { data, error } = await supabase.rpc('get_daily_spell_loads', {
    p_source: source,
    p_days_ahead: daysAhead
  })

  throwIfError(error, '获取拼写负荷失败')

  const loads = new Array(daysAhead).fill(0)
  for (const row of data || []) {
    const idx = (row.day_offset as number) - 1
    if (idx >= 0 && idx < daysAhead) {
      loads[idx] = Number(row.review_count) || 0
    }
  }
  return loads
}

/**
 * 持久化复习结果到数据库
 *
 * remember_count/forget_count: 前端已持有当前值，直接 +1 写入（单用户无并发）
 */
export async function persistReviewResult(
  wordId: number,
  persistData: {
    last_review: string
    remember_inc: number
    forget_inc: number
    repetition: number
    interval: number
    ease_factor: number
    score: number
    next_review: string
    lapse: number
    avg_elapsed_time: number
    should_stop_review: boolean
    // 前端传入当前计数值，用于增量更新
    current_remember_count: number
    current_forget_count: number
  }
): Promise<void> {
  const userId = getCurrentUserId()
  const values: Record<string, unknown> = {
    last_review: persistData.last_review,
    remember_count: persistData.current_remember_count + persistData.remember_inc,
    forget_count: persistData.current_forget_count + persistData.forget_inc,
    repetition: persistData.repetition,
    interval: persistData.interval,
    ease_factor: persistData.ease_factor,
    last_score: persistData.score,
    next_review: persistData.next_review,
    lapse: persistData.lapse,
    avg_elapsed_time: persistData.avg_elapsed_time,
  }

  if (persistData.should_stop_review) {
    values.stop_review = 1
  }

  const { error } = await supabase
    .from('words')
    .update(values)
    .eq('id', wordId)
    .eq('user_id', userId)

  throwIfError(error, '持久化复习结果失败')
}

/**
 * 插入复习历史记录（fire-and-forget，用于趋势统计）
 */
export async function insertReviewHistory(record: {
  word_id: number
  score: number
  remembered: boolean
  elapsed_time: number
  mode: 'review' | 'spelling'
  source: string
}): Promise<void> {
  const userId = getCurrentUserId()
  const { error } = await supabase
    .from('review_history')
    .insert({
      user_id: userId,
      word_id: record.word_id,
      reviewed_at: new Date().toISOString(),
      score: record.score,
      remembered: record.remembered,
      elapsed_time: record.elapsed_time,
      mode: record.mode,
      source: record.source,
    })

  throwIfError(error, '插入复习历史失败')
}

/**
 * 持久化拼写结果到数据库
 */
export async function persistSpellingResult(
  wordId: number,
  persistData: { new_strength: number; next_review: string; should_stop_spell: boolean }
): Promise<void> {
  const userId = getCurrentUserId()
  const values: Record<string, unknown> = {
    spell_strength: persistData.new_strength,
    spell_next_review: persistData.next_review,
    last_spell: getUtcToday(),
  }

  if (persistData.should_stop_spell) {
    values.stop_spell = 1
  }

  const { error } = await supabase
    .from('words')
    .update(values)
    .eq('id', wordId)
    .eq('user_id', userId)

  throwIfError(error, '持久化拼写结果失败')
}

/**
 * 获取所有活跃单词的调度字段（轻量查询，不含 definition）
 * source 为 'all' 时不过滤来源
 */
export async function getScheduleData(source: string): Promise<WordScheduleData[]> {
  const userId = getCurrentUserId()

  const rawRows = await paginateSupabase<Record<string, unknown>>((from, to) => {
    let query = supabase
      .from('words')
      .select('id, word, next_review, spell_next_review, stop_review, stop_spell')
      .eq('user_id', userId)
    if (source !== 'all') {
      query = query.eq('source', source)
    }
    return query.range(from, to)
  })

  return rawRows.map(row => ({
    id: row.id as number,
    word: row.word as string,
    next_review: row.next_review as string | null,
    spell_next_review: row.spell_next_review as string | null,
    stop_review: Number(row.stop_review) || 0,
    stop_spell: Number(row.stop_spell) || 0,
  }))
}

/**
 * 批量更新复习日期（RPC，单次网络往返）
 */
export async function batchRescheduleReview(wordIds: number[], dates: string[]): Promise<void> {
  const { error } = await supabase.rpc('batch_reschedule_review', {
    p_word_ids: wordIds,
    p_dates: dates,
  })
  throwIfError(error, '批量调整复习日期失败')
}

/**
 * 批量更新拼写日期（RPC，单次网络往返）
 */
export async function batchRescheduleSpell(wordIds: number[], dates: string[]): Promise<void> {
  const { error } = await supabase.rpc('batch_reschedule_spell', {
    p_word_ids: wordIds,
    p_dates: dates,
  })
  throwIfError(error, '批量调整拼写日期失败')
}
