/**
 * 词汇学习助手相关的API接口
 * 通过 Flask /api/ai/chat 调用上游 LLM
 *
 * Prompt 维护在 shared/prompts/vocabulary-assistance.ts
 */

import type { SourceLang } from '@/shared/types'
import { callAI, type ChatMessage } from '@/shared/services/ai'
import { VOCABULARY_ASSISTANCE_PROMPTS } from '@/shared/prompts/vocabulary-assistance'
import { AiCacheApi } from './ai-cache'
import { fillTemplate } from '@/shared/utils/text'

// 词汇助手消息参数接口
export interface VocabularyAssistanceMessagePayload {
  message: string
  word?: string
  definition?: string
  lang?: SourceLang
  /** 同一单词此前的对话，供追问时理解上文 */
  history?: ChatMessage[]
}

// 词汇助手响应接口
export interface VocabularyAssistanceResponse {
  response: string
}

/**
 * 词汇学习助手API类
 */
export class VocabularyAssistanceApi {
  /**
   * 发送消息到词汇助手
   * @param payload 消息数据
   * @returns AI响应
   */
  static async sendMessage(payload: VocabularyAssistanceMessagePayload): Promise<VocabularyAssistanceResponse> {
    const promptType = payload.word ? AiCacheApi.detectPromptType(payload.message) : null
    if (promptType && payload.word) {
      const cached = await AiCacheApi.getCached(payload.word, promptType)
      if (cached) return { response: cached }
    }

    const promptTemplate = VOCABULARY_ASSISTANCE_PROMPTS[payload.lang ?? 'en']
    const systemPrompt = fillTemplate(promptTemplate, {
      word: payload.word || '暂无',
      definition: payload.definition || '暂无'
    })

    // 快捷按钮的回答要写入共享缓存，不能掺入当前用户的对话上文
    const history = promptType ? [] : payload.history
    const response = await callAI(systemPrompt, payload.message, history, {
      caller: 'vocab_assist',
      temperature: 0.6,
    })

    // Fire-and-forget 写入缓存
    if (promptType && payload.word) {
      AiCacheApi.saveToCache(payload.word, promptType, response)
    }

    return { response }
  }
}
