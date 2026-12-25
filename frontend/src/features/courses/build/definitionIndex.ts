/**
 * 从课时 JSON 提取「单词 / 词组 → 释义」索引（构建期执行，不进前端产物）
 *
 * 由 vite.config.ts 加载，那里解析不了 @ 别名，本目录只能用相对路径 import。
 */

import type { SourceLang } from '../../../shared/types'
import { normalizeWordText } from '../../../shared/config/sourceLanguage'

const SPAN_RE = /<span\s+class="(?:uk-word|term)"[^>]*data-def="([^"]*)"[^>]*>([^<]+)<\/span>/g

function decodeHtml(s: string): string {
  return s
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function harvest(node: unknown, sink: (word: string, def: string) => void) {
  if (typeof node === 'string') {
    for (const [, def, word] of node.matchAll(SPAN_RE)) sink(decodeHtml(word), decodeHtml(def))
    return
  }
  if (Array.isArray(node)) {
    for (const x of node) harvest(x, sink)
    return
  }
  if (node && typeof node === 'object') {
    const { word, def } = node as { word?: unknown; def?: unknown }
    // vocab-preload 的 words[] 是结构化的 { word, def }，不是 html
    if (typeof word === 'string' && typeof def === 'string') sink(word, def)
    for (const v of Object.values(node)) harvest(v, sink)
  }
}

/** 同一个词在多处标注时，以排在前面的课时为准 */
export function buildDefinitionIndex(lessons: unknown[], lang: SourceLang): Record<string, string> {
  const index = new Map<string, string>()
  harvest(lessons, (word, def) => {
    const key = normalizeWordText(word, lang)
    if (key && def && !index.has(key)) index.set(key, def)
  })
  return Object.fromEntries(index)
}
