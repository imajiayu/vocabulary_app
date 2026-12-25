import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('../../..', import.meta.url))
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.(vue|css|ts)$/.test(file) && !file.includes('__tests__'))
  .map(file => ({ file, text: readFileSync(`${SRC}/${file}`, 'utf8') }))

it('没有后备值的 CSS 变量都有定义', () => {
  // 覆盖 CSS 声明、模板里的内联 style 对象和 setProperty
  const defined = new Set(sources.flatMap(({ text }) =>
    [...text.matchAll(/(--[\w-]+)['"]?\s*[:,]/g)].map(m => m[1])))

  const missing = sources.flatMap(({ file, text }) =>
    [...text.matchAll(/var\((--[\w-]+)\s*\)/g)]
      .filter(m => !defined.has(m[1]))
      .map(m => `${file}: ${m[1]}`))

  expect(missing).toEqual([])
})

it('全局浮层的 z-index 取自 tokens.css，不写死数值', () => {
  const hardcoded = sources.flatMap(({ file, text }) =>
    [...text.matchAll(/z-?index['"]?:\s*['"]?\d{4,}/gi)].map(m => `${file}: ${m[0]}`))

  expect(hardcoded).toEqual([])
})

it('确认框盖住所有弹窗和气泡，通知在最上层', () => {
  const tokens = sources.find(({ file }) => file.endsWith('tokens.css'))!.text
  const order = [...tokens.matchAll(/--z-([\w-]+):\s*(\d+)/g)]
    .sort((a, b) => Number(a[2]) - Number(b[2]))
    .map(m => m[1])

  expect(order).toEqual(['sticky', 'dropdown', 'fab', 'panel', 'modal', 'assistant', 'popover', 'confirm', 'toast'])
})
