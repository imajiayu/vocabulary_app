/**
 * 写作 AI 反馈服务 — 经 Flask /api/ai/chat
 *
 * Prompt 维护在 shared/prompts/writing.ts
 *
 * 主要结构化点：
 * - 逐段反馈按【段落N】编号拼接送给 LLM，返回数组严格对齐
 * - paragraph feedback 自动补齐 changed 字段（若 LLM 没填，用字符串对比兜底）
 * - final scoring 的 overall 由前端按 IELTS 规则计算，不让 LLM 算
 */

import {
  callAI,
  streamAI,
  buildUserContent,
  AIError,
  type AIOptions,
  type CallAIOptions,
  type ChatMessage,
} from './ai'
import type {
  ParagraphFeedback,
  ParagraphIssue,
  WritingScoreDimension,
  WritingScores,
} from '@/shared/types/writing'
import { logger } from '@/shared/utils/logger'
import { parseJsonResponse } from '@/shared/utils/json'
import { countWords, fillTemplate } from '@/shared/utils/text'
import { fetchImageAsDataUri, ImageTooLargeError } from '@/shared/utils/image'
import {
  PARAGRAPH_IMPROVEMENT_PROMPT,
  FINAL_SCORING_PROMPT,
  TASK1_RUBRIC,
  TASK2_RUBRIC,
  EDIT_TEXT_PROMPT,
  OUTLINE_QA_PROMPT,
  EDIT_OUTLINE_TEXT_PROMPT,
  POST_FINAL_QA_PROMPT,
} from '@/shared/prompts/writing'

/** 任务建议字数下限（IELTS 官方：Task 1 ≥150、Task 2 ≥250） */
const TASK_MIN_WORDS = { 1: 150, 2: 250 } as const

const log = logger.create('writing-ai')

/**
 * Task 1 题目图表的传递选项。
 *
 * 只有 Task 1 会带图（Task 2 是纯文字题），且图片对模型是"题目的一部分"，
 * 不是附件 —— 所以随 user message 一起发，并在文本里点明它的作用。
 */
export interface WritingImageOptions {
  /** Task 1 题目图表 URL；Task 2 或无图时留空 */
  imageUrl?: string | null
  /** 图片最终未能送达模型时回调（加载失败或模型不支持 vision），供 UI 提示 */
  onImageSkipped?: (reason: string) => void
}

/** 带图时追加到 user message 的说明，避免模型把图当无关附件 */
const IMAGE_HINT =
  '\n\n（题目图表见随附图片。请据图核对作文中的数据、趋势与关键特征是否准确。）'

/**
 * 下载并压缩题目图片；失败则返回 null 并通知调用方降级。
 * 图片是"锦上添花"，任何异常都不该阻断批改流程。
 */
async function prepareImage(image?: WritingImageOptions): Promise<string | null> {
  if (!image?.imageUrl) return null
  try {
    return await fetchImageAsDataUri(image.imageUrl)
  } catch (error) {
    log.warn('题目图片准备失败，降级为纯文本:', error)
    image.onImageSkipped?.(
      error instanceof ImageTooLargeError
        ? '题目图片过大，本次结果未参考图表'
        : '题目图片加载失败，本次结果未参考图表'
    )
    return null
  }
}

/**
 * 网关"拒绝了请求内容"的状态码 —— 只有这几类才值得去图重发：
 * - 400：模型不支持 vision（实测 claude 系走网关 vision 路由如此）
 * - 413/415/422：请求体过大 / 媒体类型不支持 / 实体无法处理
 *
 * 反过来，鉴权（401/403）、限流（429）、上游故障（5xx）、以及未登录与网络中断
 * （压根没到网关、没有 status）去图重发一样会失败：既白烧一轮完整 prompt 的 token，
 * 又会弹出"图表读取失败"这种指错方向的提示，把真正的报错盖掉。这类一律原样冒泡。
 *
 * 不硬编码模型黑名单：网关侧修好 vision 路由后，这里会自动恢复带图，无需改代码。
 *
 * ⚠️ 依赖后端把上游真实状态码传出来（backend/api/ai.py 的 `_proxy_status` / `_error_stream`）：
 * 非流式靠 HTTP status 透传 4xx，流式靠 SSE 错误帧里的 `status` 字段（SSE 一建立就改不了 HTTP status）。
 * 后端一旦把状态码折叠掉，这里就恒为 false、整套降级变成死代码 —— 契约由两侧测试共同锁定，
 * 见 __tests__/ai-image-fallback.test.ts 与 backend/tests/test_ai_proxy.py。
 */
const IMAGE_REJECT_STATUSES = new Set([400, 413, 415, 422])

