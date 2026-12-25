import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'

// 隔离上游 LLM：只测解析/对齐/prompt 注入逻辑，不打真实网络。
// 保留 buildUserContent 等纯函数的真实实现 —— writing-ai 依赖它们拼多模态消息。
vi.mock('@/shared/services/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/services/ai')>()),
  callAI: vi.fn(),
  streamAI: vi.fn(),
}))

// canvas 在 node 测试环境不可用，图片转换整体打桩。
// ImageTooLargeError 保留真实实现 —— prepareImage 用 instanceof 区分降级提示文案。
vi.mock('@/shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/image')>()),
  fetchImageAsDataUri: vi.fn(),
}))

import { callAI, AIError } from '@/shared/services/ai'
import { fetchImageAsDataUri, ImageTooLargeError } from '@/shared/utils/image'
import {
  getParagraphFeedback,
  getFinalScores,
  ieltsRoundOverall,
} from '@/shared/services/writing-ai'

const callAIMock = callAI as unknown as Mock
const fetchImageMock = fetchImageAsDataUri as unknown as Mock

const DATA_URI = 'data:image/jpeg;base64,ZmFrZQ=='

/** 取最近一次 callAI 调用的 options（第四个参数） */
function lastOptions(): Record<string, unknown> {
  const calls = callAIMock.mock.calls
  return calls[calls.length - 1][3] as Record<string, unknown>
}

/** 取最近一次 callAI 调用的 userMessage（第二个参数） */
function lastUserMessage(): string {
  const calls = callAIMock.mock.calls
  return calls[calls.length - 1][1] as string
}

/** 取最近一次 callAI 调用的 systemPrompt（第一个参数） */
function lastSystemPrompt(): string {
  const calls = callAIMock.mock.calls
  return calls[calls.length - 1][0] as string
}

beforeEach(() => {
  callAIMock.mockReset()
  fetchImageMock.mockReset()
  fetchImageMock.mockResolvedValue(DATA_URI)
})

describe('ieltsRoundOverall — IELTS 官方分项→总分舍入', () => {
  it.each([
    [6.0, 6],
    [6.2, 6],     // 小数 < .25 → 向下
    [6.25, 6.5],  // [.25,.75) → .5
    [6.5, 6.5],
    [6.74, 6.5],
    [6.75, 7],    // ≥ .75 → 向上
    [6.875, 7],
    [8.0, 8],
  ])('avg=%s → %s', (avg, expected) => {
    expect(ieltsRoundOverall(avg)).toBe(expected)
  })

  it('非有限数返回 0', () => {
    expect(ieltsRoundOverall(NaN)).toBe(0)
  })
})

