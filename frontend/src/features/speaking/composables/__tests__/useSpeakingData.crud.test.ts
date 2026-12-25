import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const speaking = vi.hoisted(() => ({
  createQuestionDirect: vi.fn(),
  updateQuestionDirect: vi.fn(),
  updateTopicDirect: vi.fn(),
}))
vi.mock('@/shared/api', () => ({ api: { speaking } }))

import { useSpeakingData } from '../useSpeakingData'

function setup() {
  const data = useSpeakingData()
  data.topics.value = [
    {
      id: 3,
      part: 2,
      title: 'Describe a book',
      questions: [{ id: 31, question_text: 'Describe a book\nYou should say', topic_id: 3, topic_title: 'Describe a book', part: 2 }],
    },
  ]
  return data
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
})

// speaking_questions 表没有 part / topic_title 两列，缺了它们会按 Part 1 标准评分
describe('题目始终带着所属主题的 part 和标题', () => {
  it('新增题目', async () => {
    const data = setup()
    speaking.createQuestionDirect.mockResolvedValue({ id: 32, topic_id: 3, question_text: 'Why do people read?' })

    await data.addQuestion(3, 'Why do people read?')

    expect(data.topics.value[0].questions[1]).toEqual({
      id: 32,
      topic_id: 3,
      question_text: 'Why do people read?',
      topic_title: 'Describe a book',
      part: 2,
    })
  })

  it('编辑题目', async () => {
    const data = setup()
    speaking.updateQuestionDirect.mockResolvedValue({ id: 31, topic_id: 3, question_text: 'New card' })

    await data.editQuestion(31, 'New card')

    expect(data.topics.value[0].questions[0]).toMatchObject({
      question_text: 'New card',
      topic_title: 'Describe a book',
      part: 2,
    })
  })

  it('主题改名后，其下题目的主题名同步更新', async () => {
    const data = setup()
    speaking.updateTopicDirect.mockResolvedValue({ id: 3, part: 2, title: 'Describe a novel', questions: [] })

    await data.editTopic(3, 'Describe a novel')

    expect(data.topics.value[0].title).toBe('Describe a novel')
    expect(data.topics.value[0].questions[0].topic_title).toBe('Describe a novel')
  })
})
