/**
 * 单词相关的API接口
 */

import { supabase } from '@/shared/config/supabase'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import { applyBoldToDefinition } from '@/shared/utils/definition'
import { findOptimalDay } from '@/shared/core/loadBalancer'
import { addDays, getUtcToday } from '@/shared/utils/date'
import type { Word, DefinitionObject, ReviewBreakdown, SpellingBreakdown, RelatedWord, SourceLang } from '@/shared/types'
import { normalizeWordText } from '@/shared/config/sourceLanguage'
import { resolveRawDefinition, fetchDefinitionByText } from './words-definition'
import * as scheduling from './words-scheduling'
import type { WordScheduleData } from './words-scheduling'
import { paginateSupabase, queryInChunks } from './pagination'
import { throwIfError } from './errors'

// 释义编排（resolveRawDefinition / sanitize / 表单取义）见 ./words-definition
// 复习/拼写队列、负荷、持久化、改期见 ./words-scheduling
export type { WordScheduleData }

// 单词更新参数接口
export interface UpdateWordPayload {
  word?: string
  definition?: DefinitionObject
  ease_factor?: number
  stop_review?: boolean | number  // 支持 boolean 和 number (0/1)
  stop_spell?: number             // 0 或 1，独立控制拼写队列
  repetition?: number
  interval?: number
  next_review?: string
  lapse?: number
  spell_strength?: number
  spell_next_review?: string
  last_review?: string
  last_spell?: string
  remember_count?: number
  forget_count?: number
}

// 复习模式通知（param_type 判别联合）
export interface ReviewModeNotification {
  word: string
  param_type: 'ease_factor'
  param_change: number
  new_param_value: number
  next_review_date: string
  breakdown: ReviewBreakdown
  mastered?: boolean
}

// 拼写模式通知
export interface SpellingModeNotification {
  word: string
  param_type: 'spell_strength'
  param_change: number
  new_param_value: number
  next_review_date: string
  breakdown: SpellingBreakdown
  mastered?: boolean
}

// 判别联合：根据 param_type 区分两种通知结构
export type ReviewNotificationData = ReviewModeNotification | SpellingModeNotification

// 批量导入结果接口
export interface BatchImportResult {
  success_count: number
  failed_count: number
  failed_words: string[]
  failed_details: string[]
  total: number
  inserted_words: Word[]
}

// 导入负荷均衡参数
export interface ImportLoadBalanceParams {
  dailyLimit: number
  loadsWithToday: number[]  // [todayDueCount, ...futureLoads]
}

/**
 * 单词API类
 */
export class WordsApi {
  /**
   * 更新单词信息（Supabase 直连）
   * @param lang 可选，若传入且 payload 含 word 字段则做语言特定规范化（如乌克兰语 ' → ʼ）
   */
  static async updateWordDirect(wordId: number, data: UpdateWordPayload, lang?: SourceLang): Promise<Word> {
    const userId = getCurrentUserId()
    const payload: Record<string, unknown> = { ...data }

    // word 字段规范化（lang 提供时；与 createWordDirect / batchImportWordsDirect 行为一致）
    if (typeof payload.word === 'string' && lang) {
      payload.word = normalizeWordText(payload.word, lang)
    }
    // definition 需要 JSON.stringify
    if (payload.definition && typeof payload.definition === 'object') {
      payload.definition = JSON.stringify(payload.definition)
    }
    // stop_review: boolean → number
    if (typeof payload.stop_review === 'boolean') {
      payload.stop_review = payload.stop_review ? 1 : 0
    }

    const { data: row, error } = await supabase
      .from('words')
      .update(payload)
      .eq('id', wordId)
      .eq('user_id', userId)
      .select()
      .single()

    throwIfError(error, '更新单词失败')
    return this.transformWord(row)
  }

  /**
   * 删除单词及其关联数据（DB Function 事务化级联删除）
   */
  static async deleteWordDirect(wordId: number): Promise<void> {
    const { error } = await supabase.rpc('delete_words_cascade', {
      p_word_ids: [wordId]
    })
    throwIfError(error, '删除单词失败')
  }

