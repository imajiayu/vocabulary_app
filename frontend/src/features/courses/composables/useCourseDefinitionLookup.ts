/**
 * 跨课程释义索引
 *
 * 课程 JSON 里 `<span class="uk-word|term" data-def="...">...</span>` 是单词点击气泡释义的唯一来源；
 * 但选中任意文本"添加"时拿不到 DOM 上的 data-def，且非 d1 课时存在大量漏标。
 * 本模块查询由 build/definitionsPlugin.ts 汇总全部课时生成的索引文件，
 * 供 `addSelection` 和 `handleWordClick` 在缺失释义时兜底。
 */

import type { SourceLang } from '@/shared/types'
import { normalizeWordText } from '@/shared/config/sourceLanguage'
import { logger } from '@/shared/utils/logger'

type DefinitionIndex = Map<string, string>

const INDEX_URLS: Partial<Record<SourceLang, string>> = {
  uk: '/uk/definitions.json',
}

const indexes: Partial<Record<SourceLang, Promise<DefinitionIndex>>> = {}

async function fetchIndex(url: string): Promise<DefinitionIndex> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return new Map(Object.entries(await res.json() as Record<string, string>))
}

function loadIndex(lang: SourceLang): Promise<DefinitionIndex> {
  const url = INDEX_URLS[lang]
  if (!url) return Promise.resolve(new Map())
  return indexes[lang] ??= fetchIndex(url).catch(error => {
    // 失败不缓存，下次查询重新请求；释义只是兜底，查不到不应阻断调用方
    delete indexes[lang]
    logger.warn('课程释义索引加载失败', error)
    return new Map()
  })
}

/** 查询单词或词组在课程里的释义（归一化后精确匹配） */
export async function lookupCourseDefinition(
  text: string,
  lang: SourceLang
): Promise<string | undefined> {
  return (await loadIndex(lang)).get(normalizeWordText(text, lang))
}

/** 后台预热索引：进入课时页时调用，等用户点词时已就绪 */
export function prefetchCourseDefinitions(lang: SourceLang): void {
  void loadIndex(lang)
}