describe('getParagraphFeedback — 段落对齐', () => {
  it('优先按 LLM 回显的 index 对齐（即使数组乱序）', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([
        { index: 2, improved: 'B+', issues: [{ quote: 'Para B', message: 'mb' }], changed: true },
        { index: 1, improved: 'A+', issues: [{ quote: 'Para A', message: 'ma' }], changed: true },
      ])
    )

    const result = await getParagraphFeedback('题目', 'Para A.\n\nPara B.', 2)

    expect(result).toHaveLength(2)
    expect(result[0].improved).toBe('A+') // index 1 → 第 0 段
    expect(result[0].issues).toEqual([{ quote: 'Para A', message: 'ma' }])
    expect(result[1].improved).toBe('B+') // index 2 → 第 1 段
    expect(result[1].issues).toEqual([{ quote: 'Para B', message: 'mb' }])
  })

  it('index 缺失时退化为位置对齐', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([
        { improved: 'X', notes: 'nx', changed: true },
        { improved: 'Y', notes: 'ny', changed: true },
      ])
    )

    const result = await getParagraphFeedback('题目', 'A.\n\nB.', 2)

    expect(result[0].improved).toBe('X')
    expect(result[1].improved).toBe('Y')
  })

  it('返回项多于原文段落数 → 截断到段落数', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([
        { index: 1, improved: 'A+', notes: 'a' },
        { index: 2, improved: 'B+', notes: 'b' },
        { index: 3, improved: '幻觉段', notes: 'c' },
      ])
    )

    const result = await getParagraphFeedback('题目', 'A.\n\nB.', 2)
    expect(result).toHaveLength(2)
  })

  it('返回项少于段落数 → 缺失段用原文 + 默认说明补齐', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([{ index: 1, improved: 'A+', notes: 'a', changed: true }])
    )

    const result = await getParagraphFeedback('题目', 'A.\n\nB para.', 2)

    expect(result).toHaveLength(2)
    expect(result[1].improved).toBe('B para.') // 原文兜底
    expect(result[1].issues).toEqual([]) // 缺失段无标注
    expect(result[1].changed).toBe(false)
  })

  it('清洗 issues：丢弃缺 quote/message 或非字符串的非法项', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([
        {
          index: 1,
          improved: 'A+',
          issues: [
            { quote: 'good', message: '用词不当' }, // 合法
            { quote: '', message: '空 quote' }, // 丢弃
            { quote: 'x' }, // 缺 message，丢弃
            { message: '缺 quote' }, // 缺 quote，丢弃
            'not an object', // 丢弃
          ],
          changed: true,
        },
      ])
    )

    const result = await getParagraphFeedback('题目', 'A good text.', 2)
    expect(result[0].issues).toEqual([{ quote: 'good', message: '用词不当' }])
  })

  it('issues 缺失/非数组时降级为空数组', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([{ index: 1, improved: 'A+', changed: true }])
    )
    const result = await getParagraphFeedback('题目', 'A.', 2)
    expect(result[0].issues).toEqual([])
  })

  it('LLM 未填 changed 时按原/改字符串对比兜底推断', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify([
        { index: 1, improved: 'Same text.', notes: '无改动' }, // 与原文一致
        { index: 2, improved: 'Improved!', notes: '有改动' },
      ])
    )

    const result = await getParagraphFeedback('题目', 'Same text.\n\nOriginal.', 2)
    expect(result[0].changed).toBe(false)
    expect(result[1].changed).toBe(true)
  })

  it('数组被包一层对象（{feedback:[...]}）时能兜底解开', async () => {
    callAIMock.mockResolvedValue(
      JSON.stringify({ feedback: [{ index: 1, improved: 'A+', notes: 'a' }] })
    )
    const result = await getParagraphFeedback('题目', 'A.', 2)
    expect(result[0].improved).toBe('A+')
  })

  it.each([
    ['有标注', [{ quote: 'bad', message: '拼写' }]],
    ['无标注', []],
  ])('只有一段时模型直接返回单个对象（%s）→ 当作该段的反馈', async (_label, issues) => {
    callAIMock.mockResolvedValue(JSON.stringify({ index: 1, improved: 'A better one.', issues, changed: true }))
    const result = await getParagraphFeedback('题目', 'A bad one.', 2)
    expect(result).toEqual([{ improved: 'A better one.', issues, changed: true }])
  })

  it('把大纲注入 prompt；无大纲时用占位符', async () => {
    callAIMock.mockResolvedValue(JSON.stringify([{ index: 1, improved: 'A', notes: 'n' }]))

    await getParagraphFeedback('题目', 'A.', 2, '我的大纲：引言+两个论点')
    expect(lastSystemPrompt()).toContain('我的大纲：引言+两个论点')

    await getParagraphFeedback('题目', 'A.', 2, null)
    expect(lastSystemPrompt()).toContain('（学生未提供大纲）')
  })

  it('解析失败抛出友好错误', async () => {
    callAIMock.mockResolvedValue('这不是 JSON')
    await expect(getParagraphFeedback('题目', 'A.', 2)).rejects.toThrow('AI 反馈格式错误')
  })
})

