/**
 * AI Prompt Cache — 共享缓存层
 * 缓存固定 AI 提示按钮的响应，所有用户共享
 */

import { supabase } from '@/shared/config/supabase'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import { logger } from '@/shared/utils/logger'

const log = logger.create('AiCacheApi')

export type PromptType = 'collocation' | 'sentence' | 'memory' | 'synonym_antonym'

// 快捷按钮的固定提问（文本须与 AiChatDrawer 的 suggestions 一致）
const BUTTON_PROMPTS = new Map<string, PromptType>([
  ['这个词有哪些常用搭配？', 'collocation'],
  ['如何用这个词造句？', 'sentence'],
  ['有什么好的记忆方法？', 'memory'],
  ['它的同义词和反义词是什么？', 'synonym_antonym'],
])

export class AiCacheApi {
  /**
   * 检测消息对应的 prompt type，非快捷按钮的提问返回 null。
   *
   * 只认按钮原文：缓存按 (word, prompt_type) 全用户共享且先写者永久占位，
   * 自由提问的回答一旦写入，就会永远冒充该按钮的标准答案。
   */
  static detectPromptType(message: string): PromptType | null {
    return BUTTON_PROMPTS.get(message) ?? null
  }

  /**
   * 标准化 word（trim + lowercase）
   */
  private static normalizeWord(word: string): string {
    return word.trim().toLowerCase()
  }

  /**
   * 查询缓存
   * 命中 → 返回 response 文本；未命中或错误 → null
   */
  static async getCached(word: string, promptType: PromptType): Promise<string | null> {
    const normalized = this.normalizeWord(word)

    const { data, error } = await supabase
      .from('ai_prompt_cache')
      .select('response')
      .eq('word', normalized)
      .eq('prompt_type', promptType)
      .maybeSingle()

    if (error) {
      log.error('缓存查询失败:', error)
      return null
    }

    return data?.response ?? null
  }

  /**
   * 写入缓存（fire-and-forget 场景，错误仅 log）
   * ignoreDuplicates 处理竞态：第一个写入赢
   */
  static async saveToCache(word: string, promptType: PromptType, response: string): Promise<void> {
    const normalized = this.normalizeWord(word)

    const { error } = await supabase
      .from('ai_prompt_cache')
      .upsert(
        { word: normalized, prompt_type: promptType, response, created_by: getCurrentUserId() },
        { onConflict: 'word,prompt_type', ignoreDuplicates: true }
      )

    if (error) {
      log.error('缓存写入失败:', error)
    }
  }
}
