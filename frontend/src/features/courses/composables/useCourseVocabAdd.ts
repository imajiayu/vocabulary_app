/**
 * 课程 Vocab 添加 composable
 *
 * 职责：单词批量添加 + 检查已存在 + 负荷均衡调用。
 * Source 状态已抽离到 useCourseSource（模块级单例），此处仅消费。
 */

import { api } from '@/shared/api'
import { getImportLoadBalanceParams } from '@/shared/services/importLoadBalance'
import { supabase } from '@/shared/config/supabase'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import { normalizeWordText } from '@/shared/config/sourceLanguage'
import type { CourseConfig } from '../types/course'
import { useCourseSource } from './useCourseSource'

export function useCourseVocabAdd(config: CourseConfig) {
  const {
    sourceList,
    selectedSource,
    hasSources,
    loadSources,
    setSelected: setSelectedSource
  } = useCourseSource(config)

  /**
   * 返回给定单词中已存在于当前 source 的那些（保持传入时的写法）。
   * 词库里存的是归一化后的写法（与 createWordDirect 一致），须用同一规则换算后再查。
   */
  async function fetchExistingWords(words: string[]): Promise<Set<string>> {
    if (!selectedSource.value || words.length === 0) return new Set()
    const userId = getCurrentUserId()
    const stored = (w: string) => normalizeWordText(w, config.lang)
    const { data } = await supabase
      .from('words')
      .select('word')
      .eq('user_id', userId)
      .eq('source', selectedSource.value)
      .in('word', words.map(stored))
    const found = new Set((data || []).map(r => r.word as string))
    return new Set(words.filter(w => found.has(stored(w))))
  }

  /**
   * 添加一组单词（逐个走负荷均衡），返回成功/失败的词
   */
  async function addWords(items: Array<{ word: string; def?: string }>): Promise<{
    added: string[]
    existed: string[]
    failed: string[]
  }> {
    const added: string[] = []
    const existed: string[] = []
    const failed: string[] = []

    if (!selectedSource.value || items.length === 0) {
      return { added, existed, failed }
    }

    const lbParams = await getImportLoadBalanceParams(selectedSource.value)

    for (const item of items) {
      try {
        const options = config.sendDefinition && item.def
          ? { definition: { definitions: [item.def] } }
          : undefined
        await api.words.createWordDirect(
          item.word,
          selectedSource.value,
          lbParams,
          config.lang,
          options
        )
        added.push(item.word)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (msg.includes('已存在')) existed.push(item.word)
        else failed.push(item.word)
      }
    }

    return { added, existed, failed }
  }

  return {
    sourceList,
    selectedSource,
    hasSources,
    loadSources,
    setSelectedSource,
    fetchExistingWords,
    addWords
  }
}
