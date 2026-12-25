/**
 * 单词释义编排 — Edge Function 爬取 + AI 兜底 + 表单友好清洗
 *
 * 从 words.ts 抽出：与 services/definition-ai.ts 同属"释义业务逻辑"，
 * 集中到此避免与 CRUD 混杂。这里的函数均不依赖 wordId / 不写库 / 不查关系，
 * 故与 words.ts 无循环依赖（写库版 fetchDefinition 仍留在 WordsApi）。
 */

import { supabase } from '@/shared/config/supabase'
import { applyBoldToDefinition, isDefinitionEmpty } from '@/shared/utils/definition'
import { fetchDefinitionFromAI } from '@/shared/services/definition-ai'
import type { DefinitionObject, SourceLang } from '@/shared/types'

/**
 * 清洗抓取到的释义：合并孤立词性条目、清洗例句多余空白
 * 仅用于表单预填路径（fetchDefinitionByText），老的写库路径行为保持不变
 */
export function sanitizeFetchedDefinition(def: DefinitionObject): DefinitionObject {
  const out: DefinitionObject = { ...def }

  // definitions：合并孤立词性条目
  if (Array.isArray(def.definitions) && def.definitions.length > 0) {
    const cleaned = def.definitions
      .map(s => (s ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)

    const isPosOnly = (s: string) => /^[a-zA-Z]+[.．]?\s*$/.test(s)
    const posPrefixes: string[] = []
    const realDefs: string[] = []
    for (const s of cleaned) {
      if (isPosOnly(s)) posPrefixes.push(s.replace(/[.．]?\s*$/, '.'))
      else realDefs.push(s)
    }

    if (posPrefixes.length === 0) {
      out.definitions = cleaned
    } else if (realDefs.length === 0) {
      out.definitions = posPrefixes
    } else {
      const stripped = realDefs.map(s => s.replace(/^\d+[.．]\s*/, ''))
      out.definitions = [`${posPrefixes[0]} ${stripped.join('；')}`]
    }
  }

  // examples：清洗多余空白
  if (Array.isArray(def.examples)) {
    out.examples = def.examples.map(ex => ({
      en: (ex.en ?? '').replace(/\s+/g, ' ').trim(),
      zh: (ex.zh ?? '').replace(/\s+/g, ' ').trim(),
    }))
  }

  return out
}

/**
 * 解析最终释义：词典结果为空 / 指定例句领域时回退到 AI 生成
 */
export async function resolveRawDefinition(
  word: string,
  lang: SourceLang,
  data: { success?: boolean; definition?: DefinitionObject; error?: string } | null,
  fnError: { message?: string } | null,
  exampleDomain?: string
): Promise<DefinitionObject> {
  const fetched = !fnError && data?.success ? (data.definition as DefinitionObject) : null

  // 指定了例句领域（如法律课程）时，词典例句往往不对路（如合同词被配圣经例句），
  // 直接走 AI 生成领域例句；其余情况词典有实质释义就直接用
  if (!exampleDomain && fetched && !isDefinitionEmpty(fetched)) return fetched

  try {
    return await fetchDefinitionFromAI(word, lang, exampleDomain)
  } catch {
    // AI 也失败：词典若给了占位释义则退而用之，否则抛出原始错误
    if (fetched) return fetched
    throw new Error(data?.error || fnError?.message || '获取释义失败')
  }
}

/**
 * 仅根据单词文本 + 语言获取释义（不依赖 wordId / 不写 DB / 不查 user_config）
 * 创建态用：先拉释义预填表单，由 saveCreate 真正写库
 *
 * 与 fetchDefinition 共用 Edge Function + AI fallback，但只在这个新路径上做
 * 表单友好的后处理（合并孤立词性条目、清洗例句空白）— 老路径行为保持不变
 */
export async function fetchDefinitionByText(
  wordText: string,
  lang: SourceLang,
  exampleDomain?: string
): Promise<DefinitionObject> {
  const cleaned = wordText.trim()
  if (!cleaned) throw new Error('单词不能为空')

  const { data, error: fnError } = await supabase.functions.invoke('fetch-definition', {
    body: { word: cleaned, lang },
  })
  const rawDefinition = await resolveRawDefinition(cleaned, lang, data, fnError, exampleDomain)

  return applyBoldToDefinition(sanitizeFetchedDefinition(rawDefinition), cleaned)
}
