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

const exerciseGroups = readdirSync(LESSON_DIR)
  .filter(name => name.endsWith('.json'))
  .flatMap(name => (JSON.parse(readFileSync(resolve(LESSON_DIR, name), 'utf8')) as Lesson).sections)
  .flatMap(section => (section.type === 'exercises' ? section.groups : []))

const fillBlanks = exerciseGroups.flatMap(group => (group.style === 'fill-blank' ? group.questions : []))
const translations = exerciseGroups.flatMap(group => (group.style === 'translation' ? group.questions : []))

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

  it.each([
    ['Знаю актора.', 'актор'],
    ['Там два сини.', 'два син'],
    ["Це м'ячі.", "м'яч"],
  ])('只按整词匹配：「%s」不算命中「%s」', (text, ideal) => {
    expect(gradeWithRubric(text, [{ en: '词形', ideal }]).results[0].status).toBe('missing')
  })

  it('错误写法是正确写法的开头时，两者能分清', () => {
    const rubric = [{ en: '两个儿子', ideal: 'два сини', wrong: ['два син'] }]
    expect(gradeWithRubric('Там два сини.', rubric).results[0].status).toBe('perfect')
    expect(gradeWithRubric('Там два син.', rubric).results[0].status).toBe('error')
  })

  it('全部课时的翻译题：参考译文拿满分，且不命中任何错误写法', () => {
    expect(translations.length).toBeGreaterThan(90)
    for (const q of translations) {
      const { score, total, results } = gradeWithRubric(q.reference!, q.rubric!)
      expect(results.filter(r => r.status !== 'perfect' || r.errorText), q.reference).toEqual([])
      expect(score, q.reference).toBe(total)
    }
  })
})
