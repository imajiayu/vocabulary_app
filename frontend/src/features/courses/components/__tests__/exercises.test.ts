// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import FillBlankExercise from '../exercises/FillBlankExercise.vue'

const emptyState = () => reactive({
  radio: {}, textarea: {}, fillBlank: {}, aiResults: {}, hintsUsed: {},
  quizGraded: [], fillBlankGraded: [], translateGraded: [],
})

describe('FillBlankExercise', () => {
  it('只差词尾时提示「接近，注意词尾」并给出答案，且不计入正确数', async () => {
    const wrapper = mount(FillBlankExercise, {
      props: {
        groupIndex: 0,
        group: {
          style: 'fill-blank' as const,
          questions: [
            { prompt: 'Я читаю ____. (книга)', answer: 'книгу' },
            { prompt: 'Я бачу ____. (кіт)', answer: 'кота' },
          ],
        },
      },
      global: { provide: { exerciseState: emptyState() } },
    })
    const inputs = wrapper.findAll('input')
    await inputs[0].setValue('книга')
    await inputs[1].setValue('кота')
    await wrapper.find('.course-grade-btn').trigger('click')

    const results = wrapper.findAll('.course-fill-blank-result')
    expect(results[0].text()).toContain('接近，注意词尾')
    expect(results[0].text()).toContain('книгу')
    expect(results[1].text()).toContain('正确')
    expect(wrapper.find('.course-grade-btn').text()).toContain('1/2')
  })
})
