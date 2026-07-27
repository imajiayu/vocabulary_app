/**
 * AI 服务 — 经 Flask 后端 `/api/ai/chat` 转发到上游 LLM (OpenAI 兼容)
 *
 * - callAI: 非流式
 * - streamAI: 流式（Server-Sent Events）
 *
 * 前端按 `caller` 从 user_config.config.aiModels[caller] 解析 model 后随请求提交。
 * 后端对 model 字段做兜底（未传时用 AI_DEFAULT_MODEL）。API key 全部收敛在 backend/.env。
 */

import { API_BASE_URL } from '@/shared/config/env'
import { supabase } from '@/shared/config/supabase'
import type { AiCaller } from '@/shared/constants/ai-callers'
import { resolveModelForCaller } from './aiModelPrefs'

/**
 * AI 调用失败。
 *
 * `status` 是网关返回的 HTTP 状态码；未登录、网络中断等"请求没到网关"的失败没有 status。
 * 调用方据此区分「网关拒绝了请求内容」（改内容重发有意义）与「链路本身有问题」（重发必然再失败）。
 */
export class AIError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'AIError'
  }
}

/** 多模态消息片段（OpenAI 兼容格式） */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ContentPart[]
}

export interface AIOptions {
  temperature?: number
  maxTokens?: number
  /** 强制返回 JSON 对象（非流式专用） */
  jsonMode?: boolean
  /** 调用方标识，用于按 caller 解析用户配置的 model */
  caller?: AiCaller
}

/**
 * callAI 专用选项。
 *
 * `imageDataUri` 只对 callAI 有效 —— 它自己拼 user message，能把图挂上去；
 * streamAI 收的是调用方拼好的 messages，图必须由调用方经 buildUserContent 预先嵌入。
 * 因此这个字段不放进公用的 AIOptions：否则 `streamAI(msgs, { imageDataUri })`
 * 类型上合法、运行时图片却被静默丢弃。
 */
export interface CallAIOptions extends AIOptions {
  imageDataUri?: string
}

/** 把文本与可选图片拼成 user message 的 content（无图时保持字符串，兼容旧格式） */
export function buildUserContent(text: string, imageDataUri?: string): string | ContentPart[] {
  if (!imageDataUri) return text
  return [
    { type: 'text', text },
    { type: 'image_url', image_url: { url: imageDataUri } },
  ]
}

/** 取出 content 中的纯文本，供 UI 渲染用（图片片段没有可读文本，跳过） */
export function messageText(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content
  return content
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

const CHAT_URL = `${API_BASE_URL}/api/ai/chat`

async function getAccessToken(): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new AIError('未登录，无法调用 AI')
  return session.access_token
}

async function buildBody(
  messages: ChatMessage[],
  options: AIOptions,
  stream: boolean
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {
    messages,
    temperature: options.temperature ?? (stream ? 0.7 : 1.0),
    stream,
  }
  if (options.maxTokens) body.max_tokens = options.maxTokens
  if (options.jsonMode && !stream) body.response_format = { type: 'json_object' }
  if (options.caller) {
    body.model = await resolveModelForCaller(options.caller)
  }
  return body
}

/**
 * 流式调用 AI chat API
 * 返回 AsyncGenerator，每次 yield 一段增量文本
 */
export async function* streamAI(
  messages: ChatMessage[],
  options: AIOptions & { signal?: AbortSignal } = {}
): AsyncGenerator<string> {
  const token = await getAccessToken()
  const body = await buildBody(messages, options, true)

  const response = await fetch(CHAT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal: options.signal,
  })

  if (!response.ok) {
    throw new AIError(`AI 调用失败: ${response.status}`, response.status)
  }

  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()!

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data: ')) continue
      const data = trimmed.slice(6)
      if (data === '[DONE]') return
      let json: Record<string, unknown>
      try {
        json = JSON.parse(data)
      } catch {
        continue
      }
      // 后端上游失败时会塞单帧 {error, status} 进来。
      // 流式响应的 HTTP status 恒为 200（SSE 一旦建立就改不了），真实状态码只在帧里，
      // 不带出来的话调用方无从区分「网关拒绝了请求内容」与「链路本身有问题」。
      if (typeof json.error === 'string') {
        throw new AIError(json.error, typeof json.status === 'number' ? json.status : undefined)
      }
      const choices = json.choices as Array<{ delta?: { content?: string } }> | undefined
      const content = choices?.[0]?.delta?.content
      if (content) yield content
    }
  }
}

/**
 * 非流式 AI chat 调用
 */
export async function callAI(
  systemPrompt: string,
  userMessage: string,
  history: ChatMessage[] = [],
  options: CallAIOptions = {}
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history,
    { role: 'user', content: buildUserContent(userMessage, options.imageDataUri) },
  ]

  const token = await getAccessToken()
  const body = await buildBody(messages, options, false)

  const response = await fetch(CHAT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })

  let json: { success?: boolean; data?: { choices?: Array<{ message?: { content?: string } }> }; error?: string }
  try {
    json = await response.json()
  } catch {
    throw new AIError(`AI 调用失败: HTTP ${response.status}`, response.status)
  }

  if (!response.ok || !json.success) {
    throw new AIError(json.error || `AI 调用失败: HTTP ${response.status}`, response.status)
  }

  const content = json.data?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new AIError('AI 响应缺少 content 字段')
  return content
}
