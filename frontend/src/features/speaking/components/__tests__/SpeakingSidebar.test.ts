// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { spyToast } from '@/shared/testing/spyToast'

const speaking = vi.hoisted(() => ({
  getTopicsDirect: vi.fn(),
  getTopicLastPracticedDirect: vi.fn(),
  createTopicDirect: vi.fn(),
  createQuestionDirect: vi.fn(),
  updateQuestionDirect: vi.fn(),
  deleteQuestionDirect: vi.fn(),
}))
vi.mock('@/shared/api', () => ({ api: { speaking } }))
vi.mock('@/shared/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))

import SpeakingSidebar from '../SpeakingSidebar.vue'
import PartItem from '../PartItem.vue'
import TopicItem from '../TopicItem.vue'
import QuestionItem from '../QuestionItem.vue'

const Q31 = { id: 31, question_text: 'Why do people read?', topic_id: 3, topic_title: 'Books', part: 2 }

enableAutoUnmount(afterEach)

let toast: ReturnType<typeof spyToast>

beforeEach(() => {
  vi.resetAllMocks()
  toast = spyToast()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  speaking.getTopicLastPracticedDirect.mockResolvedValue({})
  speaking.getTopicsDirect.mockResolvedValue([{ id: 3, part: 2, title: 'Books', questions: [Q31] }])
})

async function mountSidebar(selectQuestionId?: number) {
  const wrapper = mount(SpeakingSidebar, {
    props: { expanded: false, navExpanded: false, selectQuestionId },
    global: { plugins: [createPinia()], stubs: { transition: true } },
  })
  await wrapper.setProps({ expanded: true })
  await flushPromises()
  return wrapper
}

describe('选中题只有外部一份', () => {
  it('由外部恢复的题显示为选中；第一次点它就是取消选中', async () => {
    const wrapper = await mountSidebar(31)
    expect(wrapper.findComponent(QuestionItem).classes()).toContain('is-active')

    await wrapper.findComponent(QuestionItem).trigger('click')
    expect(wrapper.emitted('question-selected')).toEqual([[null]])
  })

  it('删除外部恢复的当前题后，通知外部清空', async () => {
    const wrapper = await mountSidebar(31)
    speaking.deleteQuestionDirect.mockResolvedValue(undefined)
    await wrapper.findComponent(QuestionItem).find('[title="删除问题"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('question-selected')).toEqual([[null]])
  })
})

describe('写操作失败', () => {
  it('添加主题失败时提示并保留输入，途中的失焦不清空，重试可成功', async () => {
    const wrapper = await mountSidebar()
    const part = wrapper.findComponent(PartItem)
    await part.find('[title="添加主题"]').trigger('click')
    const input = part.find('input')
    await input.setValue('Travel')

    let fail!: (error: Error) => void
    speaking.createTopicDirect.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('blur')
    fail(new Error('offline'))
    await flushPromises()

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(part.find('input').element.value).toBe('Travel')

    speaking.createTopicDirect.mockResolvedValueOnce({ id: 9, part: 1, title: 'Travel', questions: [] })
    await part.find('input').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(part.find('input').exists()).toBe(false)
    expect(wrapper.findAllComponents(TopicItem)).toHaveLength(2)
  })

  it('编辑题目失败时提示并保留草稿', async () => {
    const wrapper = await mountSidebar()
    const question = wrapper.findComponent(QuestionItem)
    await question.find('[title="编辑问题"]').trigger('click')
    speaking.updateQuestionDirect.mockRejectedValueOnce(new Error('offline'))
    await question.find('textarea').setValue('改了一半')
    await question.find('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(QuestionItem).find('textarea').element.value).toBe('改了一半')
  })
})

it('输入法确认候选词的回车不提交', async () => {
  const wrapper = await mountSidebar()
  const topic = wrapper.findComponent(TopicItem)
  await topic.find('[title="添加问题"]').trigger('click')
  await topic.find('textarea').setValue('nihao')
  await topic.find('textarea').trigger('keydown', { key: 'Enter', isComposing: true })
  expect(speaking.createQuestionDirect).not.toHaveBeenCalled()
})