function isImageRejected(error: unknown): boolean {
  return error instanceof AIError
    && error.status !== undefined
    && IMAGE_REJECT_STATUSES.has(error.status)
}

/** 非流式调用，带图被网关拒绝时去图重试一次 */
async function callAIWithImage(
  systemPrompt: string,
  userMessage: string,
  options: CallAIOptions,
  image?: WritingImageOptions
): Promise<string> {
  const dataUri = await prepareImage(image)
  if (!dataUri) return callAI(systemPrompt, userMessage, [], options)

  try {
    return await callAI(systemPrompt, userMessage + IMAGE_HINT, [], {
      ...options,
      imageDataUri: dataUri,
    })
  } catch (error) {
    if (!isImageRejected(error)) throw error
    log.warn('带图请求被网关拒绝，去图重试:', error)
    image?.onImageSkipped?.('当前模型未能读取图表，本次结果未参考图表')
    return callAI(systemPrompt, userMessage, [], options)
  }
}

/** 拼一轮问答的完整 messages；带图时把图挂在最后这轮 user message 上 */
function buildQaMessages(
  systemPrompt: string,
  history: ChatMessage[],
  userTurn: string,
  dataUri: string | null
): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt },
    ...history,
    {
      role: 'user',
      content: dataUri ? buildUserContent(userTurn + IMAGE_HINT, dataUri) : userTurn,
    },
  ]
}

/**
 * 流式调用，带图被网关拒绝时去图重试一次。
 *
 * 只在一个 chunk 都还没吐出去之前才重试 —— 否则用户会看到重复内容。
 * 网关非 200 会在首个 chunk 前抛出，正好覆盖降级场景。
 */
async function* streamAIWithImage(
  systemPrompt: string,
  history: ChatMessage[],
  userTurn: string,
  options: AIOptions & { signal?: AbortSignal },
  image?: WritingImageOptions
): AsyncGenerator<string> {
  const messages = (dataUri: string | null) =>
    buildQaMessages(systemPrompt, history, userTurn, dataUri)

  const dataUri = await prepareImage(image)
  if (!dataUri) {
    yield* streamAI(messages(null), options)
    return
  }

  let emitted = false
  try {
    for await (const chunk of streamAI(messages(dataUri), options)) {
      emitted = true
      yield chunk
    }
  } catch (error) {
    if (emitted || !isImageRejected(error)) throw error
    log.warn('带图流式请求被网关拒绝，去图重试:', error)
    image?.onImageSkipped?.('当前模型未能读取图表，本次回答未参考图表')
    yield* streamAI(messages(null), options)
  }
}

/** 把 essay 字符串按 \n\n 分段，并以【段落N】编号拼接，传给 LLM */
function splitParagraphs(essay: string): string[] {
  return essay.split('\n\n').map((p) => p.trim()).filter((p) => p.length > 0)
}

function formatEssayForPrompt(paragraphs: string[]): string {
  return paragraphs.map((p, i) => `【段落${i + 1}】\n${p}`).join('\n\n')
}

