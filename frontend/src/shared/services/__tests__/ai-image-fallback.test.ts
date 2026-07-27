/**
 * 端到端契约测试：后端真实响应形态 → AIError.status → 去图重试
 *
 * 与 writing-ai.test.ts 的分工：那边在 callAI/streamAI 这一层打桩，测的是解析与 prompt 注入；
 * 这里**不打桩 ai.ts**，只 stub 全局 fetch 并按 backend/api/ai.py 的真实响应形态构造回包，
 * 覆盖「后端怎么报错 → 前端能不能识别成图片被拒」这条集成缝。
 *
 * 之所以必须单独测这一层：曾经 backend 把上游状态码一律折叠成 502（非流式）、
 * 或塞进不带 status 的 SSE 帧（流式），导致 isImageRejected 恒为 false、
 * 整套去图重试是死代码 —— 而在 callAI 层打桩的测试全绿，完全照不出来。
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'

vi.mock('@/shared/config/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) },
  },
}))

vi.mock('@/shared/services/aiModelPrefs', () => ({
  resolveModelForCaller: async () => 'test-model',
}))

// canvas 在 node 测试环境不可用，只打桩图片下载/压缩，其余走真实实现
vi.mock('@/shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/image')>()),
  fetchImageAsDataUri: vi.fn(),
}))

import { fetchImageAsDataUri } from '@/shared/utils/image'
import { getParagraphFeedback, streamWritingQuestion } from '@/shared/services/writing-ai'

const fetchImageMock = fetchImageAsDataUri as unknown as Mock
const DATA_URI = 'data:image/jpeg;base64,ZmFrZQ=='
const IMAGE = { imageUrl: 'https://x/chart.png' }

let fetchMock: Mock

/** 非流式回包：模拟 backend/utils/response.py 的 api_success / api_error 形状 */
function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as unknown as Response
}

function okChat(content: string): Response {
  return jsonResponse({ success: true, data: { choices: [{ message: { content } }] } })
}

/** 后端 api_error(msg, status) 的形状 */
function errChat(msg: string, status: number): Response {
  return jsonResponse({ success: false, data: null, error: msg }, status)
}

/** 流式回包：SSE 恒为 HTTP 200，内容逐帧推送 */
function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder()
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame))
        controller.close()
      },
    }),
  } as unknown as Response
}

/** backend _error_stream() 的形状：单帧 {error, status} + [DONE] */
function sseError(msg: string, status?: number): Response {
  const payload = status === undefined ? { error: msg } : { error: msg, status }
  return sseResponse([`data: ${JSON.stringify(payload)}\n\n`, 'data: [DONE]\n\n'])
}

