import { expect, it } from 'vitest'
import { buildDefinitionIndex } from '../definitionIndex'

it('汇总标注释义与预载词表，键归一化，重复时以靠前的课时为准', () => {
  const lessons = [
    { sections: [{ type: 'vocab-preload', groups: [{ words: [{ word: "Сім'я", def: '家庭' }] }] }] },
    { sections: [{ type: 'grammar', blocks: [{
      type: 'p',
      html: '<span class="uk-word" data-def="家人">сім\'я</span> <span class="term" data-def="&quot;主格&quot;">називний</span> <span class="uk-word">кава</span>',
    }] }] },
  ]
  expect(buildDefinitionIndex(lessons, 'uk')).toEqual({ 'сімʼя': '家庭', 'називний': '"主格"' })
})