  /**
   * 批量删除单词及其关联数据（DB Function 事务化级联删除）
   */
  static async batchDeleteDirect(wordIds: number[]): Promise<void> {
    if (wordIds.length === 0) return
    const { error } = await supabase.rpc('delete_words_cascade', {
      p_word_ids: wordIds
    })
    throwIfError(error, '批量删除失败')
  }

  /**
   * 批量更新单词（Supabase 直连）
   */
  static async batchUpdateDirect(wordIds: number[], updateData: Partial<UpdateWordPayload>, lang?: SourceLang): Promise<Word[]> {
    if (wordIds.length === 0) return []
    const userId = getCurrentUserId()
    const payload: Record<string, unknown> = { ...updateData }

    if (typeof payload.word === 'string' && lang) {
      payload.word = normalizeWordText(payload.word, lang)
    }
    if (payload.definition && typeof payload.definition === 'object') {
      payload.definition = JSON.stringify(payload.definition)
    }
    if (typeof payload.stop_review === 'boolean') {
      payload.stop_review = payload.stop_review ? 1 : 0
    }

    const rows = await queryInChunks(wordIds, async chunk => {
      const { data, error } = await supabase
        .from('words')
        .update(payload)
        .eq('user_id', userId)
        .in('id', chunk)
        .select()

      throwIfError(error, '批量更新失败')
      return data || []
    })
    return rows.map(row => this.transformWord(row))
  }

  /**
   * 获取单词释义（Edge Function + Supabase 直连）
   * 1. 查询单词文本 2. Edge Function 爬取释义 3. 加粗例句 4. 写入 DB 5. 返回完整 Word
   */
  static async fetchDefinition(wordId: number, lang?: SourceLang): Promise<Word> {
    const userId = getCurrentUserId()

    // 1. 查询单词文本和来源
    const wordPromise = supabase
      .from('words')
      .select('word, source, definition')
      .eq('id', wordId)
      .eq('user_id', userId)
      .single()

    // 若未传 lang，并行查 user_config 获取 source → lang 映射
    const configPromise = !lang
      ? supabase.from('user_config').select('config').eq('user_id', userId).single()
      : null

    const [wordResult, configResult] = await Promise.all([wordPromise, configPromise])

    if (wordResult.error || !wordResult.data) throw new Error('单词不存在')

    const wordText = wordResult.data.word as string

    let resolvedLang: SourceLang = lang || 'en'
    if (!lang && configResult?.data) {
      const source = wordResult.data.source as string
      const config = configResult.data.config as Record<string, unknown> | null
      const customSources = (config?.sources as Record<string, unknown> | undefined)?.customSources as Record<string, SourceLang> | undefined
      resolvedLang = customSources?.[source] || 'en'
    }

    // 2. 调用 Edge Function 爬取释义，查不到/返回占位时回退到 AI
    const { data, error: fnError } = await supabase.functions.invoke('fetch-definition', {
      body: { word: wordText, lang: resolvedLang },
    })
    const rawDefinition = await resolveRawDefinition(wordText, resolvedLang, data, fnError)

    // 3. 加粗例句
    const definition = applyBoldToDefinition(rawDefinition, wordText)

    // 4. 抓取要几秒，期间用户可能已手动改过释义或单词本身：以用户保存的为准，不覆盖
    const latest = await supabase
      .from('words')
      .select('*')
      .eq('id', wordId)
      .eq('user_id', userId)
      .single()
    throwIfError(latest.error, '更新释义失败')
    if (latest.data.word !== wordText || latest.data.definition !== wordResult.data.definition) {
      const word = this.transformWord(latest.data)
      word.related_words = await this.getRelatedWordsDirect(wordId)
      return word
    }

    // 5. 写入 DB 并返回更新后的行
    const definitionStr = JSON.stringify(definition)
    const [updateResult, relatedWords] = await Promise.all([
      supabase
        .from('words')
        .update({ definition: definitionStr })
        .eq('id', wordId)
        .eq('user_id', userId)
        .select()
        .single(),
      this.getRelatedWordsDirect(wordId)
    ])

    throwIfError(updateResult.error, '更新释义失败')

    const word = this.transformWord(updateResult.data)
    word.related_words = relatedWords
    return word
  }

