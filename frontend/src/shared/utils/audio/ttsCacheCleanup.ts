// TTS 缓存清理编排：判定 source 是否有 TTS 语言 + 按 source 分组批量删除。
// 删词 / 改词 / 批量删除多处共用，避免逐处复刻"读 customSources → 查 ttsLang → 分组 deleteTtsCache"。

import type { Word } from '@/shared/types'
import { getSourceLangConfig } from '@/shared/config/sourceLanguage'
import { deleteTtsCache } from './ttsCacheApi'

// 与 getSourceLangConfig 第二参保持一致，无需单独 import SourceLang
type CustomSources = Parameters<typeof getSourceLangConfig>[1]

/** source 是否配置了 TTS 语言（英语等无 TTS 缓存的 source 返回 false） */
function hasTts(source: string, customSources: CustomSources): boolean {
  return !!getSourceLangConfig(source, customSources).ttsLang
}

/** 清理单个单词文本的 TTS 缓存（source 缺失或无 ttsLang 则跳过）。fire-and-forget。 */
export function deleteTtsCacheForWord(
  word: string,
  source: string | null | undefined,
  customSources: CustomSources,
): void {
  if (!source || !hasTts(source, customSources)) return
  deleteTtsCache([word], source)
}

/** 按 source 分组批量清理多词的 TTS 缓存（无 ttsLang 的 source 跳过）。fire-and-forget。 */
export function deleteTtsCacheForWords(words: Word[], customSources: CustomSources): void {
  const bySource = new Map<string, string[]>()
  for (const w of words) {
    if (!w.source || !hasTts(w.source, customSources)) continue
    const arr = bySource.get(w.source) || []
    arr.push(w.word)
    bySource.set(w.source, arr)
  }
  for (const [source, list] of bySource) deleteTtsCache(list, source)
}
