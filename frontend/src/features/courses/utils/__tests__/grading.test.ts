import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gradeFillBlank, gradeWithRubric } from '../grading'
import type { Lesson } from '../../types/lesson'

const LESSON_DIR = resolve(__dirname, '../../../../../public/uk')

/** 题干括号里或箭头左边给出的原形，如「Я читаю ____. (книга)」→ книга */
function givenForms(prompt: string): string[] {
  return prompt.replace(/<[^>]*>/g, '').match(/[\u0400-\u04FF']+/g) ?? []
}

const fillBlanks = readdirSync(LESSON_DIR)
  .filter(name => name.endsWith('.json'))
  .flatMap(name => (JSON.parse(readFileSync(resolve(LESSON_DIR, name), 'utf8')) as Lesson).sections)
  .flatMap(section => (section.type === 'exercises' ? section.groups : []))
  .flatMap(group => (group.style === 'fill-blank' ? group.questions : []))

describe('gradeFillBlank', () => {
  it.each([
    ['книга', 'книгу'],
    ['вчителі', 'вчитель'],
    ['сусід', 'сусіда'],
    ['актор', 'актора'],
  ])('照抄原形 %s（应为 %s）判为接近而非正确', (given, answer) => {
    expect(gradeFillBlank(given, answer)).toBe('close')
  })

  it('全部课时的填空题：标准答案判对，照抄题干里的词形判不对', () => {
    expect(fillBlanks.length).toBeGreaterThan(100)
    for (const q of fillBlanks) {
      expect(gradeFillBlank(q.answer, q.answer, q.accept)).toBe('correct')
      const accepted = [q.answer, ...(q.accept ?? [])].map(a => a.toLowerCase())
      for (const form of givenForms(q.prompt)) {
        if (accepted.includes(form.toLowerCase())) continue
        expect(gradeFillBlank(form, q.answer, q.accept), `${q.prompt} ← ${form}`).not.toBe('correct')
      }
    }
  })

  it.each(["м'яч", 'м’яч', 'мʼяч', 'М’яч '])('撇号写法 %s 与标准答案等价', input => {
    expect(gradeFillBlank(input, "м'яч")).toBe('correct')
  })

  it('忽略首尾标点、多余空白与答案里的标注标签', () => {
    expect(gradeFillBlank(' Я  читаю. ', '<span class="term">Я читаю</span>')).toBe('correct')
  })

  it('accept 中的写法算正确；差得远的算错误', () => {
    expect(gradeFillBlank('учителя', 'вчителя', ['учителя'])).toBe('correct')
    expect(gradeFillBlank('машина', 'книгу')).toBe('wrong')
    expect(gradeFillBlank('', 'книгу')).toBe('wrong')
  })
})

describe('gradeWithRubric', () => {
  it('译文用任意撇号写法都能命中理想翻译', () => {
    const rubric = [{ en: 'family', ideal: "сім'я" }]
    for (const text of ["Це моя сім'я.", 'Це моя сім’я.', 'Це моя сімʼя.']) {
      expect(gradeWithRubric(text, rubric).results[0].status).toBe('perfect')
    }
  })
})
