import { describe, test, expect } from 'vitest'
import { escapeHtml, escapeRegExp, normalizeForSearch, highlightKeyword, fillTemplate } from '../text'

describe('escapeHtml', () => {
  test('转义五个 HTML 敏感字符', () => {
    expect(escapeHtml(`<a href="x">&'</a>`))
      .toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;')
  })

  test('& 先转，不产生双重转义', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;')
  })

  test('不动换行（配合 white-space: pre-line）', () => {
    expect(escapeHtml('a\nb')).toBe('a\nb')
  })
})

describe('escapeRegExp', () => {
  test('转义正则元字符', () => {
    expect(escapeRegExp('a.b*c(d)')).toBe('a\\.b\\*c\\(d\\)')
  })

  test('转义后可安全构造正则', () => {
    expect(() => new RegExp(escapeRegExp('['))).not.toThrow()
    expect(new RegExp(escapeRegExp('a.b')).test('axb')).toBe(false)
    expect(new RegExp(escapeRegExp('a.b')).test('a.b')).toBe(true)
  })
})

describe('normalizeForSearch', () => {
  test('NFC + trim + 小写', () => {
    expect(normalizeForSearch('  HomeTown  ')).toBe('hometown')
  })

  test('NFD 组合字符归一到 NFC', () => {
    expect(normalizeForSearch('café')).toBe(normalizeForSearch('café'))
  })
})

describe('highlightKeyword', () => {
  test('关键词为空时退化为纯转义', () => {
    expect(highlightKeyword('<b>x</b>', '')).toBe('&lt;b&gt;x&lt;/b&gt;')
    expect(highlightKeyword('abc', '   ')).toBe('abc')
  })

  test('大小写不敏感，保留原文大小写', () => {
    expect(highlightKeyword('The theme', 'the'))
      .toBe('<mark class="kw-hit">The</mark> <mark class="kw-hit">the</mark>me')
  })

  test('多处命中全部包裹', () => {
    expect(highlightKeyword('aXaXa', 'a'))
      .toBe('<mark class="kw-hit">a</mark>X<mark class="kw-hit">a</mark>X<mark class="kw-hit">a</mark>')
  })

  test('无命中时原样转义返回', () => {
    expect(highlightKeyword('hello', 'zzz')).toBe('hello')
  })

  test('可自定义 mark class', () => {
    expect(highlightKeyword('ab', 'a', 'hit')).toBe('<mark class="hit">a</mark>b')
  })

  // —— 安全：v-html 渲染的前提是这里绝不漏出可执行标记 ——
  test('XSS：命中片段之外的标签被转义', () => {
    expect(highlightKeyword('<img src=x onerror=alert(1)> img', 'img'))
      .toBe('&lt;<mark class="kw-hit">img</mark> src=x onerror=alert(1)&gt; <mark class="kw-hit">img</mark>')
  })

  test('XSS：关键词本身含标签时，mark 内文同样被转义', () => {
    expect(highlightKeyword('a<script>b', '<script>'))
      .toBe('a<mark class="kw-hit">&lt;script&gt;</mark>b')
  })

  test('关键词命中已转义实体的名字时不撕开实体', () => {
    // 若实现是「先整体转义再 replace」，'amp' 会命中 &amp; 内部产生非法 HTML
    expect(highlightKeyword('a & b', 'amp')).toBe('a &amp; b')
  })

  test('正则元字符按字面匹配', () => {
    expect(highlightKeyword('a.b axb', '.')).toBe('a<mark class="kw-hit">.</mark>b axb')
    expect(highlightKeyword('Why?', '?')).toBe('Why<mark class="kw-hit">?</mark>')
    expect(() => highlightKeyword('abc', '[')).not.toThrow()
  })

  test('保留换行', () => {
    expect(highlightKeyword('a\nb', 'b')).toBe('a\n<mark class="kw-hit">b</mark>')
  })
})

describe('fillTemplate', () => {
  test('填进去的内容原样保留：特殊替换符、长得像占位符的文字、未提供的占位符', () => {
    expect(fillTemplate('题目：{prompt}\n作文：{essay}\n格式：{"score": 0} {other}', {
      prompt: '费用 $& 与 {essay}',
      essay: "It costs $5, $' and $1.",
    })).toBe('题目：费用 $& 与 {essay}\n作文：It costs $5, $\' and $1.\n格式：{"score": 0} {other}')
  })
})