  /**
   * 仅根据单词文本 + 语言获取释义（不依赖 wordId / 不写 DB / 不查 user_config）
   * 创建态用：先拉释义预填表单，由 saveCreate 真正写库
   *
   * 与 fetchDefinition 共用 Edge Function + AI fallback，但只在这个新路径上做
   * 表单友好的后处理（合并孤立词性条目、清洗例句空白）— 老路径行为保持不变
   */
  static fetchDefinitionByTextDirect(
    wordText: string,
    lang: SourceLang,
    exampleDomain?: string
  ): Promise<DefinitionObject> {
    return fetchDefinitionByText(wordText, lang, exampleDomain)
  }

  /**
   * 按 (user, source, word) 查询单条单词记录，未命中返回 null
   * 唯一约束 unique_word_per_user (word, user_id) 保证最多 1 条
   */
  static async getWordByTextAndSourceDirect(
    wordText: string,
    source: string,
    lang?: SourceLang
  ): Promise<Word | null> {
    const userId = getCurrentUserId()
    const normalized = lang
      ? normalizeWordText(wordText, lang)
      : wordText.normalize('NFC').trim().toLowerCase()
    if (!normalized) return null

    const { data, error } = await supabase
      .from('words')
      .select('*')
      .eq('user_id', userId)
      .eq('source', source)
      .eq('word', normalized)
      .maybeSingle()

    throwIfError(error, '查询单词失败')
    if (!data) return null

    const word = this.transformWord(data)
    word.related_words = await this.getRelatedWordsDirect(word.id).catch(() => [])
    return word
  }

  /**
   * 检查同一 user_id 下是否已存在相同单词（排除指定 ID）
   * 唯一约束不限定 source，同一用户的单词全局唯一
   */
  static async checkWordExistsDirect(word: string, excludeId: number, lang?: SourceLang): Promise<boolean> {
    const userId = getCurrentUserId()
    const normalized = lang ? normalizeWordText(word, lang) : word.normalize('NFC').trim().toLowerCase()
    const { count, error } = await supabase
      .from('words')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('word', normalized)
      .neq('id', excludeId)

    throwIfError(error, '检查单词重复失败')
    return (count ?? 0) > 0
  }

  // ============================================================================
  // Supabase 直连查询方法
  // ============================================================================

  /**
   * 获取错题集单词（lapse > 0），包含关联词
   */
  static async getLapseWordsDirect(source: string, limit?: number): Promise<Word[]> {
    const userId = getCurrentUserId()
    let query = supabase
      .from('words')
      .select('*')
      .eq('user_id', userId)
      .eq('stop_review', 0)
      .gt('lapse', 0)
      .eq('source', source)
      .order('word', { ascending: true })

    if (limit) {
      query = query.limit(limit)
    }

    const { data, error } = await query
    throwIfError(error, '获取错题集失败')

    const words = (data || []).map(row => this.transformWord(row))

    // 并行获取关联词
    if (words.length > 0) {
      const wordIds = words.map(w => w.id)
      const relatedWordsMap = await this.getRelatedWordsByIds(wordIds)
      for (const word of words) {
        word.related_words = relatedWordsMap.get(word.id) || []
      }
    }

    return words
  }

  /**
   * 直接通过 Supabase 清除单词的 lapse 标记（fire-and-forget）
   */
  static async clearLapseDirect(wordId: number): Promise<void> {
    const userId = getCurrentUserId()
    const { error } = await supabase
      .from('words')
      .update({ lapse: 0 })
      .eq('id', wordId)
      .eq('user_id', userId)

    throwIfError(error, '清除 lapse 失败')
  }

