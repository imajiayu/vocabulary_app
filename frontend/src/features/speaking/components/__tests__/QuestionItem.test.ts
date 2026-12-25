// @vitest-environment happy-dom
import { it, expect, afterEach, beforeEach, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'

const editQuestion = vi.hoisted(() => vi.fn())
vi.mock('../../composables/useSpeakingContext', () => ({
  useSpeakingContext: () => ({
    selectedQuestionId: ref(null),
    searchQuery: ref(''),
    selectQuestion: vi.fn(),
    deleteQuestion: vi.fn(),
    editQuestion,
  }),
}))

import QuestionItem from '../QuestionItem.vue'

enableAutoUnmount(afterEach)

beforeEach(() => {
  editQuestion.mockReset().mockResolvedValue(undefined)
})

async function startEditing() {
  const wrapper = mount(QuestionItem, {
    props: { question: { id: 1, question_text: 'Original?', topic_id: 1, topic_title: 'T', part: 1 } },
    attachTo: document.body,
  })
  await wrapper.find('[title="编辑问题"]').trigger('click')
  await flushPromises()
  await wrapper.find('textarea').setValue('Wrong edit')
  return wrapper
}

/** 真实鼠标点击：mousedown 没被阻止时，焦点先离开输入框，再触发 click */
async function mouseClick(wrapper: VueWrapper, selector: string) {
  const target = wrapper.find(selector)
  const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  target.element.dispatchEvent(mousedown)
  if (!mousedown.defaultPrevented) await wrapper.find('textarea').trigger('blur')
  await target.trigger('click')
  await flushPromises()
}

it('点「取消」不保存改动', async () => {
  const wrapper = await startEditing()
  await mouseClick(wrapper, '.toolbar-btn--cancel')
  expect(editQuestion).not.toHaveBeenCalled()
})

it('点「确认」只保存一次', async () => {
  editQuestion.mockReturnValue(new Promise(() => {})) // 请求还没返回时，失焦和点击可能各触发一次
  const wrapper = await startEditing()
  await mouseClick(wrapper, '.toolbar-btn--confirm')
  expect(editQuestion).toHaveBeenCalledTimes(1)
  expect(editQuestion).toHaveBeenCalledWith(1, 'Wrong edit')
})

it('点到别处（失焦）仍然保存', async () => {
  const wrapper = await startEditing()
  await wrapper.find('textarea').trigger('blur')
  expect(editQuestion).toHaveBeenCalledTimes(1)
})
