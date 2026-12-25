/**
 * 文本处理工具函数
 */

/**
 * 统计英文单词数
 */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(w => w.length > 0).length
}

/**
 * HTML 转义。任何要经 v-html 渲染的用户数据，必须先过这里。
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 正则元字符转义。用户在搜索框里可能输入 . * + ? ( ) [ ] 等。
 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 搜索归一化：NFC + 去首尾空白 + 转小写
 */
export function normalizeForSearch(text: string): string {
  return text.normalize('NFC').trim().toLowerCase()
}

/**
 * 把 text 中所有命中 keyword 的片段包成 <mark>，返回 HTML 字符串（仅供 v-html 使用）。
 *
 * 安全性：在「原始文本」上定位命中区间，再逐段 escapeHtml 后拼接，
 * 每一段输出（含 <mark> 内文）都经过转义，用户输入的 <script> 不可能被执行。
 * 不要改成「先整体转义再 replace」—— 那样关键词 "amp" 会命中实体 &amp; 的内部，
 * 把实体撕开成非法 HTML。
 */
export function highlightKeyword(text: string, keyword: string, markClass = 'kw-hit'): string {
  const source = text.normalize('NFC')
  const kw = keyword.normalize('NFC').trim()
  if (!kw) return escapeHtml(source)

  const re = new RegExp(escapeRegExp(kw), 'gi')
  let out = ''
  let last = 0
  for (const match of source.matchAll(re)) {
    const start = match.index ?? 0
    out += escapeHtml(source.slice(last, start))
    out += `<mark class="${markClass}">${escapeHtml(match[0])}</mark>`
    last = start + match[0].length
  }
  out += escapeHtml(source.slice(last))
  return out
}

/**
 * 填充 `{name}` 占位符。一次扫描完成，所以填进去的内容里即使有 `$&` 或 `{essay}` 字样也原样保留
 * （String.replace 会把替换串里的 `$&` 当成特殊模式）。未提供的占位符不动
 */
export function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name) => name in values ? String(values[name]) : match)
}