describe('getFinalScores — 评分与 prompt 注入', () => {
  const validScores = JSON.stringify({
    scores: {
      taskAchievement: 7,
      coherenceCohesion: 6,
      lexicalResource: 6.5,
      grammaticalRange: 6,
    },
    summary: '总评',
  })

  it('overall 由前端按 IELTS 规则计算（不取 LLM）', async () => {
    callAIMock.mockResolvedValue(validScores)
    const scores = await getFinalScores('题目', 'one two three', 2)

    // avg = (7+6+6.5+6)/4 = 6.375 → 6.5
    expect(scores.overall).toBe(6.5)
    expect(scores.taskAchievement).toBe(7)
    expect(scores.summary).toBe('总评')
  })

  const reply = (scores: Record<string, unknown>, extra: object = {}) =>
    callAIMock.mockResolvedValue(JSON.stringify({ scores, ...extra }))

  it('保留四项点评', async () => {
    reply(
      { taskAchievement: 6, coherenceCohesion: 6, lexicalResource: 6, grammaticalRange: 6 },
      { feedback: { taskResponse: '论证不足', coherenceCohesion: '衔接好', lexicalResource: '', grammaticalRange: 3 } }
    )
    const { feedback } = await getFinalScores('题目', 'a', 2)
    expect(feedback).toEqual({ taskAchievement: '论证不足', coherenceCohesion: '衔接好' })
  })

  it('第一项写成 taskResponse 时照常取分', async () => {
    reply({ taskResponse: 7, coherenceCohesion: 7, lexicalResource: 7, grammaticalRange: 7 })
    const scores = await getFinalScores('题目', 'a', 2)
    expect(scores).toMatchObject({ taskAchievement: 7, overall: 7 })
  })

  it('分数是字符串、不在 0.5 刻度上或越界时归一', async () => {
    reply({ taskAchievement: '6', coherenceCohesion: '6.5', lexicalResource: 7.2, grammaticalRange: 10 })
    const scores = await getFinalScores('题目', 'a', 2)
    expect(scores).toMatchObject({
      taskAchievement: 6, coherenceCohesion: 6.5, lexicalResource: 7, grammaticalRange: 9, overall: 7,
    })
  })

  it.each([
    ['缺一项', { coherenceCohesion: 6, lexicalResource: 6, grammaticalRange: 6 }],
    ['为 null', { taskAchievement: null, coherenceCohesion: 6, lexicalResource: 6, grammaticalRange: 6 }],
    ['不是数字', { taskAchievement: '良好', coherenceCohesion: 6, lexicalResource: 6, grammaticalRange: 6 }],
  ])('分项%s → 抛格式错误，不产出 0 分', async (_label, scores) => {
    reply(scores)
    await expect(getFinalScores('题目', 'a', 2)).rejects.toThrow('AI 评分格式错误')
  })

  it('Task 1 选 TASK1 rubric + 下限 150；不含 Task 2 标记', async () => {
    callAIMock.mockResolvedValue(validScores)
    await getFinalScores('题目', 'a b c', 1)
    const sp = lastSystemPrompt()
    expect(sp).toContain('Task Achievement（任务完成度）')
    expect(sp).not.toContain('Task Response（任务回应）')
    expect(sp).toContain('建议字数下限 150 词')
  })

  it('Task 2 选 TASK2 rubric + 下限 250', async () => {
    callAIMock.mockResolvedValue(validScores)
    await getFinalScores('题目', 'a b c', 2)
    const sp = lastSystemPrompt()
    expect(sp).toContain('Task Response（任务回应）')
    expect(sp).toContain('建议字数下限 250 词')
  })

  it('把实际词数注入 prompt', async () => {
    callAIMock.mockResolvedValue(validScores)
    await getFinalScores('题目', 'one two three four', 2) // 4 词
    expect(lastSystemPrompt()).toContain('实际词数：4 词')
  })

  it('解析失败抛出友好错误', async () => {
    callAIMock.mockResolvedValue('坏 JSON')
    await expect(getFinalScores('题目', 'a', 2)).rejects.toThrow('AI 评分格式错误')
  })
})