  /**
   * 直接从 Supabase 按 ID 列表批量获取单词
   * 用于恢复进度时加载快照中的单词
   * 并行查询单词数据和关联词数据
   */
  static async getWordsByIdsDirect(wordIds: number[]): Promise<Word[]> {
    if (wordIds.length === 0) return []
    const userId = getCurrentUserId()

    // 并行查询：单词数据 + 关联词数据
    const [wordsResult, relatedWordsMap] = await Promise.all([
      supabase
        .from('words')
        .select('*')
        .eq('user_id', userId)
        .in('id', wordIds),
      this.getRelatedWordsByIds(wordIds)
    ])

    throwIfError(wordsResult.error, '批量获取单词失败')

    // 按原始 wordIds 顺序排列结果，并填充 related_words
    const wordMap = new Map((wordsResult.data || []).map(row => [row.id as number, row]))
    return wordIds
      .filter(id => wordMap.has(id))
      .map(id => {
        const word = this.transformWord(wordMap.get(id)!)
        word.related_words = relatedWordsMap.get(id) || []
        return word
      })
  }

  /**
   * 获取单个单词的关联词
   */
  static async getRelatedWordsDirect(wordId: number): Promise<RelatedWord[]> {
    const result = await this.getRelatedWordsByIds([wordId])
    return result.get(wordId) || []
  }

  /**
   * 批量获取多个单词的关联词
   * 返回 Map<word_id, RelatedWord[]>
   */
  private static async getRelatedWordsByIds(wordIds: number[]): Promise<Map<number, RelatedWord[]>> {
    if (wordIds.length === 0) return new Map()
    const userId = getCurrentUserId()

    // 查询 words_relations，JOIN words 表获取关联词的文本
    const allRelationRows = await queryInChunks(wordIds, chunk =>
      paginateSupabase<Record<string, unknown>>((from, to) =>
        supabase
          .from('words_relations')
          .select(`
            word_id,
            related_word_id,
            relation_type,
            confidence,
            related_word:words!words_relations_related_word_id_fkey(id, word)
          `)
          .eq('user_id', userId)
          .in('word_id', chunk)
          .order('id')
          .range(from, to)
      )
    )

    // 按 word_id 分组
    const result = new Map<number, RelatedWord[]>()
    for (const row of allRelationRows) {
      const wordId = row.word_id as number
      // Supabase FK 查询返回对象（一对一关系），但 TS 类型推断为数组
      const relatedWord = row.related_word as unknown as { id: number; word: string } | null
      if (!relatedWord || !relatedWord.id) continue

      if (!result.has(wordId)) {
        result.set(wordId, [])
      }
      result.get(wordId)!.push({
        id: relatedWord.id,
        word: relatedWord.word,
        relation_type: row.relation_type as string,
        confidence: Number(row.confidence) || 1.0
      })
    }

    return result
  }

  /**
   * 获取单词详情（包含关联词）
   */
  static async getWordDirect(wordId: number): Promise<Word | null> {
    const userId = getCurrentUserId()

    // 并行查询：单词数据 + 关联词数据
    const [wordResult, relatedWords] = await Promise.all([
      supabase
        .from('words')
        .select('*')
        .eq('id', wordId)
        .eq('user_id', userId)
        .single(),
      this.getRelatedWordsDirect(wordId)
    ])

    if (wordResult.error) {
      if (wordResult.error.code === 'PGRST116') return null // Not found
      throwIfError(wordResult.error, '获取单词详情失败')
    }

    const word = this.transformWord(wordResult.data)
    word.related_words = relatedWords
    return word
  }

  /**
   * 拉取本地缓存指纹：(count, max(updated_at))
   * 客户端比对本地指纹决定是命中、增量同步还是全量重拉
   */
  static async getWordsFingerprintDirect(): Promise<{ count: number; maxUpdatedAt: string | null }> {
    const { data, error } = await supabase.rpc('get_words_fingerprint')
    throwIfError(error, '获取单词指纹失败')
    const row = (data as Array<{ word_count: number; max_updated_at: string | null }> | null)?.[0]
    return {
      count: Number(row?.word_count) || 0,
      maxUpdatedAt: row?.max_updated_at ?? null,
    }
  }

