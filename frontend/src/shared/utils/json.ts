/**
 * 解析 JSON 响应（处理可能的 markdown 代码块）
 */
export function parseJsonResponse<T>(response: string): T {
  // 移除可能的 markdown 代码块标记
  let cleaned = response.trim()

  // 处理 ```json ... ``` 格式
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.slice(7)
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.slice(3)
  }

  if (cleaned.endsWith('```')) {
    cleaned = cleaned.slice(0, -3)
  }

  cleaned = cleaned.trim()

  // 快路径：良构响应直接解析，保持原有行为
  try {
    return JSON.parse(cleaned)
  } catch {
    // 兜底：模型偶发在合法 JSON 前/后多吐内容（解释性文字、重复的闭合括号等），
    // 抓取首个「括号配平且能成功解析」的 JSON 值
    const extracted = extractFirstJsonValue<T>(cleaned)
    if (extracted !== null) {
      return extracted.value
    }
    throw new Error('响应中未找到合法 JSON')
  }
}

/**
 * 从文本中抓取首个「括号配平且能成功 JSON.parse」的对象或数组。
 *
 * 逐个以 `{`/`[` 作为候选起点尝试：算出该起点的配平结束位置后立即解析，
 * 成功即返回；失败则跳到下一个括号。这样前置说明文字里的方括号
 * （如 markdown 链接 `[文档](url)`）无法解析成 JSON，会被自动跳过，
 * 继续定位到真正的 JSON 载荷。找不到任何可解析的值则返回 null。
 *
 * 用 `{ value }` 包裹而非直接返回 T：合法 JSON 顶层可能是 null，
 * 需与「未找到」区分开。
 */
function extractFirstJsonValue<T>(text: string): { value: T } | null {
  const bracketRe = /[{[]/g
  let match: RegExpExecArray | null
  while ((match = bracketRe.exec(text)) !== null) {
    const end = findBalancedEnd(text, match.index)
    if (end !== -1) {
      try {
        return { value: JSON.parse(text.slice(match.index, end + 1)) as T }
      } catch {
        // 该起点的配平区间不是合法 JSON，继续尝试下一个括号
      }
    }
  }
  return null
}

/**
 * 从 start 处的 `{`/`[` 开始扫描，返回其配平闭合符的下标；找不到返回 -1。
 * 尊重字符串字面量与转义，避免字符串内的 {}/[] 干扰配平。
 */
function findBalancedEnd(text: string, start: number): number {
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false

  for (let i = start; i < text.length; i++) {
    const ch = text[i]

    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
    } else if (ch === open) {
      depth++
    } else if (ch === close) {
      depth--
      if (depth === 0) {
        return i
      }
    }
  }

  return -1
}