/** 字符串归一化：去首尾空白、合并内部空白、小写化，用于"是否改过"的兜底推断 */
function normalize(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** 若 LLM 未返回 changed 字段，用原/改字符串对比兜底 */
function inferChanged(original: string, improved: string, llmValue: unknown): boolean {
  if (typeof llmValue === 'boolean') return llmValue
  return normalize(original) !== normalize(improved)
}

/** 从 LLM 原始返回里提取并清洗 issues：只保留 quote/message 均为非空字符串的项 */
function normalizeIssues(rawIssues: unknown): ParagraphIssue[] {
  if (!Array.isArray(rawIssues)) return []
  const issues: ParagraphIssue[] = []
  for (const item of rawIssues) {
    if (!item || typeof item !== 'object') continue
    const quote = (item as Record<string, unknown>).quote
    const message = (item as Record<string, unknown>).message
    if (typeof quote === 'string' && quote.trim() && typeof message === 'string' && message.trim()) {
      issues.push({ quote, message })
    }
  }
  return issues
}

/**
 * IELTS 官方的分项 → overall 舍入规则：
 * - 小数部分 < 0.25 → 向下取整
 * - 0.25 ≤ 小数部分 < 0.75 → 取到 .5
 * - 小数部分 ≥ 0.75 → 向上取整
 * https://takeielts.britishcouncil.org/take-ielts/results/understand-your-results
 */
export function ieltsRoundOverall(avg: number): number {
  if (!Number.isFinite(avg)) return 0
  const floor = Math.floor(avg)
  const decimal = avg - floor
  if (decimal < 0.25) return floor
  if (decimal < 0.75) return floor + 0.5
  return floor + 1
}

/** 把 LLM 给的分项分数收敛到合法 band：1-9、0.5 为单位；不是分数就抛错 */
function normalizeBand(value: unknown): number {
  const score = typeof value === 'number' ? value : parseFloat(String(value))
  if (!Number.isFinite(score)) throw new Error(`无效的分项分数: ${JSON.stringify(value)}`)
  return Math.round(Math.min(9, Math.max(1, score)) * 2) / 2
}

/** Task 2 第一项的官方名称是 Task Response，模型偶尔会照官方名写键 */
function pickDimension(source: Record<string, unknown>, key: WritingScoreDimension): unknown {
  return source[key] ?? (key === 'taskAchievement' ? source.taskResponse : undefined)
}

const nonEmptyText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

function computeOverall(scores: Record<WritingScoreDimension, number>): number {
  const avg = (
    scores.taskAchievement +
    scores.coherenceCohesion +
    scores.lexicalResource +
    scores.grammaticalRange
  ) / 4
  return ieltsRoundOverall(avg)
}

/**
 * 获取逐段反馈
 */
export async function getParagraphFeedback(
  promptText: string,
  essay: string,
  taskType: 1 | 2,
  outline?: string | null,
  image?: WritingImageOptions
): Promise<ParagraphFeedback[]> {
  const paragraphs = splitParagraphs(essay)
  const numberedEssay = formatEssayForPrompt(paragraphs)

  const systemPrompt = fillTemplate(PARAGRAPH_IMPROVEMENT_PROMPT, {
    taskType,
    prompt: promptText,
    outline: outline?.trim() || '（学生未提供大纲）',
    essay: numberedEssay
  })

  const response = await callAIWithImage(
    systemPrompt,
    '请逐段分析并返回 JSON 格式的改进建议。',
    {
      caller: 'writing_paragraph_feedback',
      temperature: 0.5,
      jsonMode: true,
    },
    image
  )

  let parsed: unknown
  try {
    parsed = parseJsonResponse<unknown>(response)
  } catch {
    log.error('解析 AI 逐段反馈失败:', response)
    throw new Error('AI 反馈格式错误，请重试')
  }

  // jsonMode 下有些模型会把数组包一层 { feedback: [...] } / { result: [...] }，兜底解开
  let arr: unknown[] = []
  if (Array.isArray(parsed)) {
    arr = parsed
  } else if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).improved === 'string') {
    // 只有一段时模型可能直接返回该段的对象；要先认出它，否则下面会把 issues 当成段落数组
    arr = [parsed]
  } else if (parsed && typeof parsed === 'object') {
    for (const value of Object.values(parsed)) {
      if (Array.isArray(value)) { arr = value; break }
    }
  }

  if (arr.length === 0) {
    log.error('AI 返回不包含段落数组:', response)
    throw new Error('AI 反馈格式错误，请重试')
  }

  if (arr.length !== paragraphs.length) {
    log.warn(`LLM 返回段落数 ${arr.length} 与原文 ${paragraphs.length} 不一致`)
  }

  // 优先按 LLM 回显的 index（1 基）对齐，根治 notes 张冠李戴；
  // index 缺失/非法时退化为位置对齐。
  const byIndex = new Map<number, Record<string, unknown>>()
  for (const item of arr) {
    if (item && typeof item === 'object') {
      const idx = (item as Record<string, unknown>).index
      if (typeof idx === 'number' && Number.isInteger(idx)) {
        byIndex.set(idx, item as Record<string, unknown>)
      }
    }
  }

  // 严格按原文段落数对齐：多出截断，缺失用"无需修改"补齐
  const result: ParagraphFeedback[] = paragraphs.map((original, i) => {
    const raw = byIndex.get(i + 1) ?? (arr[i] as Record<string, unknown> | undefined)
    const improved = typeof raw?.improved === 'string' ? raw.improved : original
    return {
      improved,
      issues: normalizeIssues(raw?.issues),
      changed: inferChanged(original, improved, raw?.changed),
    }
  })

  return result
}

/**
 * 获取最终评分，含总结与逐项点评（overall 由本函数按 IELTS 规则计算，不从 LLM 取）
 *
 * 任一分项无效即抛错：调用方会把结果连同 completed 状态一起落库，残缺的分数存进去就没法重评了。
 */