  /**
   * 增量拉取：updated_at > sinceIso 的所有单词，用于客户端缓存的差量同步
   * 不带关联词：管理页列表不展示，详情弹窗打开时自己按需加载
   */
  static async getWordsSinceDirect(sinceIso: string): Promise<Word[]> {
    const userId = getCurrentUserId()

    // 按 (updated_at, id) 排序：updated_at 单独不稳定，多行同 microsecond（批量导入 / RPC / 触发器并发）
    // 时 offset 分页会漏行或重复行；id 作 tiebreaker 使分页边界稳定
    const allRows = await paginateSupabase<Record<string, unknown>>((from, to) =>
      supabase
        .from('words')
        .select('*')
        .eq('user_id', userId)
        .gt('updated_at', sinceIso)
        .order('updated_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    )

    return allRows.map(row => this.transformWord(row))
  }

  /**
   * 分页获取单词列表
   * 总数只在首页查询，其余页返回 null：count 'exact' 会让每个请求都重数一遍全表
   */
  static async getWordsPaginatedDirect(
    limit: number,
    offset: number
  ): Promise<{ words: Word[]; total: number | null }> {
    const userId = getCurrentUserId()
    const { data, error, count } = await supabase
      .from('words')
      .select('*', offset === 0 ? { count: 'exact' } : {})
      .eq('user_id', userId)
      .order('word')
      .range(offset, offset + limit - 1)

    throwIfError(error, '分页获取单词失败')

    return {
      words: (data || []).map(row => this.transformWord(row)),
      total: count
    }
  }

  /**
   * 创建新单词
   * @param lbParams 可选负荷均衡参数，传入时会将 next_review 分散到未来
   * @param options.definition 可选预填释义（课程模块用；主站默认 '{}' 后续爬取）
   */
  static async createWordDirect(
    wordText: string,
    source: string,
    lbParams?: ImportLoadBalanceParams,
    lang?: SourceLang,
    options?: { definition?: DefinitionObject }
  ): Promise<Word> {
    const userId = getCurrentUserId()
    const word = lang ? normalizeWordText(wordText, lang) : wordText.normalize('NFC').trim().toLowerCase()
    const today = getUtcToday()

    let nextReview = today
    if (lbParams) {
      const { chosenDay } = findOptimalDay({
        baseInterval: 1,
        dailyLimit: lbParams.dailyLimit,
        currentLoads: lbParams.loadsWithToday
      })
      nextReview = addDays(today, chosenDay - 1)
      // 内存递增负荷，确保后续调用看到更新后的值
      lbParams.loadsWithToday[chosenDay - 1]++
    }

    const definitionStr = options?.definition
      ? JSON.stringify(options.definition)
      : '{}'

    const { data, error } = await supabase
      .from('words')
      .insert({
        user_id: userId,
        word,
        definition: definitionStr,
        source,
        date_added: today,
        next_review: nextReview,
        stop_review: 0
      })
      .select()
      .single()

    if (error) {
      if (error.code === '23505') {
        throw new Error(`单词 '${word}' 已存在`)
      }
      throwIfError(error, '创建单词失败')
    }

    return this.transformWord(data)
  }

  /**
   * 查出已在库里的词。唯一约束不限定 source，所以跨来源查
   */
  private static async findExistingWords(words: string[]): Promise<Set<string>> {
    const userId = getCurrentUserId()
    // 西里尔字母在 URL 里每个占 6 个字符，分组要比纯数字 id 更小
    const rows = await queryInChunks(words, async chunk => {
      // .in() 不转义引号，导入文件里一行带引号的文本就会让整个查询语法出错，所以自己加引号和转义
      const list = chunk.map(w => `"${w.replace(/["\\]/g, '\\$&')}"`).join(',')
      const { data, error } = await supabase
        .from('words')
        .select('word')
        .eq('user_id', userId)
        .filter('word', 'in', `(${list})`)

      throwIfError(error, '查询已有单词失败')
      return data || []
    }, 100)
    return new Set(rows.map(row => row.word as string))
  }

  /**
   * 批量导入单词（单次 upsert）
   * @param lbParams 可选负荷均衡参数，传入时会将 next_review 分散到未来
   */
  static async batchImportWordsDirect(words: string[], source: string, lbParams?: ImportLoadBalanceParams, lang?: SourceLang): Promise<BatchImportResult> {
    const userId = getCurrentUserId()
    const today = getUtcToday()

    // 标准化 + 去重（含语言特定字符规范化，如乌克兰语 ' → ʼ）
    const normalize = lang
      ? (w: string) => normalizeWordText(w, lang)
      : (w: string) => w.normalize('NFC').trim().toLowerCase()
    const uniqueWords = [...new Set(
      words.map(normalize).filter(w => w.length > 0)
    )]

    // 已在库里的词不参与排期，否则它们会占掉每日名额，把新词挤到几周之后
    const existing = await this.findExistingWords(uniqueWords)
    const newWords = uniqueWords.filter(w => !existing.has(w))

    // 扩展负荷数组一次性完成：基于循环前的原始长度，确保有足够天数容纳全部新词。
    // 不能放进下面的 map：那样 neededLen 会基于每轮已增长的 length 计算，导致数组无界膨胀
    // （每个词追加 ceil(N/limit) 个 0，1000 词时膨胀约 2 万元素）。
    if (lbParams) {
      const neededLen = Math.ceil(newWords.length / lbParams.dailyLimit) + lbParams.loadsWithToday.length
      while (lbParams.loadsWithToday.length < neededLen) {
        lbParams.loadsWithToday.push(0)
      }
    }

    const rows = newWords.map(word => {
      let nextReview = today
      if (lbParams) {
        const { chosenDay } = findOptimalDay({
          baseInterval: 1,
          dailyLimit: lbParams.dailyLimit,
          currentLoads: lbParams.loadsWithToday
        })
        nextReview = addDays(today, chosenDay - 1)
        // 内存递增负荷，确保下一个单词看到更新后的值
        lbParams.loadsWithToday[chosenDay - 1]++
      }
      return {
        user_id: userId,
        word,
        definition: '{}',
        source,
        date_added: today,
        next_review: nextReview,
        stop_review: 0
      }
    })

    let insertedWords: Word[] = []
    if (rows.length > 0) {
      // 冲突目标必须与唯一约束 unique_word_per_user (word, user_id) 的列完全一致，否则 Postgres 报 42P10；
      // ignoreDuplicates 兜住查重之后、插入之前别处刚加进来的词
      const { data, error } = await supabase
        .from('words')
        .upsert(rows, { onConflict: 'word,user_id', ignoreDuplicates: true })
        .select()

      throwIfError(error, '批量导入失败')
      insertedWords = (data || []).map(row => this.transformWord(row))
    }
    const insertedSet = new Set(insertedWords.map(w => w.word))
    const failedWords = uniqueWords.filter(w => !insertedSet.has(w))

    // 构建对齐的失败详情消息
    const failedDetails: string[] = []
    if (failedWords.length > 0) {
      const maxLen = Math.max(...failedWords.map(w => w.length))
      for (const w of failedWords) {
        const spaces = ' '.repeat(maxLen - w.length)
        failedDetails.push(`单词 '${w}'${spaces} 已存在`)
      }
    }

    return {
      success_count: insertedWords.length,
      failed_count: failedWords.length,
      failed_words: failedWords,
      failed_details: failedDetails,
      total: uniqueWords.length,
      inserted_words: insertedWords
    }
  }

  // ============================================================================
  // 复习/拼写流程方法
  // ============================================================================

  /**
   * 以下复习/拼写队列、负荷、持久化、改期方法实现已迁至 ./words-scheduling，
   * 此处保留 WordsApi.* 门面（对外签名不变），仅一行委托。
   */
  static getMasteredReviewWordIdsDirect(source: string): Promise<number[]> {
    return scheduling.getMasteredReviewWordIds(source)
  }

  static getSkilledSpellingWordIdsDirect(source: string): Promise<number[]> {
    return scheduling.getSkilledSpellingWordIds(source)
  }

  static getReviewWordIdsDirect(
    source: string,
    limit?: number,
    lowEfExtraCount = 0
  ): Promise<number[]> {
    return scheduling.getReviewWordIds(source, limit, lowEfExtraCount)
  }

  static getSpellingWordIdsDirect(
    source: string,
    limit?: number,
    shuffle = false
  ): Promise<number[]> {
    return scheduling.getSpellingWordIds(source, limit, shuffle)
  }

  static getTodayDueCountDirect(source: string): Promise<number> {
    return scheduling.getTodayDueCount(source)
  }

  static getDailyReviewLoadsDirect(source: string, daysAhead = 45): Promise<number[]> {
    return scheduling.getDailyReviewLoads(source, daysAhead)
  }

  static getDailySpellLoadsDirect(source: string, daysAhead = 45): Promise<number[]> {
    return scheduling.getDailySpellLoads(source, daysAhead)
  }

  static persistReviewResultDirect(
    wordId: number,
    persistData: Parameters<typeof scheduling.persistReviewResult>[1]
  ): Promise<void> {
    return scheduling.persistReviewResult(wordId, persistData)
  }

  static insertReviewHistory(
    record: Parameters<typeof scheduling.insertReviewHistory>[0]
  ): Promise<void> {
    return scheduling.insertReviewHistory(record)
  }

  static persistSpellingResultDirect(
    wordId: number,
    persistData: Parameters<typeof scheduling.persistSpellingResult>[1]
  ): Promise<void> {
    return scheduling.persistSpellingResult(wordId, persistData)
  }

  static getScheduleDataDirect(source: string): Promise<WordScheduleData[]> {
    return scheduling.getScheduleData(source)
  }

  static batchRescheduleReview(wordIds: number[], dates: string[]): Promise<void> {
    return scheduling.batchRescheduleReview(wordIds, dates)
  }

  static batchRescheduleSpell(wordIds: number[], dates: string[]): Promise<void> {
    return scheduling.batchRescheduleSpell(wordIds, dates)
  }

  /**
   * 转换 Supabase 返回的原始数据为 Word 类型
   * 处理 definition JSON 解析和类型转换
   */
  private static transformWord(row: Record<string, unknown>): Word {
    // Supabase 可能返回 definition 为字符串或对象
    let definition = row.definition
    if (typeof definition === 'string') {
      try {
        definition = JSON.parse(definition)
      } catch {
        definition = {}
      }
    }

    return {
      id: row.id as number,
      word: row.word as string,
      definition: definition as DefinitionObject,
      ease_factor: Number(row.ease_factor) || 2.5,
      stop_review: Number(row.stop_review) || 0,
      stop_spell: Number(row.stop_spell) || 0,
      date_added: row.date_added as string,
      repetition: Number(row.repetition) || 0,
      interval: Number(row.interval) || 0,
      next_review: row.next_review as string,
      lapse: Number(row.lapse) || 0,
      spell_strength: row.spell_strength !== null ? Number(row.spell_strength) : null,
      spell_next_review: row.spell_next_review as string | null,
      source: row.source as string,
      related_words: row.related_words as Word['related_words'],
      last_review: (row.last_review as string) || null,
      last_spell: (row.last_spell as string) || null,
      remember_count: Number(row.remember_count) || 0,
      forget_count: Number(row.forget_count) || 0,
      avg_elapsed_time: Number(row.avg_elapsed_time) || 0,
      updated_at: (row.updated_at as string) || ''
    }
  }
}