describe('Task 1 题目图表传递', () => {
  const oneParagraph = JSON.stringify([{ index: 1, improved: 'A+', changed: true }])
  const validScores = JSON.stringify({
    scores: {
      taskAchievement: 6,
      coherenceCohesion: 6,
      lexicalResource: 6,
      grammaticalRange: 6,
    },
    summary: '总评',
  })

  it('传了 imageUrl → 图片随请求发出，并在 user message 里点明用途', async () => {
    callAIMock.mockResolvedValue(oneParagraph)

    await getParagraphFeedback('题目', 'A.', 1, null, { imageUrl: 'https://x/chart.png' })

    expect(fetchImageMock).toHaveBeenCalledWith('https://x/chart.png')
    expect(lastOptions().imageDataUri).toBe(DATA_URI)
    expect(lastUserMessage()).toContain('题目图表见随附图片')
  })

  it('未传 imageUrl → 不下载图片，请求里也没有 imageDataUri', async () => {
    callAIMock.mockResolvedValue(oneParagraph)

    await getParagraphFeedback('题目', 'A.', 2)

    expect(fetchImageMock).not.toHaveBeenCalled()
    expect(lastOptions().imageDataUri).toBeUndefined()
    expect(lastUserMessage()).not.toContain('题目图表见随附图片')
  })

  it('终稿评分同样带图', async () => {
    callAIMock.mockResolvedValue(validScores)

    await getFinalScores('题目', 'a b c', 1, { imageUrl: 'https://x/chart.png' })

    expect(lastOptions().imageDataUri).toBe(DATA_URI)
  })

  it('网关拒绝带图请求（400）→ 去图重试一次并回调通知，结果照常返回', async () => {
    const onImageSkipped = vi.fn()
    callAIMock
      .mockRejectedValueOnce(new AIError('AI 调用失败: HTTP 400', 400))
      .mockResolvedValueOnce(oneParagraph)

    const result = await getParagraphFeedback('题目', 'A.', 1, null, {
      imageUrl: 'https://x/chart.png',
      onImageSkipped,
    })

    expect(callAIMock).toHaveBeenCalledTimes(2)
    expect(lastOptions().imageDataUri).toBeUndefined() // 重试不带图
    expect(onImageSkipped).toHaveBeenCalledWith(expect.stringContaining('未能读取图表'))
    expect(result[0].improved).toBe('A+') // 批改流程未被打断
  })

  it('请求体过大（413）同样触发去图重试', async () => {
    callAIMock
      .mockRejectedValueOnce(new AIError('AI 调用失败: HTTP 413', 413))
      .mockResolvedValueOnce(oneParagraph)

    await getParagraphFeedback('题目', 'A.', 1, null, { imageUrl: 'https://x/chart.png' })

    expect(callAIMock).toHaveBeenCalledTimes(2)
    expect(lastOptions().imageDataUri).toBeUndefined()
  })

  // 收窄降级判定的核心：与图片无关的失败去图重发一样会挂，
  // 白烧一轮 token 不说，"图表读取失败"的提示还会把真正的报错盖掉。
  it.each([
    ['未登录（没到网关，无 status）', new AIError('未登录，无法调用 AI')],
    ['鉴权失败 401', new AIError('AI 调用失败: HTTP 401', 401)],
    ['限流 429', new AIError('AI 调用失败: HTTP 429', 429)],
    ['上游故障 500', new AIError('AI 调用失败: HTTP 500', 500)],
    ['网络中断（非 AIError）', new TypeError('Failed to fetch')],
  ])('%s → 立即抛出，不重试也不弹图表提示', async (_label, error) => {
    const onImageSkipped = vi.fn()
    callAIMock.mockRejectedValue(error)

    await expect(
      getParagraphFeedback('题目', 'A.', 1, null, {
        imageUrl: 'https://x/chart.png',
        onImageSkipped,
      })
    ).rejects.toThrow(error.message)

    expect(callAIMock).toHaveBeenCalledTimes(1)
    expect(onImageSkipped).not.toHaveBeenCalled()
  })

  it('图片下载失败 → 直接走纯文本，不做无谓的带图尝试', async () => {
    const onImageSkipped = vi.fn()
    fetchImageMock.mockRejectedValue(new Error('HTTP 404'))
    callAIMock.mockResolvedValue(oneParagraph)

    const result = await getParagraphFeedback('题目', 'A.', 1, null, {
      imageUrl: 'https://x/gone.png',
      onImageSkipped,
    })

    expect(callAIMock).toHaveBeenCalledTimes(1)
    expect(lastOptions().imageDataUri).toBeUndefined()
    expect(onImageSkipped).toHaveBeenCalledWith(expect.stringContaining('加载失败'))
    expect(result[0].improved).toBe('A+')
  })

  it('图片压缩后仍超预算 → 提示"过大"而非"加载失败"，便于用户对症处理', async () => {
    const onImageSkipped = vi.fn()
    fetchImageMock.mockRejectedValue(new ImageTooLargeError(900 * 1024))
    callAIMock.mockResolvedValue(oneParagraph)

    await getParagraphFeedback('题目', 'A.', 1, null, {
      imageUrl: 'https://x/huge.png',
      onImageSkipped,
    })

    expect(onImageSkipped).toHaveBeenCalledWith(expect.stringContaining('过大'))
  })

  it('去图重试仍失败 → 抛出错误，不静默吞掉', async () => {
    callAIMock.mockRejectedValue(new AIError('上游挂了', 400))

    await expect(
      getParagraphFeedback('题目', 'A.', 1, null, { imageUrl: 'https://x/chart.png' })
    ).rejects.toThrow('上游挂了')
    expect(callAIMock).toHaveBeenCalledTimes(2)
  })
})