function sseChunks(...texts: string[]): Response {
  return sseResponse([
    ...texts.map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`),
    'data: [DONE]\n\n',
  ])
}

/** 第 n 次 fetch 发出的 messages 里，最后一条 user message 是否带了图片片段 */
function sentWithImage(callIndex: number): boolean {
  const body = JSON.parse(fetchMock.mock.calls[callIndex][1].body as string)
  const content = body.messages[body.messages.length - 1].content
  return Array.isArray(content) && content.some((p: { type: string }) => p.type === 'image_url')
}

async function collect(gen: AsyncGenerator<string>): Promise<string> {
  let out = ''
  for await (const chunk of gen) out += chunk
  return out
}

const ONE_PARAGRAPH = JSON.stringify([{ index: 1, improved: 'A+', changed: true }])

beforeEach(() => {
  fetchImageMock.mockReset()
  fetchImageMock.mockResolvedValue(DATA_URI)
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('非流式：后端透传 4xx，去图重试可达', () => {
  it('上游 400（模型不支持 vision）→ 识别为图片被拒，去图重试并完成批改', async () => {
    const onImageSkipped = vi.fn()
    fetchMock
      .mockResolvedValueOnce(errChat('上游返回 400: model does not support vision', 400))
      .mockResolvedValueOnce(okChat(ONE_PARAGRAPH))

    const result = await getParagraphFeedback('题目', 'A.', 1, null, { ...IMAGE, onImageSkipped })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentWithImage(0)).toBe(true) // 首次带图
    expect(sentWithImage(1)).toBe(false) // 重试去图
    expect(onImageSkipped).toHaveBeenCalledWith(expect.stringContaining('未能读取图表'))
    expect(result[0].improved).toBe('A+') // 批改流程未被打断
  })

  it('上游 413（请求体过大）同样触发去图重试', async () => {
    fetchMock
      .mockResolvedValueOnce(errChat('上游返回 413: payload too large', 413))
      .mockResolvedValueOnce(okChat(ONE_PARAGRAPH))

    await getParagraphFeedback('题目', 'A.', 1, null, IMAGE)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentWithImage(1)).toBe(false)
  })

  // 后端把上游 5xx 归一为 502：与图片无关，去图重发一样会挂，不该白烧一轮 token
  it.each([
    ['上游故障 → 502', '上游返回 500: internal error', 502],
    ['鉴权失败 401', '上游返回 401: invalid key', 401],
    ['限流 429', '上游返回 429: rate limited', 429],
  ])('%s → 立即抛出，不重试也不弹图表提示', async (_label, msg, status) => {
    const onImageSkipped = vi.fn()
    fetchMock.mockResolvedValue(errChat(msg, status))

    await expect(
      getParagraphFeedback('题目', 'A.', 1, null, { ...IMAGE, onImageSkipped })
    ).rejects.toThrow(msg)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onImageSkipped).not.toHaveBeenCalled()
  })
})

describe('流式：SSE 错误帧携带 status，去图重试可达', () => {
  it('错误帧 status=400 → 去图重试，回答照常产出', async () => {
    const onImageSkipped = vi.fn()
    fetchMock
      .mockResolvedValueOnce(sseError('上游返回 400: no vision', 400))
      .mockResolvedValueOnce(sseChunks('答', '案'))

    const text = await collect(
      streamWritingQuestion('题目', '正文', '问题', [], undefined, undefined, {
        ...IMAGE,
        onImageSkipped,
      })
    )

    expect(text).toBe('答案')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentWithImage(0)).toBe(true)
    expect(sentWithImage(1)).toBe(false)
    expect(onImageSkipped).toHaveBeenCalledWith(expect.stringContaining('未能读取图表'))
  })

  it('错误帧 status=502（上游故障）→ 原样抛出，不重试', async () => {
    fetchMock.mockResolvedValue(sseError('上游返回 500: boom', 502))

    await expect(
      collect(streamWritingQuestion('题目', '正文', '问题', [], undefined, undefined, IMAGE))
    ).rejects.toThrow('上游返回 500: boom')

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  // 向后兼容：前端可能先于后端上线，此时错误帧还没有 status 字段
  it('错误帧缺 status（旧后端）→ 保守不重试，原样抛出', async () => {
    const onImageSkipped = vi.fn()
    fetchMock.mockResolvedValue(sseError('上游返回 400: no vision'))

    await expect(
      collect(
        streamWritingQuestion('题目', '正文', '问题', [], undefined, undefined, {
          ...IMAGE,
          onImageSkipped,
        })
      )
    ).rejects.toThrow('上游返回 400')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onImageSkipped).not.toHaveBeenCalled()
  })

  // 已经吐了内容再重试会让用户看到重复文本，宁可让错误冒泡
  it('已产出 chunk 后才失败 → 不重试', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '已' } }] })}\n\n`,
        `data: ${JSON.stringify({ error: '上游返回 400: no vision', status: 400 })}\n\n`,
      ])
    )

    await expect(
      collect(streamWritingQuestion('题目', '正文', '问题', [], undefined, undefined, IMAGE))
    ).rejects.toThrow('上游返回 400')

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('无图场景不受影响', () => {
  it('Task 2（无 imageUrl）→ 不下载图片，请求里也没有图片片段', async () => {
    fetchMock.mockResolvedValue(okChat(ONE_PARAGRAPH))

    await getParagraphFeedback('题目', 'A.', 2)

    expect(fetchImageMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentWithImage(0)).toBe(false)
  })
})
