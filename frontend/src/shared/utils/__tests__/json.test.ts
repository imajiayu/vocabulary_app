import { describe, test, expect } from 'vitest'
import { parseJsonResponse } from '../json'

describe('parseJsonResponse — 健壮 JSON 提取', () => {
  test('正常对象', () => {
    expect(parseJsonResponse('{"a":1}')).toEqual({ a: 1 })
  })

  test('```json 围栏', () => {
    expect(parseJsonResponse('```json\n{"a":1}\n```')).toEqual({ a: 1 })
  })

  test('裸 ``` 围栏', () => {
    expect(parseJsonResponse('```\n{"a":1}\n```')).toEqual({ a: 1 })
  })

  test('数组', () => {
    expect(parseJsonResponse('[1,2,3]')).toEqual([1, 2, 3])
  })

  // —— 回归：模型偶发在合法 JSON 后多吐一个 } ——
  test('尾部多余的 }（口语反馈线上真实 payload）', () => {
    const payload = `{
  "score": 8.0,
  "capScore": 8.0,
  "capReasons": [],
  "review": "回答非常自然且地道，词汇使用精准（如 tucked away, amenities），逻辑衔接顺畅。",
  "optimized": "Well, I live in an older residential area that's actually tucked away behind some modern office towers."
}
}`
    expect(parseJsonResponse(payload)).toEqual({
      score: 8.0,
      capScore: 8.0,
      capReasons: [],
      review: '回答非常自然且地道，词汇使用精准（如 tucked away, amenities），逻辑衔接顺畅。',
      optimized:
        "Well, I live in an older residential area that's actually tucked away behind some modern office towers.",
    })
  })

  test('JSON 前有解释性文字', () => {
    expect(parseJsonResponse('Here is the result:\n{"a":1}')).toEqual({ a: 1 })
  })

  test('JSON 后有尾随文字', () => {
    expect(parseJsonResponse('{"a":1}\n\n希望对你有帮助！')).toEqual({ a: 1 })
  })

  test('字符串值内含大括号不误判', () => {
    expect(parseJsonResponse('{"tpl":"use {name} here"}\n}')).toEqual({
      tpl: 'use {name} here',
    })
  })

  test('转义引号内的大括号不误判', () => {
    expect(parseJsonResponse('{"s":"a \\" }"}}')).toEqual({ s: 'a " }' })
  })

  test('围栏内 + 尾部多余 }', () => {
    expect(parseJsonResponse('```json\n{"a":1}\n}\n```')).toEqual({ a: 1 })
  })

  // —— 前置噪声里的方括号不能把提取带偏（extractFirstJsonValue 逐候选试解析）——
  test('前置 markdown 链接不误判为数组', () => {
    expect(
      parseJsonResponse('详见 [参考文档](https://example.com) 结果：{"a":1}'),
    ).toEqual({ a: 1 })
  })

  test('前置带方括号的说明文字被跳过', () => {
    expect(parseJsonResponse('[提示] 以下是评分 {"score":8}')).toEqual({ score: 8 })
  })

  test('顶层数组仍能在有前置噪声时提取', () => {
    expect(parseJsonResponse('结果如下：\n[1,2,3]')).toEqual([1, 2, 3])
  })

  test('无法提取任何 JSON 时抛错', () => {
    expect(() => parseJsonResponse('完全没有 JSON')).toThrow()
  })

  test('无配平闭合符时抛错', () => {
    expect(() => parseJsonResponse('{"a": 1')).toThrow()
  })
})