export async function getFinalScores(
  promptText: string,
  finalEssay: string,
  taskType: 1 | 2,
  image?: WritingImageOptions
): Promise<WritingScores> {
  const wordCount = countWords(finalEssay)
  const minWords = TASK_MIN_WORDS[taskType]
  const rubric = taskType === 1 ? TASK1_RUBRIC : TASK2_RUBRIC

  const systemPrompt = fillTemplate(FINAL_SCORING_PROMPT, {
    taskType,
    prompt: promptText,
    wordCount,
    minWords,
    rubric,
    finalEssay
  })

  const response = await callAIWithImage(
    systemPrompt,
    '请评分并返回 JSON 格式的结果。',
    {
      caller: 'writing_final_scoring',
      temperature: 0.3,
      jsonMode: true,
    },
    image
  )

  try {
    const parsed = parseJsonResponse<{
      scores: Record<string, unknown>
      feedback?: Record<string, unknown>
      summary?: unknown
    }>(response)

    const band = (key: WritingScoreDimension) => normalizeBand(pickDimension(parsed.scores, key))
    const comment = (key: WritingScoreDimension) => nonEmptyText(pickDimension(parsed.feedback ?? {}, key))

    const scores = {
      taskAchievement: band('taskAchievement'),
      coherenceCohesion: band('coherenceCohesion'),
      lexicalResource: band('lexicalResource'),
      grammaticalRange: band('grammaticalRange'),
    }

    return {
      ...scores,
      overall: computeOverall(scores),
      summary: nonEmptyText(parsed.summary),
      feedback: {
        taskAchievement: comment('taskAchievement'),
        coherenceCohesion: comment('coherenceCohesion'),
        lexicalResource: comment('lexicalResource'),
        grammaticalRange: comment('grammaticalRange'),
      },
    }
  } catch (error) {
    log.error('解析 AI 评分失败:', error, response)
    throw new Error('AI 评分格式错误，请重试')
  }
}

/** 把"选中文本 + 问题"拼成一轮 user message，让模型在多轮里知道引用对象 */
function buildQaUserTurn(question: string, selectedText?: string): string {
  if (selectedText && selectedText.trim()) {
    return `针对选中的内容「${selectedText.trim()}」：\n${question}`
  }
  return question
}

/**
 * 正文问答（流式 + 多轮记忆）
 *
 * 与大纲问答同样带题目 + Task 1 图表：用户常在正文阶段就图中数据发问，
 * 模型看不到题目和图就只能臆测。
 */
export async function* streamWritingQuestion(
  promptText: string,
  essayContext: string,
  question: string,
  history: ChatMessage[] = [],
  selectedText?: string,
  signal?: AbortSignal,
  image?: WritingImageOptions
): AsyncGenerator<string> {
  const systemPrompt = fillTemplate(POST_FINAL_QA_PROMPT, {
    prompt: promptText,
    essayContext
  })

  yield* streamAIWithImage(
    systemPrompt,
    history,
    buildQaUserTurn(question, selectedText),
    { caller: 'writing_final_qa', temperature: 0.6, signal },
    image
  )
}

/**
 * 编辑正文选中文本
 */
export async function editWritingText(
  promptText: string,
  essayContext: string,
  selectedText: string,
  instruction: string,
  image?: WritingImageOptions
): Promise<string> {
  const systemPrompt = fillTemplate(EDIT_TEXT_PROMPT, {
    prompt: promptText,
    essayContext,
    selectedText,
    instruction
  })

  const response = await callAIWithImage(
    systemPrompt,
    instruction,
    {
      caller: 'writing_text_edit',
      temperature: 0.3,
    },
    image
  )
  return response.trim()
}

/**
 * 大纲问答（流式 + 多轮记忆）
 */
export async function* streamOutlineQuestion(
  promptText: string,
  outline: string,
  question: string,
  history: ChatMessage[] = [],
  selectedText?: string,
  signal?: AbortSignal,
  image?: WritingImageOptions
): AsyncGenerator<string> {
  const systemPrompt = fillTemplate(OUTLINE_QA_PROMPT, {
    prompt: promptText,
    outline
  })

  yield* streamAIWithImage(
    systemPrompt,
    history,
    buildQaUserTurn(question, selectedText),
    { caller: 'writing_outline_qa', temperature: 0.6, signal },
    image
  )
}

/**
 * 编辑大纲选中文本
 */
export async function editOutlineText(
  promptText: string,
  outline: string,
  selectedText: string,
  instruction: string,
  image?: WritingImageOptions
): Promise<{ reply: string; modified: string }> {
  const systemPrompt = fillTemplate(EDIT_OUTLINE_TEXT_PROMPT, {
    prompt: promptText,
    outline,
    selectedText,
    instruction
  })

  const response = await callAIWithImage(
    systemPrompt,
    instruction,
    {
      caller: 'writing_outline_edit',
      temperature: 0.3,
      jsonMode: true,
    },
    image
  )

  try {
    return parseJsonResponse<{ reply: string; modified: string }>(response)
  } catch (error) {
    log.error('解析 AI 大纲编辑失败:', response)
    throw new Error('AI 大纲编辑格式错误，请重试')
  }
}
